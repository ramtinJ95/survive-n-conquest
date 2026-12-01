import { describe, expect, it } from 'vitest';
import { finishBuilding } from './building';
import { Building, Job } from './buildings';
import { TICKS_PER_DAY, TICKS_PER_YEAR_OF_AGE, firstTickOf, seasonAt } from './calendar';
import { CAMP_RADIUS } from './camp';
import { BLOWS, LEVY_GROUND, villagerBlow } from './combat';
import { dawnTick, isDawn, isNight } from './daylight';
import { FORAGING } from './foraging';
import { Good, putDown } from './goods';
import { jobOf } from './jobs';
import { MonsterState, SHAMBLER_HEALTH } from './monsters';
import { Sex } from './names';
import { SiteSwitch } from './orders';
import { type Population, type Sim, type StartingHousehold, applyCommand, createSim, step } from './sim';
import { campEaters, campLacks } from './stocking';
import { CAMP_STORE, SPEARMAKER_SPEAR_LIMIT } from './stores';
import { ARMING_TASK, TASK_KINDS } from './tasks';
import { at, mapFrom } from './testMaps';
import { Cause, Leave, NO_TASK, VillagerState } from './villagerState';
import { die } from './villagers';

const SIZE = 64;
const NO_STRAYS = { day: -1, strays: 0 } as const;
const man = (age = 30) => ({ sex: Sex.Man, age });
const woman = (age = 28) => ({ sex: Sex.Woman, age });
const FORAGE = TASK_KINDS.indexOf(FORAGING) + 1;
const SPEAR = Good.Spear - 1;
const FOOD = Good.Food - 1;

function population(households: readonly StartingHousehold[]): Population {
  const villagers = households.reduce((sum, { members }) => sum + members.length, 0);
  return { villagers, monsters: 0, animals: false, campFood: 30, settlers: households, strayNight: NO_STRAYS };
}

/** Settlers on an open map with a forest strip to the east, at 08:00 on day 1. */
function settlement(households: readonly StartingHousehold[]): Sim {
  const rows = Array.from({ length: SIZE }, (_, y) => Array.from({ length: SIZE }, (_, x) => (x >= 44 && x <= 50 && y >= 20 && y <= 44 ? 'T' : '.')).join(''));
  return createSim(mapFrom(rows), population(households));
}

const bell = (sim: Sim) => applyCommand(sim, { kind: 'ringBell' });
const leaves = (sim: Sim) => Array.from(sim.villagers.leave.subarray(0, sim.villagers.count));
const centerX = (sim: Sim) => (sim.flow.goal % sim.map.size) + 0.5;
const centerY = (sim: Sim) => Math.floor(sim.flow.goal / sim.map.size) + 0.5;
const fromCenter = (sim: Sim, id: number) => Math.hypot(sim.villagers.x[id]! - centerX(sim), sim.villagers.y[id]! - centerY(sim));

/** A building of `kind` at (x, y) from the camp's tile, finished at once. Returns its slot. */
function finished(sim: Sim, kind: Building, dx: number, dy: number): number {
  const x = (sim.camp % sim.map.size) + dx;
  const y = Math.floor(sim.camp / sim.map.size) + dy;
  expect(applyCommand(sim, { kind: 'place', building: kind, x, y })).toMatchObject({ ok: true });
  const slot = sim.orders.siteOf[at(sim.map, x, y)]!;
  finishBuilding(sim, slot);
  return slot;
}

/** A spearmaker's hut that nobody works in, holding `spears`. */
function hutWith(sim: Sim, dx: number, dy: number, spears: number): number {
  const hut = finished(sim, Building.Spearmaker, dx, dy);
  applyCommand(sim, { kind: 'setPlaces', slot: hut, places: 0 });
  sim.stores.held[SPEAR]![hut] = spears;
  return hut;
}

function runUntil(sim: Sim, done: () => boolean, limit: number, each: () => void = () => {}): void {
  const end = sim.tick + limit;
  while (!done()) {
    if (sim.tick >= end) throw new Error(`not done by tick ${end}`);
    step(sim);
    each();
  }
}

/** The first tick of the night of day index `day`. */
const duskOf = (day: number) => {
  const start = firstTickOf(day);
  return start + TICKS_PER_DAY - dawnTick(seasonAt(start));
};

/** Puts a shambler out in row 0 at (x, y), walking toward the camp. */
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

describe('the bell', () => {
  it('calls every living man of 16 or more, with no workplace too, and no woman and no younger boy', () => {
    const sim = settlement([{ members: [man(30), woman(28), man(16), man(15)] }, { members: [man(60), woman(55)] }]);
    bell(sim);
    expect(leaves(sim)).toEqual([Leave.Levy, Leave.None, Leave.Levy, Leave.None, Leave.Levy, Leave.None]);
    expect([sim.levy.stands, sim.levy.men]).toEqual([true, 3]);
    bell(sim);
    expect(leaves(sim)).toEqual([0, 0, 0, 0, 0, 0]);
    expect([sim.levy.stands, sim.levy.men]).toEqual([false, 0]);
  });

  it('leaves out a dead man and does nothing once the settlement died out', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }]);
    die(sim, 0, Cause.OldAge);
    bell(sim);
    expect(leaves(sim)).toEqual([Leave.None, Leave.None]);
    die(sim, 1, Cause.OldAge);
    expect(sim.over).toBe(true);
    bell(sim);
    expect(sim.levy.stands).toBe(true);
  });

  it('calls a man the tick he turns 16 while the levy stands, and not a tick before', () => {
    const sim = settlement([{ members: [man(30), woman(28), man(15)] }]);
    const turns = 400;
    sim.villagers.born[2] = turns - 16 * TICKS_PER_YEAR_OF_AGE;
    bell(sim);
    runUntil(sim, () => sim.tick === turns, turns);
    expect(sim.villagers.leave[2]).toBe(Leave.None);
    step(sim);
    expect([sim.villagers.leave[2], sim.levy.men]).toEqual([Leave.Levy, 2]);
  });

  it('ends the task of each man it calls, and he puts down the log he carried where he stands', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }]);
    const x = (sim.camp % SIZE) + 6;
    const y = Math.floor(sim.camp / SIZE);
    applyCommand(sim, { kind: 'markArea', order: 'stockpile', area: { x0: x, y0: y, x1: x, y1: y } });
    expect(putDown(sim, at(sim.map, x - 8, y + 3), Good.Log, 1)).toBe(true);
    runUntil(sim, () => sim.villagers.carried[0] === Good.Log, TICKS_PER_DAY / 4);
    const tile = Math.floor(sim.villagers.y[0]!) * SIZE + Math.floor(sim.villagers.x[0]!);
    bell(sim);
    expect([sim.villagers.task[0], sim.villagers.carried[0], sim.map.stackGood[tile], sim.map.stackSize[tile]]).toEqual([NO_TASK, Good.None, Good.Log, 1]);
    expect(sim.villagers.state[0]).toBe(VillagerState.Marching);
  });
});

describe('the spears', () => {
  it('each man walks to the nearest hut that holds a spear no one spoke for, takes it, and one goes without when none is left', () => {
    const sim = settlement([{ members: [man(30), woman(5)] }, { members: [man(31), woman(5)] }, { members: [man(32), woman(5)] }]);
    const near = hutWith(sim, 6, 0, 1);
    const far = hutWith(sim, -12, 0, 1);
    bell(sim);
    expect([sim.villagers.task[0], sim.villagers.fromStore[0], sim.villagers.task[2], sim.villagers.fromStore[2], sim.villagers.task[4]]).toEqual([ARMING_TASK, near, ARMING_TASK, far, NO_TASK]);
    runUntil(sim, () => [0, 2, 4].every((id) => sim.villagers.state[id] === VillagerState.Standing), TICKS_PER_DAY / 4);
    expect([sim.villagers.weapon[0], sim.villagers.weapon[2], sim.villagers.weapon[4]]).toEqual([Good.Spear, Good.Spear, Good.None]);
    expect([sim.stores.held[SPEAR]![near], sim.stores.held[SPEAR]![far], sim.levy.armed]).toEqual([0, 0, 2]);
  });

  it('gives back the spear spoken for when the levy is dismissed before the man takes it', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }]);
    const hut = hutWith(sim, -10, 0, 1);
    bell(sim);
    expect(sim.stores.outbound[SPEAR]![hut]).toBe(1);
    bell(sim);
    expect([sim.stores.outbound[SPEAR]![hut], sim.stores.held[SPEAR]![hut], sim.villagers.weapon[0]]).toEqual([0, 1, Good.None]);
  });

  it('strike 3 health every 15 ticks within 1.5 tiles, against the 1 every 30 within 1 of fists', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }]);
    expect(BLOWS.spear).toEqual({ damage: 3, every: 15, reach: 1.5 });
    expect(villagerBlow(sim.villagers, 0)).toBe(BLOWS.fists);
    sim.villagers.weapon[0] = Good.Spear;
    expect(villagerBlow(sim.villagers, 0)).toBe(BLOWS.spear);
  });

  it('kill a shambler in 5 blows over 60 ticks in the hands of one levied man', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }]);
    hutWith(sim, 6, 0, 1);
    bell(sim);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing, TICKS_PER_DAY / 4);
    shamblerAt(sim, sim.villagers.x[0]! + 1.4, sim.villagers.y[0]!);
    const blows: number[] = [];
    let health = SHAMBLER_HEALTH;
    runUntil(sim, () => sim.monsters.state[0] === MonsterState.Gone, 200, () => {
      if (sim.monsters.health[0] === health) return;
      health = sim.monsters.health[0]!;
      blows.push(sim.tick - 1);
    });
    expect(blows.map((tick) => tick - blows[0]!)).toEqual([0, 15, 30, 45, 60]);
    expect(health).toBe(0);
  });
});

describe("the levy's ground", () => {
  it('a levied man fights a shambler within 15 tiles of the camp center and does not go for one beyond', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }]);
    bell(sim);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing && sim.villagers.x[0] === sim.villagers.spotX[0] && sim.villagers.y[0] === sim.villagers.spotY[0], TICKS_PER_DAY / 4);
    shamblerAt(sim, centerX(sim) + LEVY_GROUND + 1.5, centerY(sim));
    const standing = sim.villagers.x[0]!;
    step(sim);
    expect([sim.villagers.state[0], sim.villagers.foe[0], sim.villagers.x[0]]).toEqual([VillagerState.Standing, -1, standing]);
    sim.monsters.x[0] = centerX(sim) + LEVY_GROUND - 1;
    step(sim);
    expect([sim.villagers.state[0], sim.villagers.foe[0]]).toEqual([VillagerState.Fighting, 0]);
    expect(sim.villagers.x[0]!).toBeGreaterThan(standing);
  });

  it('a levied man with no shambler on the ground walks back to the camp and his spot there', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }]);
    bell(sim);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing, TICKS_PER_DAY / 4);
    sim.villagers.x[0] = centerX(sim) + 12;
    sim.villagers.state[0] = VillagerState.Fighting;
    runUntil(sim, () => sim.villagers.x[0] === sim.villagers.spotX[0] && sim.villagers.y[0] === sim.villagers.spotY[0], TICKS_PER_DAY / 8);
    expect(sim.villagers.state[0]).toBe(VillagerState.Standing);
    expect(fromCenter(sim, 0)).toBeLessThanOrEqual(CAMP_RADIUS);
  });
});

describe('held places', () => {
  it('a levied man keeps his place, nobody takes it, and the woman of his building goes on working', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }]);
    const hut = finished(sim, Building.Hut, 8, 0);
    expect([jobOf(sim, 0), jobOf(sim, 1)]).toEqual([Job.Forager, Job.Forager]);
    bell(sim);
    let manForaged = false;
    let womanForaged = false;
    runUntil(sim, () => sim.tick >= TICKS_PER_DAY / 3, TICKS_PER_DAY, () => {
      manForaged ||= sim.villagers.task[0] === FORAGE;
      womanForaged ||= sim.villagers.task[1] === FORAGE;
    });
    expect([sim.villagers.workplace[0], sim.villagers.workplace[1], sim.villagers.leave[0]]).toEqual([hut, hut, Leave.Levy]);
    expect([manForaged, womanForaged]).toEqual([false, true]);
  });

  it('nobody moves into the place of a levied man while a settler without a job stands free', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }, { members: [man(31), woman(29)] }]);
    const hut = finished(sim, Building.Hut, 8, 0);
    const workers = () => [0, 1, 2, 3].filter((id) => sim.villagers.workplace[id] === hut);
    const hired = workers();
    expect(hired.length).toBe(2);
    expect(hired.some((id) => sim.villagers.sex[id] === Sex.Man)).toBe(true);
    bell(sim);
    runUntil(sim, () => sim.tick >= TICKS_PER_DAY / 3, TICKS_PER_DAY);
    expect(workers()).toEqual(hired);
  });

  it("the player's places still rule: the last hired loses his place first, no place goes to a levied man, and he is free for one once dismissed", () => {
    const sim = settlement([{ members: [man(30), woman(5)] }, { members: [man(31), woman(5)] }]);
    const hut = finished(sim, Building.Hut, 8, 0);
    const first = sim.villagers.hired[0]! < sim.villagers.hired[2]! ? 0 : 2;
    const last = 2 - first;
    bell(sim);
    applyCommand(sim, { kind: 'setPlaces', slot: hut, places: 1 });
    expect([sim.villagers.workplace[first], sim.villagers.workplace[last], sim.villagers.leave[last]]).toEqual([hut, -1, Leave.Levy]);
    applyCommand(sim, { kind: 'setPlaces', slot: hut, places: 2 });
    expect(sim.villagers.workplace[last]).toBe(-1);
    bell(sim);
    expect([sim.villagers.workplace[first], sim.villagers.workplace[last]]).toEqual([hut, hut]);
  });

  it('an exempt building keeps its men at work, and exempting it while the levy stands sends them back to it', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }]);
    const hut = finished(sim, Building.Hut, 8, 0);
    applyCommand(sim, { kind: 'setSwitch', slot: hut, switch: SiteSwitch.Exempt, on: true });
    bell(sim);
    expect(leaves(sim)).toEqual([Leave.None, Leave.None]);
    applyCommand(sim, { kind: 'setSwitch', slot: hut, switch: SiteSwitch.Exempt, on: false });
    step(sim);
    expect([sim.villagers.leave[0], sim.levy.men]).toEqual([Leave.Levy, 1]);
    applyCommand(sim, { kind: 'setSwitch', slot: hut, switch: SiteSwitch.Exempt, on: true });
    step(sim);
    expect([sim.villagers.leave[0], sim.levy.men, sim.villagers.workplace[0]]).toEqual([Leave.None, 0, hut]);
  });
});

describe('the exemption switch', () => {
  it('is off on a building until the player sets it, and a house, a site, and a barn take none', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }]);
    const hut = finished(sim, Building.Hut, 8, 0);
    const house = finished(sim, Building.House, -8, 0);
    const barn = finished(sim, Building.Barn, 0, 8);
    const x = (sim.camp % SIZE) + 8;
    const y = Math.floor(sim.camp / SIZE) - 10;
    applyCommand(sim, { kind: 'place', building: Building.Lodge, x, y });
    const site = sim.orders.siteOf[at(sim.map, x, y)]!;
    expect([hut, house, barn, site].map((slot) => sim.orders.sites.switches[slot])).toEqual([0, 0, 0, 0]);
    for (const slot of [hut, house, barn, site]) applyCommand(sim, { kind: 'setSwitch', slot, switch: SiteSwitch.Exempt, on: true });
    expect([hut, house, barn, site].map((slot) => sim.orders.sites.switches[slot])).toEqual([SiteSwitch.Exempt, 0, 0, 0]);
  });
});

describe('the levy by night', () => {
  it('stands at the camp, eats there, and is judged there, and the camp is stocked for a levied man who lives in a house', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }]);
    const house = finished(sim, Building.House, -8, 0);
    sim.stores.held[FOOD]![house] = 10;
    expect([campEaters(sim), sim.households.atCamp]).toEqual([0, 0]);
    sim.tick = duskOf(0) - 200;
    bell(sim);
    expect(campEaters(sim)).toBe(1);
    sim.stores.held[FOOD]![CAMP_STORE] = 0;
    expect(campLacks(sim)).toBe(1);
    sim.stores.held[FOOD]![CAMP_STORE] = 5;
    runUntil(sim, () => isNight(sim.tick - 1) && sim.villagers.state[1] === VillagerState.Inside, 400);
    expect(sim.villagers.state[0]).toBe(VillagerState.Standing);
    expect([sim.stores.held[FOOD]![CAMP_STORE], sim.stores.held[FOOD]![house], sim.villagers.missedMeals[0], sim.villagers.judged[0]]).toEqual([4, 9, 0, 1]);
    runUntil(sim, () => !isNight(sim.tick), TICKS_PER_DAY);
    expect([sim.villagers.state[0], sim.villagers.leave[0], sim.villagers.missedMeals[0], sim.villagers.coldNights[0]]).toEqual([VillagerState.Standing, Leave.Levy, 0, 0]);
    bell(sim);
    expect(campEaters(sim)).toBe(0);
  });

  it('a man judged at his house that night keeps that judgement, and is judged at the camp from the next night', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }]);
    const house = finished(sim, Building.House, -8, 0);
    sim.stores.held[FOOD]![house] = 10;
    sim.tick = duskOf(0) - 1;
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Inside && sim.villagers.state[1] === VillagerState.Inside, 400);
    const camp = sim.stores.held[FOOD]![CAMP_STORE]!;
    expect(sim.stores.held[FOOD]![house]).toBe(8);
    bell(sim);
    runUntil(sim, () => !isNight(sim.tick), TICKS_PER_DAY);
    expect([sim.stores.held[FOOD]![CAMP_STORE], sim.stores.held[FOOD]![house], sim.villagers.missedMeals[0]]).toEqual([camp, 8, 0]);
    runUntil(sim, () => sim.tick === duskOf(1) + 1, TICKS_PER_DAY);
    expect([sim.stores.held[FOOD]![CAMP_STORE], sim.villagers.judged[0]]).toEqual([camp - 1, 1]);
  });

  it('a man dismissed in the night after his meal at the camp goes home and is not judged again', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }]);
    const house = finished(sim, Building.House, -8, 0);
    sim.stores.held[FOOD]![house] = 10;
    sim.tick = duskOf(0) - 100;
    bell(sim);
    runUntil(sim, () => sim.villagers.judged[0] === 1, 400);
    bell(sim);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Inside, 400);
    expect([sim.stores.held[FOOD]![house], sim.villagers.leave[0]]).toEqual([9, Leave.None]);
    runUntil(sim, () => !isNight(sim.tick), TICKS_PER_DAY);
    expect([sim.villagers.missedMeals[0], sim.villagers.coldNights[0]]).toEqual([0, 0]);
  });
});

describe('the dismissal', () => {
  it('sends each man back to his old job with his spear', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }]);
    const hut = finished(sim, Building.Hut, 8, 0);
    hutWith(sim, 0, 8, 1);
    bell(sim);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing, TICKS_PER_DAY / 4);
    bell(sim);
    expect([sim.villagers.leave[0], sim.villagers.state[0], sim.villagers.workplace[0], sim.villagers.weapon[0]]).toEqual([Leave.None, VillagerState.Idle, hut, Good.Spear]);
    runUntil(sim, () => sim.villagers.task[0] === FORAGE, TICKS_PER_DAY / 4);
  });
});

describe('a spear on the ground', () => {
  it('lies where its man died, and a settler without a job carries it to the nearest spearmaker’s hut with room', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }, { members: [man(70), woman(5)] }]);
    const full = hutWith(sim, 6, 0, SPEARMAKER_SPEAR_LIMIT);
    const roomy = hutWith(sim, -14, 0, 0);
    sim.villagers.weapon[2] = Good.Spear;
    sim.villagers.x[2] = centerX(sim) + 3;
    const tile = at(sim.map, Math.floor(sim.villagers.x[2]!), Math.floor(sim.villagers.y[2]!));
    die(sim, 2, Cause.Shambler);
    expect([sim.map.stackGood[tile], sim.map.stackSize[tile], sim.villagers.weapon[2]]).toEqual([Good.Spear, 1, Good.None]);
    runUntil(sim, () => sim.stores.held[SPEAR]![roomy] === 1, TICKS_PER_DAY / 2);
    expect([sim.stores.held[SPEAR]![full], sim.map.stackGood[tile]]).toEqual([SPEARMAKER_SPEAR_LIMIT, Good.None]);
  });

  it('stays on the ground while no spearmaker’s hut has room', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }]);
    hutWith(sim, 6, 0, SPEARMAKER_SPEAR_LIMIT);
    const tile = at(sim.map, Math.floor(centerX(sim)) + 3, Math.floor(centerY(sim)));
    expect(putDown(sim, tile, Good.Spear, 1)).toBe(true);
    runUntil(sim, () => sim.tick >= TICKS_PER_DAY / 4, TICKS_PER_DAY);
    expect([sim.map.stackGood[tile], sim.map.stackSize[tile]]).toEqual([Good.Spear, 1]);
  });
});

describe('the reviewed cases', () => {
  it('a levied man walks round a barn between him and his foe', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }]);
    finished(sim, Building.Barn, 6, 0);
    bell(sim);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing, TICKS_PER_DAY / 4);
    sim.villagers.x[0] = centerX(sim) + 9;
    sim.villagers.y[0] = centerY(sim);
    shamblerAt(sim, centerX(sim) + 2.5, centerY(sim));
    sim.monsters.state[0] = MonsterState.TurningBack;
    let reached = false;
    runUntil(sim, () => reached, 300, () => {
      sim.monsters.state[0] = MonsterState.Walking;
      sim.monsters.x[0] = centerX(sim) + 2.5;
      sim.monsters.y[0] = centerY(sim);
      reached = Math.hypot(sim.villagers.x[0]! - sim.monsters.x[0]!, sim.villagers.y[0]! - sim.monsters.y[0]!) <= BLOWS.fists.reach;
    });
  });

  it('a man dismissed just before the dawn is judged as usual the next night', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }]);
    sim.tick = duskOf(0) - 100;
    bell(sim);
    runUntil(sim, () => sim.villagers.judged[0] === 1, 400);
    runUntil(sim, () => !isNight(sim.tick), TICKS_PER_DAY);
    bell(sim);
    step(sim);
    expect(sim.villagers.judged[0]).toBe(0);
    const camp = sim.stores.held[FOOD]![CAMP_STORE]!;
    runUntil(sim, () => sim.villagers.judged[0] === 1, TICKS_PER_DAY);
    expect(isNight(sim.tick - 1)).toBe(true);
    expect(sim.stores.held[FOOD]![CAMP_STORE]).toBeLessThan(camp);
  });

  it('a man dismissed on his way to the camp just before the dawn is judged as one who never came home', () => {
    const wide = 180;
    const sim = createSim(mapFrom(Array.from({ length: wide }, () => '.'.repeat(wide))), population([{ members: [man(30), woman(28)] }]));
    hutWith(sim, -80, 0, 1);
    sim.tick = duskOf(4) - 1;
    bell(sim);
    runUntil(sim, () => isDawn(sim.tick), TICKS_PER_DAY);
    expect([sim.villagers.judged[0], sim.villagers.weapon[0], sim.villagers.state[0] === VillagerState.Standing]).toEqual([0, Good.Spear, false]);
    bell(sim);
    step(sim);
    expect([sim.villagers.missedMeals[0], sim.villagers.leave[0]]).toEqual([1, Leave.None]);
  });

  it('a spear made and a spear carried back count the same room in the hut, so it never holds more than 12', () => {
    const sim = settlement([{ members: [man(30), woman(28)] }, { members: [man(70), woman(5)] }]);
    const hut = hutWith(sim, 6, 0, SPEARMAKER_SPEAR_LIMIT - 1);
    sim.workshops.input[hut] = 1;
    const tile = at(sim.map, Math.floor(centerX(sim)) - 3, Math.floor(centerY(sim)));
    expect(putDown(sim, tile, Good.Spear, 1)).toBe(true);
    runUntil(sim, () => sim.tick >= TICKS_PER_DAY / 4, TICKS_PER_DAY);
    expect([sim.stores.held[SPEAR]![hut], sim.stores.inbound[SPEAR]![hut], sim.map.stackGood[tile]]).toEqual([SPEARMAKER_SPEAR_LIMIT - 1, 0, Good.Spear]);
    sim.workshops.input[hut] = 0;
    runUntil(sim, () => sim.stores.held[SPEAR]![hut] === SPEARMAKER_SPEAR_LIMIT, TICKS_PER_DAY / 2);
    expect(sim.map.stackGood[tile]).toBe(Good.None);
  });
});
