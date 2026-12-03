import { describe, expect, it } from 'vitest';
import { finishBuilding } from './building';
import { Building } from './buildings';
import { TICKS_PER_DAY, firstTickOf, seasonAt } from './calendar';
import { CAMP_RADIUS } from './camp';
import { BLOWS, CAMP_GROUND, HEAL, SIGHT, VILLAGER_HEALTH, aim, blowReaches, healWounds, onTheHunt, strike } from './combat';
import { dawnTick, isDawn } from './daylight';
import { gridVillagers } from './grid';
import { generateMap } from './mapgen';
import { MonsterState, SHAMBLER_HEALTH } from './monsters';
import { SiteState } from './orders';
import { Sex } from './names';
import { SETTLERS, type Population, type Sim, type StartingHousehold, applyCommand, createSim, step } from './sim';
import { at, mapFrom } from './testMaps';
import { Cause, VillagerState } from './villagerState';

const SIZE = 40;
const NO_STRAYS = { day: -1, strays: 0 } as const;
const man = (age = 30) => ({ sex: Sex.Man, age });
const woman = (age = 28) => ({ sex: Sex.Woman, age });
const COUPLE: StartingHousehold = { members: [man(), woman()] };

/** The first tick of the night of day index `day`, a summer day for 4. */
const duskOf = (day: number) => {
  const start = firstTickOf(day);
  return start + TICKS_PER_DAY - dawnTick(seasonAt(start));
};

function population(households: readonly StartingHousehold[]): Population {
  const villagers = households.reduce((sum, { members }) => sum + members.length, 0);
  return { villagers, monsters: 0, animals: false, campFood: 1000, settlers: households, strayNight: NO_STRAYS };
}

/** Settlers on open grass, 100 ticks into the summer night of day index 4, when those without a house rest at their spots. */
function night(households: readonly StartingHousehold[], build?: (sim: Sim) => void): Sim {
  const sim = createSim(mapFrom(Array.from({ length: SIZE }, () => '.'.repeat(SIZE))), population(households));
  build?.(sim);
  sim.tick = duskOf(4) - 1;
  for (let tick = 0; tick < 100; tick++) step(sim);
  return sim;
}

const centerX = (sim: Sim) => (sim.flow.goal % sim.map.size) + 0.5;
const centerY = (sim: Sim) => Math.floor(sim.flow.goal / sim.map.size) + 0.5;
const states = (sim: Sim) => Array.from(sim.villagers.state.subarray(0, sim.villagers.count));
const healths = (sim: Sim) => Array.from(sim.villagers.health.subarray(0, sim.villagers.count));

/** Puts a shambler out in row 0, walking toward the camp from (x, y). */
function shamblerAt(sim: Sim, x: number, y: number): void {
  const { monsters } = sim;
  const tile = Math.floor(y) * sim.map.size + Math.floor(x);
  monsters.state[0] = MonsterState.Walking;
  monsters.x[0] = x;
  monsters.y[0] = y;
  monsters.health[0] = SHAMBLER_HEALTH;
  monsters.home[0] = tile;
  monsters.trail[0] = tile;
  monsters.trailLength[0] = 1;
  monsters.used = Math.max(monsters.used, 1);
}

function place(sim: Sim, id: number, x: number, y: number, state: VillagerState = VillagerState.Settling): void {
  sim.villagers.x[id] = x;
  sim.villagers.y[id] = y;
  sim.villagers.state[id] = state;
}

/** Lists the villagers where they stand and lets the shambler of row 0 pick its victim. */
function aimNow(sim: Sim): number {
  gridVillagers(sim);
  aim(sim, 0);
  return sim.monsters.target[0]!;
}

describe("a shambler's victim", () => {
  it('is the nearest villager outside a house within 8 tiles: one inside is skipped, one beyond 8 is not seen', () => {
    const sim = night([COUPLE, COUPLE]);
    shamblerAt(sim, 10.5, 10.5);
    place(sim, 0, 13.5, 10.5, VillagerState.Inside);
    place(sim, 1, 15.5, 10.5);
    place(sim, 2, 10.5, 15.5);
    place(sim, 3, 10.5, 10.5 + SIGHT + 0.5);
    expect(aimNow(sim)).toBe(1);
    expect(sim.monsters.state[0]).toBe(MonsterState.Attacking);

    place(sim, 1, 30.5, 30.5);
    place(sim, 2, 30.5, 30.5);
    expect(aimNow(sim)).toBe(-1);
    expect(sim.monsters.state[0]).toBe(MonsterState.Walking);
  });

  it('is kept while in sight though another comes nearer, and dropped once out of sight or inside', () => {
    const sim = night([COUPLE]);
    shamblerAt(sim, 10.5, 10.5);
    place(sim, 0, 16.5, 10.5);
    place(sim, 1, 30.5, 30.5);
    expect(aimNow(sim)).toBe(0);
    place(sim, 1, 11.5, 10.5);
    expect(aimNow(sim)).toBe(0);
    place(sim, 0, 10.5 + SIGHT + 0.5, 10.5);
    expect(aimNow(sim)).toBe(1);
    place(sim, 0, 12.5, 10.5);
    place(sim, 1, 11.5, 10.5, VillagerState.Inside);
    expect(aimNow(sim)).toBe(0);
  });
});

describe("a shambler's chase", () => {
  it('walks round rock on its straight way, along its walk toward the camp, and reaches a sleeper beyond it', () => {
    const rows = Array.from({ length: SIZE }, () => '.'.repeat(SIZE).split(''));
    for (let y = 14; y <= 26; y++) rows[y]![26] = '#';
    const sim = createSim(mapFrom(rows.map((row) => row.join(''))), population([COUPLE]));
    sim.tick = duskOf(4) - 1;
    for (let tick = 0; tick < 100; tick++) step(sim);
    expect(states(sim)).toEqual([VillagerState.Settling, VillagerState.Settling]);
    shamblerAt(sim, 27.5, centerY(sim));
    let struck = -1;
    for (let tick = 0; tick < 400 && struck < 0; tick++) {
      step(sim);
      if (healths(sim).some((health) => health < VILLAGER_HEALTH)) struck = tick;
    }
    expect(sim.monsters.state[0]).toBe(MonsterState.Attacking);
    expect(struck).toBeGreaterThan(0);
  });

  it('goes on past the corner of a segment beside a gap, within reach by distance but not by blow, until a blow lands', () => {
    let gapX = 0;
    let row = 0;
    const sim = night([{ members: [man()] }], (sim) => {
      gapX = sim.flow.goal % sim.map.size;
      row = Math.floor(sim.flow.goal / sim.map.size) - 3;
      applyCommand(sim, { kind: 'palisade', x0: gapX - 5, y0: row, x1: gapX - 1, y1: row });
      for (let slot = 0; slot < sim.orders.sites.used; slot++) {
        if (sim.orders.sites.kind[slot] === Building.Palisade && sim.orders.sites.state[slot] === SiteState.Site) finishBuilding(sim, slot);
      }
    });
    expect(sim.segments[at(sim.map, gapX - 1, row)]).toBe(1);
    shamblerAt(sim, gapX + 0.1, row + 0.3);
    place(sim, 0, gapX - 0.3, row + 1.1);
    expect(Math.hypot(0.4, 0.8)).toBeLessThanOrEqual(BLOWS.shambler.reach);
    expect(blowReaches(sim, gapX - 0.3, row + 1.1, gapX + 0.1, row + 0.3, BLOWS.shambler)).toBe(false);
    let struck = -1;
    for (let tick = 0; tick < 200 && struck < 0; tick++) {
      step(sim);
      if (sim.villagers.health[0]! < VILLAGER_HEALTH || sim.monsters.health[0]! < SHAMBLER_HEALTH) struck = tick;
    }
    expect(sim.monsters.target[0]).toBe(0);
    expect(struck).toBeGreaterThanOrEqual(0);
  });
});

describe('blows', () => {
  /** Runs `ticks` ticks of blows alone from the clock's tick, calling `each` before each, and returns every villager's health after each. */
  function blowsFrom(sim: Sim, ticks: number, each: (tick: number) => void = () => {}): number[][] {
    const start = sim.tick;
    const seen: number[][] = [];
    for (let tick = 0; tick < ticks; tick++) {
      sim.tick = start + tick;
      each(tick);
      strike(sim);
      seen.push(healths(sim));
    }
    return seen;
  }
  const attack = (sim: Sim, target: number) => {
    sim.monsters.state[0] = MonsterState.Attacking;
    sim.monsters.target[0] = target;
    sim.monsters.x[0] = sim.villagers.x[target]!;
    sim.monsters.y[0] = sim.villagers.y[target]!;
  };
  const struckAt = (seen: number[][], id: number) => seen.flatMap((health, tick) => (health[id] !== (tick === 0 ? VILLAGER_HEALTH : seen[tick - 1]![id]) ? [tick] : []));

  it('of a shambler take 2 at once and every 20 ticks after, and the fifth kills', () => {
    const sim = night([COUPLE]);
    shamblerAt(sim, 10.5, 10.5);
    place(sim, 0, 10.5, 10.5);
    attack(sim, 0);
    const seen = blowsFrom(sim, 100);
    expect(struckAt(seen, 0)).toEqual([0, 20, 40, 60, 80]);
    expect(seen[79]![0]).toBe(2);
    expect(sim.villagers.state[0]).toBe(VillagerState.Dead);
  });

  it('land at once when the target comes within reach, and keep the interval across a change of target', () => {
    const sim = night([COUPLE]);
    shamblerAt(sim, 10.5, 10.5);
    place(sim, 0, 10.5 + BLOWS.shambler.reach + 0.5, 10.5);
    place(sim, 1, 10.5, 11);
    sim.monsters.state[0] = MonsterState.Attacking;
    sim.monsters.target[0] = 0;
    const seen = blowsFrom(sim, 50, (tick) => {
      if (tick === 7) place(sim, 0, 10.5 + BLOWS.shambler.reach, 10.5);
      if (tick === 12) sim.monsters.target[0] = 1;
    });
    expect(struckAt(seen, 0)).toEqual([7]);
    expect(struckAt(seen, 1)).toEqual([27, 47]);
  });

  it('of fists take 1 at once and every 30 ticks after, while the camp is awake', () => {
    const sim = night([COUPLE]);
    shamblerAt(sim, 10.5, 10.5);
    place(sim, 0, 11.5, 10.5, VillagerState.Fighting);
    sim.villagers.foe[0] = 0;
    sim.monsters.campAwake = true;
    const health: number[] = [];
    for (let tick = 0; tick < 100; tick++) {
      sim.tick += 1;
      strike(sim);
      health.push(sim.monsters.health[0]!);
    }
    expect(health.flatMap((h, tick) => (h !== (tick === 0 ? SHAMBLER_HEALTH : health[tick - 1]) ? [tick] : []))).toEqual([0, 30, 60, 90]);
    sim.monsters.campAwake = false;
    sim.tick += 30;
    strike(sim);
    expect(sim.monsters.health[0]).toBe(SHAMBLER_HEALTH - 4);
  });

  it('struck in the same tick all land, so a shambler and a villager kill each other', () => {
    const sim = night([COUPLE]);
    shamblerAt(sim, 10.5, 10.5);
    place(sim, 0, 10.5, 10.5, VillagerState.Fighting);
    attack(sim, 0);
    sim.villagers.foe[0] = 0;
    sim.villagers.health[0] = BLOWS.shambler.damage;
    sim.monsters.health[0] = BLOWS.fists.damage;
    sim.monsters.campAwake = true;
    strike(sim);
    expect(sim.villagers.state[0]).toBe(VillagerState.Dead);
    expect(sim.monsters.state[0]).toBe(MonsterState.Gone);
    expect(sim.tally).toMatchObject({ killed: 1, shamblersKilled: 1 });
  });
});

describe('a villager killed by a shambler', () => {
  it('dies through the same path as hunger and cold, and the shambler turns to the next villager in the same tick', () => {
    const sim = night([COUPLE]);
    shamblerAt(sim, 10.5, 10.5);
    place(sim, 0, 10.5, 10.5);
    place(sim, 1, 13.5, 10.5);
    sim.villagers.health[0] = 1;
    aimNow(sim);
    const before = { living: sim.living, died: sim.tally.died, year: sim.thisYear.died, members: sim.households.living[0]! };
    strike(sim);
    expect(sim.villagers.state[0]).toBe(VillagerState.Dead);
    expect(sim.villagers.cause[0]).toBe(Cause.Shambler);
    expect(sim.villagers.diedAt[0]).toBe(sim.tick);
    expect(sim.villagers.health[0]).toBe(0);
    expect(sim.living).toBe(before.living - 1);
    expect(sim.tally).toMatchObject({ died: before.died + 1, killed: 1, starved: 0, froze: 0, oldAge: 0 });
    expect(sim.thisYear.died).toBe(before.year + 1);
    expect(sim.households.living[0]).toBe(before.members - 1);
    step(sim);
    expect(sim.monsters.target[0]).toBe(1);
  });
});

describe('a house', () => {
  it('keeps its household safe through a night with a shambler at its door', () => {
    const sim = night([COUPLE], (sim) => {
      expect(applyCommand(sim, { kind: 'place', building: Building.House, x: 25, y: 16 })).toMatchObject({ ok: true });
      finishBuilding(sim, sim.orders.siteOf[at(sim.map, 25, 16)]!);
    });
    expect(states(sim)).toEqual([VillagerState.Inside, VillagerState.Inside]);
    shamblerAt(sim, sim.villagers.x[0]!, sim.villagers.y[0]! + 0.5);
    while (!isDawn(sim.tick)) {
      step(sim);
      expect(sim.monsters.state[0]).toBe(MonsterState.Walking);
    }
    expect(healths(sim)).toEqual([VILLAGER_HEALTH, VILLAGER_HEALTH]);
    expect(sim.tally.killed).toBe(0);
  });
});

describe('the camp', () => {
  const awayFromCenter = (sim: Sim, id: number) => Math.hypot(sim.villagers.x[id]! - centerX(sim), sim.villagers.y[id]! - centerY(sim));

  it('wakes when a shambler attacks on its ground: the adults fight it and the young walk to the far edge, then all go back to their spots', () => {
    const family: StartingHousehold = { members: [man(), woman(), man(10), woman(6)] };
    const sim = night([family, COUPLE]);
    const spots = Array.from({ length: 6 }, (_, id) => [sim.villagers.spotX[id], sim.villagers.spotY[id]]);
    expect(states(sim)).toEqual(new Array(6).fill(VillagerState.Settling));
    shamblerAt(sim, centerX(sim) + 7, centerY(sim));
    let woke = -1;
    for (let tick = 0; tick < 200 && woke < 0; tick++) {
      step(sim);
      if (sim.monsters.campAwake) woke = sim.tick - 1;
    }
    expect(woke).toBeGreaterThan(0);
    expect(Math.hypot(sim.monsters.x[0]! - centerX(sim), sim.monsters.y[0]! - centerY(sim))).toBeLessThanOrEqual(CAMP_GROUND);
    expect(healths(sim)).toEqual(new Array(6).fill(VILLAGER_HEALTH));
    step(sim);
    const F = VillagerState.Fighting;
    const R = VillagerState.Fleeing;
    expect(states(sim)).toEqual([F, F, R, R, F, F]);
    for (let tick = 0; tick < 40; tick++) step(sim);
    for (const young of [2, 3]) {
      expect(awayFromCenter(sim, young)).toBeCloseTo(CAMP_RADIUS, 1);
      expect(sim.villagers.x[young]!).toBeLessThan(centerX(sim));
    }
    while (sim.monsters.state[0] !== MonsterState.Gone) step(sim);
    step(sim);
    step(sim);
    const living = states(sim).flatMap((state, id) => (state === VillagerState.Dead ? [] : [id]));
    expect(living.length).toBeGreaterThan(3);
    for (const id of living) expect(sim.villagers.state[id]).toBe(VillagerState.Settling);
    for (let tick = 0; tick < 100; tick++) step(sim);
    for (const id of living) expect([sim.villagers.x[id], sim.villagers.y[id]]).toEqual(spots[id]);
  });

  it("sends an adult walking up to its foe to the nearest shambler on the ground, and keeps the foe its blow reaches", () => {
    const sim = night([COUPLE]);
    const { monsters } = sim;
    shamblerAt(sim, centerX(sim) + 3, centerY(sim));
    monsters.state[0] = MonsterState.Attacking;
    monsters.target[0] = 1;
    for (const row of [1, 2]) {
      monsters.state[row] = MonsterState.Attacking;
      monsters.health[row] = SHAMBLER_HEALTH;
      monsters.target[row] = 1;
      monsters.trailLength[row] = 1;
    }
    monsters.used = 3;
    monsters.x[1] = monsters.x[2] = centerX(sim) - 3;
    monsters.y[1] = monsters.y[2] = centerY(sim);
    place(sim, 0, centerX(sim) + 0.5, centerY(sim));
    step(sim);
    step(sim);
    expect(sim.villagers.state[0]).toBe(VillagerState.Fighting);
    expect(sim.villagers.foe[0]).toBe(0);
    monsters.x[1] = sim.villagers.x[0]! - 0.5;
    monsters.y[1] = sim.villagers.y[0]!;
    step(sim);
    step(sim);
    expect(sim.villagers.foe[0]).toBe(1);
    monsters.x[2] = sim.villagers.x[0]! - 0.25;
    monsters.y[2] = sim.villagers.y[0]!;
    step(sim);
    step(sim);
    expect(sim.villagers.foe[0]).toBe(1);
  });

  /** Runs a fist fight at the camp from a shambler 7 tiles east of the center, ticks counted from the first blow. */
  function fistFight(households: readonly StartingHousehold[]) {
    const sim = night(households);
    shamblerAt(sim, centerX(sim) + 7, centerY(sim));
    const blows: [number, number, number][] = [];
    let first = -1;
    let health = healths(sim);
    let shambler = SHAMBLER_HEALTH;
    for (let tick = 0; tick < 1000 && sim.monsters.state[0] !== MonsterState.Gone; tick++) {
      step(sim);
      const now = healths(sim);
      for (let id = 0; id < now.length; id++) {
        if (now[id] === health[id]) continue;
        if (first < 0) first = sim.tick - 1;
        blows.push([sim.tick - 1 - first, id, now[id]!]);
      }
      if (sim.monsters.health[0] !== shambler && first >= 0) shambler = sim.monsters.health[0]!;
      health = now;
    }
    const diedAt = (id: number) => (sim.villagers.state[id] === VillagerState.Dead ? sim.villagers.diedAt[id]! - first : -1);
    return { sim, blows, shamblerDiedAt: sim.tick - 1 - first, diedAt, health: healths(sim) };
  }

  it('of 6 adults kills a shambler with fists 65 ticks after its first blow, the one attacked left with 2', () => {
    const fight = fistFight([COUPLE, COUPLE, COUPLE]);
    expect(fight.blows.map(([tick]) => tick)).toEqual([0, 20, 40, 60]);
    expect(fight.shamblerDiedAt).toBe(65);
    expect([...fight.health].sort((a, b) => a - b)).toEqual([2, 10, 10, 10, 10, 10]);
    expect(fight.sim.tally).toMatchObject({ killed: 0, shamblersKilled: 1 });
  });

  it('of 3 adults loses the first attacked at tick 80 and kills the shambler at 168, the second attacked down 8', () => {
    const fight = fistFight([COUPLE, { members: [man()] }]);
    const attacked = fight.blows.map(([, id]) => id);
    const first = attacked[0]!;
    const second = attacked.find((id) => id !== first)!;
    expect(fight.diedAt(first)).toBe(80);
    expect(fight.sim.villagers.cause[first]).toBe(Cause.Shambler);
    expect(fight.shamblerDiedAt).toBe(168);
    expect(VILLAGER_HEALTH - fight.health[second]!).toBe(8);
    expect(fight.sim.tally).toMatchObject({ killed: 1, shamblersKilled: 1 });
  });
});

describe('a walker', () => {
  it('takes a blow as it passes a shambler and walks on to the camp as fast as with none', () => {
    const settle = (withShambler: boolean) => {
      const sim = createSim(mapFrom(Array.from({ length: SIZE }, () => '.'.repeat(SIZE))), population([{ members: [man()] }]));
      sim.tick = duskOf(4) - 1;
      place(sim, 0, centerX(sim) - 14, centerY(sim), VillagerState.Idle);
      sim.villagers.targetX[0] = sim.villagers.x[0]!;
      sim.villagers.targetY[0] = sim.villagers.y[0]!;
      if (withShambler) shamblerAt(sim, centerX(sim) - 6, centerY(sim));
      let struck = -1;
      while (sim.villagers.state[0] !== VillagerState.Settling) {
        step(sim);
        if (struck < 0 && sim.villagers.health[0]! < VILLAGER_HEALTH) struck = sim.tick - 1;
      }
      return { arrived: sim.tick, struck, health: sim.villagers.health[0] };
    };
    const hurt = settle(true);
    expect(hurt.struck).toBeGreaterThan(0);
    expect(hurt.health).toBe(VILLAGER_HEALTH - BLOWS.shambler.damage);
    expect(hurt.arrived).toBe(settle(false).arrived);
  });
});

describe('wounds', () => {
  it('heal by 2 at each dawn, up to 10, and only the living heal', () => {
    const sim = night([COUPLE, COUPLE]);
    const health = [3, 9, 10, 4];
    health.forEach((h, id) => (sim.villagers.health[id] = h));
    sim.villagers.state[3] = VillagerState.Dead;
    while (!isDawn(sim.tick)) step(sim);
    step(sim);
    expect(healths(sim)).toEqual([3 + HEAL, VILLAGER_HEALTH, VILLAGER_HEALTH, 4]);
    healWounds(sim);
    expect(healths(sim)).toEqual([3 + 2 * HEAL, VILLAGER_HEALTH, VILLAGER_HEALTH, 4]);
  });
});

describe('a game with strays', () => {
  it('plays tick for tick as the same game with none, up to the first tick a shambler holds a target', () => {
    const map = generateMap(7);
    const game = createSim(map, { ...SETTLERS, campFood: 20_000 });
    const none = createSim(map, { ...SETTLERS, campFood: 20_000, strayNight: NO_STRAYS });
    const columns = Object.entries(game.villagers).filter(([, column]) => ArrayBuffer.isView(column)) as [string, Uint8Array][];
    let strayTicks = 0;
    for (let tick = 0; tick < 40 * TICKS_PER_DAY; tick++) {
      step(game);
      step(none);
      if (game.monsters.target.some((target) => target >= 0)) break;
      if (game.monsters.state.some((state) => state !== MonsterState.Gone)) strayTicks++;
      if (tick % 10 !== 0) continue;
      for (const [name, column] of columns) {
        const rows = (column.length / 4096) * game.villagers.count;
        expect(column.subarray(0, rows), `${name} at tick ${game.tick}`).toEqual((none.villagers as unknown as Record<string, Uint8Array>)[name]!.subarray(0, rows));
      }
      expect(game.tally).toEqual(none.tally);
    }
    expect(game.monsters.target.some((target) => target >= 0)).toBe(true);
    expect(strayTicks).toBeGreaterThan(500);
  });
});

describe('a shambler on the hunt', () => {
  it('is one walking, attacking or breaking, and never one gone, turning back or looping', () => {
    const hunting = Object.entries(MonsterState)
      .filter(([, state]) => onTheHunt(state))
      .map(([name]) => name);
    expect(hunting).toEqual(['Walking', 'Attacking', 'Breaking']);
  });
});
