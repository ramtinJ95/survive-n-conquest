import { describe, expect, it } from 'vitest';
import { Building } from './buildings';
import { SEASONS, TICKS_PER_DAY, TICKS_PER_SECOND, dayIndexAt, firstTickOf, seasonAt } from './calendar';
import { dawnTick, isDawn, isNight } from './daylight';
import { generateMap } from './mapgen';
import {
  ALARM_REACH,
  CLEAR_OF,
  DAYLIGHT_TICKS,
  MAX_MONSTERS,
  MonsterState,
  SHAMBLER_HEALTH,
  SHAMBLER_STEP,
  STRAY_RING,
  Side,
  comeOut,
  settleTrail,
  straysOn,
  strayTiles,
} from './monsters';
import { type Population, type Sim, applyCommand, createSim, populationFor, step } from './sim';
import { TileKind, walkable } from './map';
import { mapFrom } from './testMaps';
import { VILLAGER_STEP } from './villagers';
import { VillagerState } from './villagerState';

const SIZE = 128;
/** Open grass, with water on the tiles `water` names. */
function openMap(water: (x: number, y: number) => boolean = () => false) {
  return mapFrom(Array.from({ length: SIZE }, (_, y) => Array.from({ length: SIZE }, (_, x) => (water(x, y) ? '~' : '.')).join('')));
}
const ONE: Population = { villagers: 1, monsters: 0, animals: false };
/** No settler for a stray to see, so it walks to the camp and back undisturbed. */
const NOBODY_HERE: Population = { villagers: 0, monsters: 0, animals: false };

/** The first tick of the night of day index `day`. */
const duskOf = (day: number) => {
  const start = firstTickOf(day);
  return start + TICKS_PER_DAY - dawnTick(seasonAt(start));
};

const campX = (sim: Sim) => (sim.flow.goal % sim.map.size) + 0.5;
const campY = (sim: Sim) => Math.floor(sim.flow.goal / sim.map.size) + 0.5;
const fromCamp = (sim: Sim, x: number, y: number) => Math.hypot(x - campX(sim), y - campY(sim));
const living = (sim: Sim) => Array.from(sim.monsters.state.subarray(0, sim.monsters.used)).flatMap((state, row) => (state === MonsterState.Gone ? [] : [row]));

/** A simulation on `map` whose clock stands at the dusk of day index `day`, with its settler held at the camp. */
function atDusk(map = openMap(), day = 7, population = ONE): Sim {
  const sim = createSim(map, population);
  sim.tick = duskOf(day) - 1;
  return sim;
}

function stepUntil(sim: Sim, done: () => boolean, most = 10 * TICKS_PER_DAY): void {
  for (let tick = 0; tick < most && !done(); tick++) step(sim);
  expect(done()).toBe(true);
}

describe('the nights with a stray', () => {
  it('draw the same nights on every run, and none before the night of day 4', () => {
    const nights = (seed: number) => Array.from({ length: 48 }, (_, day) => straysOn(seed, day, seasonAt(firstTickOf(day))));
    expect(nights(7)).toEqual(nights(7));
    expect(nights(7)).not.toEqual(nights(8));
    expect(nights(7).slice(0, 3)).toEqual([0, 0, 0]);
  });

  it('bring a stray on 1 night in 3 in spring, 1 in 2 in summer, and every night in autumn and winter, with 2 on 1 winter night in 3', () => {
    const NIGHTS = 6000;
    const share = (season: (typeof SEASONS)[number], count: number) => {
      let matched = 0;
      for (let day = 3; day < 3 + NIGHTS; day++) if (straysOn(7, day, season) === count) matched++;
      return matched / NIGHTS;
    };
    expect(share('Spring', 1)).toBeCloseTo(1 / 3, 1);
    expect(share('Spring', 2)).toBe(0);
    expect(share('Summer', 1)).toBeCloseTo(1 / 2, 1);
    expect(share('Autumn', 1)).toBe(1);
    expect(share('Winter', 0)).toBe(0);
    expect(share('Winter', 2)).toBeCloseTo(1 / 3, 1);
  });

  it('put the drawn strays out at dusk in a game, on the same tiles on every run', () => {
    const outs = () => {
      const sim = createSim(generateMap(7), { villagers: 8, monsters: 0, campFood: 20_000 });
      const seen: string[] = [];
      for (let tick = 0; tick < 12 * TICKS_PER_DAY; tick++) {
        const before = sim.monsters.used;
        step(sim);
        for (let row = before; row < sim.monsters.used; row++) seen.push(`${sim.tick - 1}:${sim.monsters.home[row]}`);
      }
      return seen;
    };
    const first = outs();
    expect(first.length).toBeGreaterThan(0);
    expect(outs()).toEqual(first);
    for (const out of first) expect(isNight(Number(out.split(':')[0])) && !isNight(Number(out.split(':')[0]) - 1)).toBe(true);
  });
});

describe('the tile a stray comes out on', () => {
  it('lies 30 to 40 tiles from the camp, with a walk to it, and no settler or building within 20 tiles', () => {
    const sim = atDusk();
    sim.villagers.x[0] = campX(sim) + 28;
    sim.villagers.y[0] = campY(sim);
    expect(applyCommand(sim, { kind: 'place', building: Building.House, x: Math.floor(campX(sim)), y: Math.floor(campY(sim)) - 25 })).toMatchObject({ ok: true });
    const count = strayTiles(sim, true);
    expect(count).toBeGreaterThan(1000);
    for (const tile of sim.monsters.candidates.subarray(0, count)) {
      const x = (tile % SIZE) + 0.5;
      const y = Math.floor(tile / SIZE) + 0.5;
      expect(fromCamp(sim, x, y)).toBeGreaterThanOrEqual(STRAY_RING.near);
      expect(fromCamp(sim, x, y)).toBeLessThanOrEqual(STRAY_RING.far);
      expect(sim.flow.next[tile]).not.toBe(-1);
      expect(Math.hypot(x - sim.villagers.x[0]!, y - sim.villagers.y[0]!)).toBeGreaterThan(CLEAR_OF);
      expect(Math.hypot(x - campX(sim), y - (campY(sim) - 25))).toBeGreaterThan(CLEAR_OF);
    }
    const east = Array.from(sim.monsters.candidates.subarray(0, count)).filter((tile) => (tile % SIZE) + 0.5 > campX(sim) + 25);
    expect(east.length).toBeGreaterThan(0);
    expect(strayTiles(sim, false)).toBeGreaterThan(count);
  });

  it('has a walk to the camp: an island in the ring takes none', () => {
    const sim0 = createSim(openMap(), ONE);
    const cx = Math.floor(campX(sim0));
    const cy = Math.floor(campY(sim0));
    const island = (x: number, y: number) => x >= cx + 32 && x <= cx + 38 && Math.abs(y - cy) <= 3;
    const shore = (x: number, y: number) => x >= cx + 31 && x <= cx + 39 && Math.abs(y - cy) <= 4 && !island(x, y);
    const sim = atDusk(openMap(shore));
    const count = strayTiles(sim, true);
    const tiles = Array.from(sim.monsters.candidates.subarray(0, count));
    expect(tiles.length).toBeGreaterThan(1000);
    expect(tiles.filter((tile) => island(tile % SIZE, Math.floor(tile / SIZE)))).toEqual([]);
    expect(strayTiles(atDusk(), true)).toBeGreaterThan(count);
  });

  it('lies in a ring 10 tiles wider each time the ring before holds none, and no stray comes when none holds one up to the map edge', () => {
    const sim0 = createSim(openMap(), ONE);
    const cx = campX(sim0);
    const cy = campY(sim0);
    const ring = (x: number, y: number) => {
      const distance = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      return distance >= 29 && distance <= 50.5;
    };
    const sim = atDusk(openMap((x, y) => ring(x, y) && !(x === Math.floor(cx) && y < cy)));
    sim.villagers.x[0] = cx;
    sim.villagers.y[0] = cy - 35;
    const count = strayTiles(sim, true);
    expect(count).toBeGreaterThan(0);
    for (const tile of sim.monsters.candidates.subarray(0, count)) {
      const distance = fromCamp(sim, (tile % SIZE) + 0.5, Math.floor(tile / SIZE) + 0.5);
      expect(distance).toBeGreaterThan(50);
      expect(distance).toBeLessThanOrEqual(60);
    }

    const crowded = atDusk(openMap(), 7, { villagers: 64, monsters: 0, animals: false });
    for (let id = 0; id < 64; id++) {
      crowded.villagers.x[id] = 4 + (id % 8) * 16;
      crowded.villagers.y[id] = 4 + Math.floor(id / 8) * 16;
    }
    expect(strayTiles(crowded, true)).toBe(0);
    comeOut(crowded, 6, 2);
    expect(living(crowded)).toEqual([]);
  });
});

describe('a stray', () => {
  it('comes out at dusk with full health, walks 0.5 tiles a second toward the camp, and stands on the last tile before it', () => {
    const sim = atDusk(openMap(), 7, NOBODY_HERE);
    comeOut(sim, 6, 1);
    const [row] = living(sim);
    expect(row).toBe(0);
    expect(sim.monsters.state[row!]).toBe(MonsterState.Walking);
    expect(sim.monsters.health[row!]).toBe(SHAMBLER_HEALTH);
    const start = sim.flow.walk[sim.monsters.home[row!]!]!;
    let walked = 0;
    let longest = 0;
    for (let tick = 0; tick < 200; tick++) {
      const [x, y] = [sim.monsters.x[row!]!, sim.monsters.y[row!]!];
      step(sim);
      const stepLength = Math.hypot(sim.monsters.x[row!]! - x, sim.monsters.y[row!]! - y);
      longest = Math.max(longest, stepLength);
      walked += stepLength;
    }
    expect(SHAMBLER_STEP * TICKS_PER_SECOND).toBeCloseTo(0.5, 10);
    expect(longest).toBeLessThanOrEqual(SHAMBLER_STEP + 1e-5);
    expect(walked).toBeCloseTo(200 * SHAMBLER_STEP, 2);
    const tile = Math.floor(sim.monsters.y[row!]!) * SIZE + Math.floor(sim.monsters.x[row!]!);
    expect(sim.flow.walk[tile]!).toBeLessThan(start - 9);
    const tileOf = () => Math.floor(sim.monsters.y[row!]!) * SIZE + Math.floor(sim.monsters.x[row!]!);
    stepUntil(sim, () => sim.flow.next[tileOf()] === sim.flow.goal, 2000);
    for (let tick = 0; tick < 50 && isNight(sim.tick); tick++) step(sim);
    const [x, y] = [sim.monsters.x[row!]!, sim.monsters.y[row!]!];
    for (let tick = 0; tick < 50 && isNight(sim.tick); tick++) step(sim);
    expect([sim.monsters.x[row!], sim.monsters.y[row!]]).toEqual([x, y]);
    expect(sim.flow.next[tileOf()]).toBe(sim.flow.goal);
    expect([x % 1, y % 1]).toEqual([0.5, 0.5]);
    expect(fromCamp(sim, x, y)).toBeLessThan(1.5);
  });

  it('turns back at dawn toward the tile it came out on, along the way it came', () => {
    const sim = atDusk(openMap(), 7, NOBODY_HERE);
    comeOut(sim, 6, 1);
    const home = sim.monsters.home[0]!;
    const path: number[] = [];
    stepUntil(sim, () => isDawn(sim.tick));
    for (let row = 0; row < 1; row++) expect(sim.monsters.state[row]).toBe(MonsterState.Walking);
    const tileOf = () => Math.floor(sim.monsters.y[0]!) * SIZE + Math.floor(sim.monsters.x[0]!);
    const homeX = (home % SIZE) + 0.5;
    const homeY = Math.floor(home / SIZE) + 0.5;
    const before = Math.hypot(sim.monsters.x[0]! - homeX, sim.monsters.y[0]! - homeY);
    step(sim);
    expect(sim.monsters.state[0]).toBe(MonsterState.TurningBack);
    for (let tick = 0; tick < 400; tick++) {
      step(sim);
      if (path.at(-1) !== tileOf()) path.push(tileOf());
    }
    expect(Math.hypot(sim.monsters.x[0]! - homeX, sim.monsters.y[0]! - homeY)).toBeLessThan(before - 15);
    for (let at = 1; at < path.length; at++) expect(sim.flow.next[path[at]!]).toBe(path[at - 1]);
  });

  /** A stray put out at the dusk of day 7 on the open map, its settler away in a corner, with the clock at the next dawn. */
  function walkedToDawn() {
    const sim = atDusk(openMap(), 7, NOBODY_HERE);
    comeOut(sim, 6, 1);
    stepUntil(sim, () => isDawn(sim.tick));
    return sim;
  }
  const trailOf = (sim: Sim) => Array.from(sim.monsters.trail.subarray(0, sim.monsters.trailLength[0]));
  const centerOf = (tile: number) => [(tile % SIZE) + 0.5, Math.floor(tile / SIZE) + 0.5] as const;

  it('turned back between two centers, walks first to the last center it reached', () => {
    const sim = walkedToDawn();
    const last = trailOf(sim).at(-1)!;
    const [lx, ly] = centerOf(last);
    if (sim.monsters.x[0] === lx && sim.monsters.y[0] === ly) {
      sim.monsters.x[0] = lx + 0.3;
      sim.monsters.y[0] = ly;
    }
    const before = Math.hypot(sim.monsters.x[0]! - lx, sim.monsters.y[0]! - ly);
    step(sim);
    expect(sim.monsters.state[0]).toBe(MonsterState.TurningBack);
    expect(Math.hypot(sim.monsters.x[0]! - lx, sim.monsters.y[0]! - ly)).toBeCloseTo(before - SHAMBLER_STEP, 4);
  });

  it('stands rather than walk back through a building finished on its way, walks on after one moved it onto its trail, and stands when one moved it off its trail', () => {
    const blocked = walkedToDawn();
    step(blocked);
    const ahead = trailOf(blocked).at(-3)!;
    blocked.map.kinds[ahead] = TileKind.Built;
    for (let tick = 0; tick < 200; tick++) {
      step(blocked);
      expect(walkable(blocked.map, Math.floor(blocked.monsters.y[0]!) * SIZE + Math.floor(blocked.monsters.x[0]!))).toBe(true);
    }

    const moved = walkedToDawn();
    step(moved);
    const trail = trailOf(moved);
    const [px, py] = centerOf(trail.at(-2)!);
    moved.monsters.x[0] = px;
    moved.monsters.y[0] = py;
    settleTrail(moved, 0);
    const length = moved.monsters.trailLength[0]!;
    for (let tick = 0; tick < 100; tick++) step(moved);
    expect(moved.monsters.trailLength[0]!).toBeLessThan(length - 2);

    const cut = walkedToDawn();
    step(cut);
    const [nx, ny] = centerOf(trailOf(cut).at(-1)!);
    cut.monsters.x[0] = nx + 3;
    cut.monsters.y[0] = ny;
    settleTrail(cut, 0);
    step(cut);
    const [sx, sy] = [cut.monsters.x[0], cut.monsters.y[0]];
    for (let tick = 0; tick < 50; tick++) step(cut);
    expect([cut.monsters.x[0], cut.monsters.y[0]]).toEqual([sx, sy]);
  });

  it('loses 1 health every 30 ticks from the dawn and is gone 450 ticks after it', () => {
    const sim = atDusk(openMap(), 7, NOBODY_HERE);
    comeOut(sim, 6, 1);
    stepUntil(sim, () => isDawn(sim.tick));
    const dawn = sim.tick;
    const healthAt: number[] = [];
    while (sim.tick <= dawn + 450) {
      step(sim);
      healthAt.push(sim.monsters.health[0]!);
      if (sim.tick - 1 === dawn + 449) expect(sim.monsters.state[0]).toBe(MonsterState.TurningBack);
    }
    expect(healthAt[DAYLIGHT_TICKS - 1]).toBe(SHAMBLER_HEALTH);
    expect(healthAt[DAYLIGHT_TICKS]).toBe(SHAMBLER_HEALTH - 1);
    expect(healthAt[449]).toBe(1);
    expect(sim.monsters.state[0]).toBe(MonsterState.Gone);
    expect(living(sim)).toEqual([]);
  });
});

describe('the alarm', () => {
  /** A night begun with its drawn strays taken off, and a stray put out on the tile `dx` east and `dy` south of the camp. */
  function strayAt(dx: number, dy: number) {
    const sim = atDusk();
    step(sim);
    step(sim);
    sim.monsters.state.fill(MonsterState.Gone);
    const tile = (Math.floor(campY(sim)) + dy) * SIZE + Math.floor(campX(sim)) + dx;
    const monsters = sim.monsters;
    monsters.state[0] = MonsterState.Walking;
    monsters.x[0] = (tile % SIZE) + 0.5;
    monsters.y[0] = Math.floor(tile / SIZE) + 0.5;
    monsters.health[0] = SHAMBLER_HEALTH;
    monsters.home[0] = tile;
    monsters.trail[0] = tile;
    monsters.trailLength[0] = 1;
    monsters.used = 1;
    return sim;
  }
  const holdSettler = (sim: Sim) => {
    sim.villagers.x[0] = sim.villagers.targetX[0] = campX(sim);
    sim.villagers.y[0] = sim.villagers.targetY[0] = campY(sim);
  };

  it('sounds once a night, the first time a shambler comes within 20 tiles of a settler, and names its side', () => {
    const sim = strayAt(-30, -30);
    for (let tick = 0; tick < 2000 && sim.monsters.alarmAt < 0; tick++) {
      holdSettler(sim);
      step(sim);
    }
    const first = sim.monsters.alarmAt;
    sim.villagers.state[0] = VillagerState.Inside;
    expect(first).toBeGreaterThan(sim.monsters.duskAt);
    expect(sim.monsters.alarmSide).toBe(Side.NorthWest);
    const at = Math.hypot(sim.monsters.x[0]! - campX(sim), sim.monsters.y[0]! - campY(sim));
    expect(at).toBeLessThanOrEqual(ALARM_REACH);
    expect(at).toBeGreaterThan(ALARM_REACH - SHAMBLER_STEP - VILLAGER_STEP);
    stepUntil(sim, () => isDawn(sim.tick));
    expect(sim.monsters.alarmAt).toBe(first);
  });

  it('names the side of the camp a shambler stands on, by eighths of the compass, north toward the top row', () => {
    const sides: [number, number, Side][] = [
      [19, 0, Side.East], [12, -12, Side.NorthEast], [0, -19, Side.North], [-12, -12, Side.NorthWest],
      [-19, 0, Side.West], [-12, 12, Side.SouthWest], [0, 19, Side.South], [12, 12, Side.SouthEast],
    ];
    for (const [dx, dy, side] of sides) {
      const sim = strayAt(dx, dy);
      holdSettler(sim);
      step(sim);
      expect(sim.monsters.alarmSide, `${dx}, ${dy}`).toBe(side);
    }
  });

  it('drops the clock to 1× when it runs faster, and leaves it where the player sets it after that', () => {
    const sim = strayAt(0, 19);
    applyCommand(sim, { kind: 'setSpeed', speed: 8 });
    holdSettler(sim);
    step(sim);
    expect(sim.monsters.alarmAt).toBe(sim.tick - 1);
    expect(sim.speed).toBe(1);
    applyCommand(sim, { kind: 'setSpeed', speed: 4 });
    for (let tick = 0; tick < 200; tick++) step(sim);
    expect(sim.speed).toBe(4);
  });

  it('sounds for a building within 20 tiles too, and not for a shambler farther from everything', () => {
    const sim = strayAt(0, -35);
    sim.villagers.x[0] = 4.5;
    sim.villagers.y[0] = 120.5;
    expect(applyCommand(sim, { kind: 'place', building: Building.House, x: Math.floor(campX(sim)), y: Math.floor(campY(sim)) - 8 })).toMatchObject({ ok: true });
    let alarmAt = -1;
    for (let tick = 0; tick < 400 && alarmAt < 0; tick++) {
      step(sim);
      if (sim.monsters.alarmAt >= 0) alarmAt = sim.tick - 1;
    }
    expect(alarmAt).toBeGreaterThan(0);
    const houseEdge = Math.floor(campY(sim)) - 8 - 1 + 0.5;
    expect(houseEdge - sim.monsters.y[0]!).toBeLessThanOrEqual(ALARM_REACH);
    expect(sim.monsters.alarmSide).toBe(Side.North);
  });
});

describe('the benchmark load', () => {
  it('walks in the first rows of the table without end, and leaves the table no room for a stray', () => {
    const sim = createSim(generateMap(7, 64), { villagers: 0, monsters: MAX_MONSTERS });
    expect(sim.monsters.used).toBe(MAX_MONSTERS);
    sim.tick = duskOf(10) - 1;
    for (let tick = 0; tick < 2 * TICKS_PER_DAY; tick++) step(sim);
    expect(Array.from(new Set(sim.monsters.state))).toEqual([MonsterState.Looping]);
    expect(sim.monsters.alarmAt).toBe(-1);
  });

  it('keeps its looping rows beside the strays of a game with both, and loses none at dawn', () => {
    const sim = atDusk(openMap(), 7, { ...NOBODY_HERE, monsters: 5 });
    expect(living(sim)).toEqual([0, 1, 2, 3, 4]);
    step(sim);
    step(sim);
    expect(sim.monsters.state[5]).toBe(MonsterState.Walking);
    stepUntil(sim, () => sim.monsters.state[5] === MonsterState.Gone);
    expect(living(sim)).toEqual([0, 1, 2, 3, 4]);
  });

  it('brings no stray on any night with the strays setting off', () => {
    const sim = createSim(openMap(), populationFor(null, '100', 'off', null, 'off'));
    sim.tick = duskOf(7) - 1;
    for (let tick = 0; tick < 2; tick++) step(sim);
    expect(straysOn(sim.seed, 7, seasonAt(sim.tick))).toBe(1);
    expect(sim.monsters.used).toBe(0);
    expect(populationFor(null, null, null, null, null).strayNight).toBeUndefined();
  });

  it('puts a night\'s strays out at the dusk its population names, and on no other night', () => {
    const sim = createSim(openMap(), { villagers: 1, monsters: 0, animals: false, strayNight: { day: 8, strays: 500 } });
    sim.tick = duskOf(7) - 1;
    for (let tick = 0; tick < 2; tick++) step(sim);
    expect(sim.monsters.used).toBe(0);
    stepUntil(sim, () => sim.tick === duskOf(8) + 1);
    expect(living(sim).length).toBe(500);
    expect(dayIndexAt(sim.monsters.duskAt)).toBe(8);
  });
});
