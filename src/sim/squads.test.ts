import { describe, expect, it } from 'vitest';
import { fellSegment, finishBuilding } from './building';
import { Building } from './buildings';
import { TICKS_PER_DAY, TICKS_PER_YEAR_OF_AGE, firstTickOf, seasonAt } from './calendar';
import { CAMP_RADIUS } from './camp';
import { BLOWS, type Blow, blowReaches, listShambler } from './combat';
import { dawnTick, isNight } from './daylight';
import { closeGates } from './gates';
import { Good } from './goods';
import { clearGrid } from './grid';
import { TileKind } from './map';
import { MonsterState, SHAMBLER_HEALTH } from './monsters';
import { Sex } from './names';
import { type OrderCommand, SiteState, SiteSwitch } from './orders';
import { NO_STRAYS, type Population, type Sim, type StartingHousehold, applyCommand, createSim, step } from './sim';
import { MAX_SQUADS, PostKind, SQUAD_MEN, SquadKind, createLineScratch, layLine, squadFoe } from './squads';
import { at, mapFrom } from './testMaps';
import { Cause, Leave, VillagerState } from './villagerState';
import { die } from './villagers';

const SIZE = 40;
const NOBODY: Population = { villagers: 0, monsters: 0, animals: false, strayNight: NO_STRAYS };
const grass = (size = SIZE) => Array.from({ length: size }, () => '.'.repeat(size));

/** An open map with nobody on it, its camp on tile (19, 19). */
function openMap(rows: readonly string[] = grass()): { sim: Sim; cx: number; cy: number } {
  const sim = createSim(mapFrom(rows), NOBODY);
  const cx = sim.camp % SIZE;
  const cy = Math.floor(sim.camp / SIZE);
  expect([cx, cy]).toEqual([19, 19]);
  return { sim, cx, cy };
}

/** Orders a palisade line and finishes every segment it placed. */
function standing(sim: Sim, x0: number, y0: number, x1 = x0, y1 = y0): void {
  const command: OrderCommand = { kind: 'palisade', x0, y0, x1, y1 };
  expect(applyCommand(sim, command)).toMatchObject({ ok: true });
  for (let slot = 0; slot < sim.orders.sites.used; slot++) {
    if (sim.orders.sites.kind[slot] === Building.Palisade && sim.orders.sites.state[slot] === SiteState.Site) finishBuilding(sim, slot);
  }
}

const gate = (sim: Sim, x: number, y: number, which: SiteSwitch = SiteSwitch.Gate) =>
  applyCommand(sim, { kind: 'setSwitch', slot: sim.orders.siteOf[at(sim.map, x, y)]!, switch: which, on: true });

/** The line `layLine` lays from tile (x, y) for `count` men, as [x, y] pairs, and its post. Its room for more tiles than men shows a line laid too long. */
function line(sim: Sim, x: number, y: number, count: number, holder = new Int32Array(SIZE * SIZE).fill(-1)) {
  const out = new Int32Array(count + 6);
  const scratch = createLineScratch();
  const laid = layLine(sim, at(sim.map, x, y), count, holder, out, scratch);
  return { post: scratch.post, tiles: Array.from(out.subarray(0, laid), (tile) => [tile % SIZE, Math.floor(tile / SIZE)]) };
}

describe('the line at the palisade', () => {
  it('takes the inside neighbors of a row from the nearest segment, one to each side in turn', () => {
    const { sim, cx, cy } = openMap();
    standing(sim, cx - 6, cy - 5, cx + 6, cy - 5);
    expect(line(sim, cx, cy - 5, 6)).toEqual({
      post: PostKind.Section,
      tiles: [[cx, cy - 4], [cx - 1, cy - 4], [cx + 1, cy - 4], [cx - 2, cy - 4], [cx + 2, cy - 4], [cx - 3, cy - 4]],
    });
  });

  it('takes the inside neighbors of a column, on its side toward the camp', () => {
    const { sim, cx, cy } = openMap();
    standing(sim, cx - 5, cy - 6, cx - 5, cy + 6);
    expect(line(sim, cx - 6, cy, 4)).toEqual({
      post: PostKind.Section,
      tiles: [[cx - 4, cy], [cx - 4, cy - 1], [cx - 4, cy + 1], [cx - 4, cy - 2]],
    });
  });

  it('takes the neighbor left or right of a diagonal that lies nearer the camp', () => {
    const { sim, cx, cy } = openMap();
    standing(sim, cx - 1, cy - 9, cx + 5, cy - 3);
    expect(line(sim, cx + 2, cy - 6, 4)).toEqual({
      post: PostKind.Section,
      tiles: [[cx + 1, cy - 6], [cx, cy - 7], [cx + 2, cy - 5], [cx - 1, cy - 8]],
    });
  });

  it('takes the opening tiles of a gap first, each with its inside neighbor, then the inside neighbors on', () => {
    const { sim, cx, cy } = openMap();
    standing(sim, cx - 6, cy - 5, cx - 2, cy - 5);
    standing(sim, cx + 1, cy - 5, cx + 6, cy - 5);
    expect(line(sim, cx, cy - 4, 6)).toEqual({
      post: PostKind.Gap,
      tiles: [[cx, cy - 5], [cx, cy - 4], [cx - 1, cy - 5], [cx - 1, cy - 4], [cx + 1, cy - 4], [cx - 2, cy - 4]],
    });
    expect(line(sim, cx, cy - 4, 1).tiles).toEqual([[cx, cy - 5]]);
  });

  it('takes the inside neighbors of both arms at a corner and no tile behind them, and a click inside the corner posts at a section', () => {
    const { sim, cx, cy } = openMap();
    standing(sim, cx - 5, cy - 5, cx + 3, cy - 5);
    standing(sim, cx - 5, cy - 4, cx - 5, cy + 3);
    expect(line(sim, cx - 5, cy - 5, 6)).toEqual({
      post: PostKind.Section,
      tiles: [[cx - 4, cy - 4], [cx - 3, cy - 4], [cx - 4, cy - 3], [cx - 2, cy - 4], [cx - 4, cy - 2], [cx - 1, cy - 4]],
    });
    const inside = line(sim, cx - 4, cy - 4, 6);
    expect(inside.post).toBe(PostKind.Section);
    expect(inside.tiles.every(([x, y]) => x === cx - 4 || y === cy - 4)).toBe(true);
  });

  it('counts a gap between two lone segments as a gap', () => {
    const { sim, cx, cy } = openMap();
    standing(sim, cx - 1, cy - 5);
    standing(sim, cx + 1, cy - 5);
    expect(line(sim, cx, cy - 4, 2)).toEqual({ post: PostKind.Gap, tiles: [[cx, cy - 5], [cx, cy - 4]] });
  });

  it("takes an open gate's own tile first, and passes over a closed gate's", () => {
    const { sim, cx, cy } = openMap();
    standing(sim, cx - 6, cy - 5, cx + 6, cy - 5);
    gate(sim, cx, cy - 5);
    expect(sim.map.kinds[at(sim.map, cx, cy - 5)]).toBe(TileKind.Gate);
    expect(line(sim, cx, cy - 6, 4)).toEqual({ post: PostKind.Gate, tiles: [[cx, cy - 5], [cx, cy - 4], [cx - 1, cy - 4], [cx + 1, cy - 4]] });
    gate(sim, cx, cy - 5, SiteSwitch.Closed);
    expect(closeGates(sim)).toBe(true);
    expect(line(sim, cx, cy - 6, 4)).toEqual({ post: PostKind.Gate, tiles: [[cx, cy - 4], [cx - 1, cy - 4], [cx + 1, cy - 4], [cx - 2, cy - 4]] });
  });

  it('passes over a tile another squad holds and one that is not walkable, and goes on beyond them', () => {
    const rows = grass().map((row, y) => (y === 15 ? `${row.slice(0, 17)}#${row.slice(18)}` : row));
    const { sim, cx, cy } = openMap(rows);
    standing(sim, cx - 6, cy - 5, cx + 6, cy - 5);
    const holder = new Int32Array(SIZE * SIZE).fill(-1);
    holder[at(sim.map, cx + 1, cy - 4)] = 7;
    expect(line(sim, cx, cy - 5, 4, holder).tiles).toEqual([[cx, cy - 4], [cx - 1, cy - 4], [cx + 2, cy - 4], [cx - 3, cy - 4]]);
  });
});

describe('the line on open ground', () => {
  it('runs across the way from the camp, from the chosen tile out to each side in turn', () => {
    const { sim, cx, cy } = openMap();
    expect(line(sim, cx, cy - 8, 5)).toEqual({ post: PostKind.Ground, tiles: [[cx, cy - 8], [cx + 1, cy - 8], [cx - 1, cy - 8], [cx + 2, cy - 8], [cx - 2, cy - 8]] });
    expect(line(sim, cx + 5, cy + 5, 3).tiles).toEqual([[cx + 5, cy + 5], [cx + 4, cy + 6], [cx + 6, cy + 4]]);
  });

  it("runs east to west on the camp's own tile", () => {
    const { sim, cx, cy } = openMap();
    expect(line(sim, cx, cy, 3)).toEqual({ post: PostKind.Ground, tiles: [[cx, cy], [cx + 1, cy], [cx - 1, cy]] });
  });

  it('gives a man left over the walkable tile nearest the chosen tile, equally near ones to the lowest tile', () => {
    const rows = grass().map((row, y) => (y === 11 ? `${'~'.repeat(19)}.${'~'.repeat(20)}` : row));
    const { sim, cx } = openMap(rows);
    expect(line(sim, cx, 11, 4).tiles).toEqual([[cx, 11], [cx, 10], [cx, 12], [cx - 1, 10]]);
  });
});

const man = (age = 30) => ({ sex: Sex.Man, age });
const woman = (age = 28) => ({ sex: Sex.Woman, age });
const couples = (count: number): StartingHousehold[] => Array.from({ length: count }, () => ({ members: [man(), woman()] }));

/** Settlers on an open map, or on `rows`, at 08:00 on day 1. */
function settlement(households: readonly StartingHousehold[], rows: readonly string[] = grass()): Sim {
  const villagers = households.reduce((sum, { members }) => sum + members.length, 0);
  return createSim(mapFrom(rows), { villagers, monsters: 0, animals: false, campFood: 30, settlers: households, strayNight: NO_STRAYS });
}

const bell = (sim: Sim) => applyCommand(sim, { kind: 'ringBell' });
const post = (sim: Sim, squad: number, x: number, y: number) => applyCommand(sim, { kind: 'postSquad', squad, x, y });
const menOf = (sim: Sim, row: number) => Array.from(sim.squads.men.subarray(row * SQUAD_MEN, (row + 1) * SQUAD_MEN));
const tilesOf = (sim: Sim, row: number) =>
  Array.from(sim.squads.tiles.subarray(row * SQUAD_MEN, (row + 1) * SQUAD_MEN), (tile) => (tile < 0 ? null : [tile % SIZE, Math.floor(tile / SIZE)]));
const onCenterOf = (sim: Sim, id: number, x: number, y: number) => sim.villagers.x[id] === x + 0.5 && sim.villagers.y[id] === y + 0.5;
const duskOf = (day: number) => firstTickOf(day) + TICKS_PER_DAY - dawnTick(seasonAt(firstTickOf(day)));

function runUntil(sim: Sim, done: () => boolean, limit: number, each: () => void = () => {}): void {
  const end = sim.tick + limit;
  while (!done()) {
    if (sim.tick >= end) throw new Error(`not done by tick ${end}`);
    step(sim);
    each();
  }
}

/** Ages a boy to 16 in the next tick, so the standing levy calls him then. */
function comesOfAge(sim: Sim, id: number): void {
  sim.villagers.born[id] = sim.tick + 1 - 16 * TICKS_PER_YEAR_OF_AGE;
  runUntil(sim, () => sim.villagers.leave[id] === Leave.Levy, 3);
}

/** Puts a shambler out in `row` at the center of tile (x, y), walking in toward the camp. */
function strayOn(sim: Sim, x: number, y: number, row = 0): void {
  const { monsters } = sim;
  const tile = at(sim.map, x, y);
  monsters.state[row] = MonsterState.Walking;
  monsters.x[row] = x + 0.5;
  monsters.y[row] = y + 0.5;
  monsters.health[row] = SHAMBLER_HEALTH;
  monsters.home[row] = tile;
  monsters.target[row] = -1;
  monsters.trail[row] = tile;
  monsters.trailLength[row] = 1;
  monsters.used = Math.max(monsters.used, row + 1);
}

/** The foe a posted man picks with every hunting shambler listed where it stands, as the monsters' move lists them. */
function foeOf(sim: Sim, id: number): number {
  clearGrid(sim.shamblerGrid);
  for (let row = 0; row < sim.monsters.used; row++) listShambler(sim, row);
  sim.villagers.foe[id] = -1;
  return squadFoe(sim, id);
}

/** A square ring of segments 5 tiles round the camp with a gate in the middle of its north side, on (cx, cy - 5). */
function gatedRing(sim: Sim, cx: number, cy: number): void {
  standing(sim, cx - 5, cy - 5, cx + 5, cy - 5);
  standing(sim, cx + 5, cy - 4, cx + 5, cy + 5);
  standing(sim, cx + 4, cy + 5, cx - 5, cy + 5);
  standing(sim, cx - 5, cy + 4, cx - 5, cy - 3);
  gate(sim, cx, cy - 5);
  standing(sim, cx - 5, cy - 4);
}

describe('the squads of the levy', () => {
  it('form at the bell, up to 6 men each, in the order the bell calls them', () => {
    const sim = settlement(couples(8));
    bell(sim);
    expect([menOf(sim, 0), menOf(sim, 1), menOf(sim, 2)]).toEqual([[0, 2, 4, 6, 8, 10], [12, 14, -1, -1, -1, -1], [-1, -1, -1, -1, -1, -1]]);
    expect([Array.from(sim.squads.kind.subarray(0, 3)), Array.from(sim.squads.number.subarray(0, 2))]).toEqual([[SquadKind.Levy, SquadKind.Levy, SquadKind.Free], [1, 2]]);
    expect([sim.villagers.squad[14], sim.villagers.place[14], sim.villagers.squad[1]]).toEqual([1, 1, -1]);
  });

  it('take a man called later into the last squad with room, past an earlier one with a dead man’s place', () => {
    const sim = settlement([...couples(6), { members: [man(), woman(), man(15)] }]);
    bell(sim);
    die(sim, 2, Cause.OldAge);
    expect([menOf(sim, 0), menOf(sim, 1)]).toEqual([[0, -1, 4, 6, 8, 10], [12, -1, -1, -1, -1, -1]]);
    comesOfAge(sim, 14);
    expect([menOf(sim, 0), menOf(sim, 1)]).toEqual([[0, -1, 4, 6, 8, 10], [12, 14, -1, -1, -1, -1]]);
  });

  it('form a new squad for a man called later when every squad is full', () => {
    const sim = settlement([...couples(5), { members: [man(), woman(), man(15)] }]);
    bell(sim);
    comesOfAge(sim, 12);
    expect([menOf(sim, 0), menOf(sim, 1), sim.squads.number[1]]).toEqual([[0, 2, 4, 6, 8, 10], [12, -1, -1, -1, -1, -1], 2]);
  });

  it('leave a dead man’s place empty with his tile held, and give a man who joins that tile first', () => {
    const sim = settlement([...couples(5), { members: [man(), woman(), man(15)] }]);
    const cx = sim.camp % SIZE;
    const cy = Math.floor(sim.camp / SIZE);
    bell(sim);
    post(sim, 0, cx, cy - 8);
    const line = [[cx, cy - 8], [cx + 1, cy - 8], [cx - 1, cy - 8], [cx + 2, cy - 8], [cx - 2, cy - 8], [cx + 3, cy - 8]];
    expect(tilesOf(sim, 0)).toEqual(line);
    die(sim, 4, Cause.Shambler);
    expect([menOf(sim, 0), tilesOf(sim, 0), sim.squads.holder[at(sim.map, cx - 1, cy - 8)]]).toEqual([[0, 2, -1, 6, 8, 10], line, 0]);
    comesOfAge(sim, 12);
    expect([menOf(sim, 0), tilesOf(sim, 0)]).toEqual([[0, 2, 12, 6, 8, 10], line]);
    runUntil(sim, () => sim.villagers.state[12] === VillagerState.Standing, TICKS_PER_DAY / 4);
    expect(onCenterOf(sim, 12, cx - 1, cy - 8)).toBe(true);
  });

  it('give a man who joins a posted squad with no free tile the next tile its line’s rule gives', () => {
    const sim = settlement([...couples(4), { members: [man(), woman(), man(15)] }]);
    const cx = sim.camp % SIZE;
    const cy = Math.floor(sim.camp / SIZE);
    bell(sim);
    expect(post(sim, 0, cx, cy - 8)).toEqual({ ok: true, order: 'post', post: PostKind.Ground, tiles: 5 });
    comesOfAge(sim, 10);
    expect(tilesOf(sim, 0)).toEqual([[cx, cy - 8], [cx + 1, cy - 8], [cx - 1, cy - 8], [cx + 2, cy - 8], [cx - 2, cy - 8], [cx + 3, cy - 8]]);
  });

  it('end when the bell dismisses the levy, with every tile let go, and the next bell numbers them from 1 again', () => {
    const sim = settlement(couples(8));
    const cx = sim.camp % SIZE;
    const cy = Math.floor(sim.camp / SIZE);
    bell(sim);
    post(sim, 1, cx, cy - 8);
    bell(sim);
    expect(Array.from(sim.squads.kind).every((kind) => kind === SquadKind.Free)).toBe(true);
    expect(Array.from(sim.squads.holder).every((row) => row === -1)).toBe(true);
    expect(Array.from(sim.villagers.squad.subarray(0, 16)).every((row) => row === -1)).toBe(true);
    bell(sim);
    expect([menOf(sim, 0), Array.from(sim.squads.number.subarray(0, 2))]).toEqual([[0, 2, 4, 6, 8, 10], [1, 2]]);
  });

  it('ignore a post or an unpost of a free row', () => {
    const sim = settlement(couples(1));
    expect(post(sim, 0, 5, 5)).toBeUndefined();
    bell(sim);
    expect(post(sim, MAX_SQUADS, 5, 5)).toBeUndefined();
    expect(applyCommand(sim, { kind: 'unpostSquad', squad: 1 })).toBeUndefined();
  });
});

describe('a posted squad', () => {
  it('is posted at the gate, the gap, the section or the open ground the chosen tile gives', () => {
    const sim = settlement(couples(6));
    const cx = sim.camp % SIZE;
    const cy = Math.floor(sim.camp / SIZE);
    standing(sim, cx - 6, cy - 5, cx + 2, cy - 5);
    standing(sim, cx + 5, cy - 5, cx + 8, cy - 5);
    gate(sim, cx - 3, cy - 5);
    bell(sim);
    expect(post(sim, 0, cx - 3, cy - 6)).toEqual({ ok: true, order: 'post', post: PostKind.Gate, tiles: 6 });
    expect(tilesOf(sim, 0)).toEqual([[cx - 3, cy - 5], [cx - 3, cy - 4], [cx - 4, cy - 4], [cx - 2, cy - 4], [cx - 5, cy - 4], [cx - 1, cy - 4]]);
    expect(post(sim, 0, cx + 3, cy - 4)).toMatchObject({ post: PostKind.Gap, tiles: 6 });
    expect(tilesOf(sim, 0).slice(0, 2)).toEqual([[cx + 3, cy - 5], [cx + 3, cy - 4]]);
    expect(post(sim, 0, cx, cy - 5)).toMatchObject({ post: PostKind.Section, tiles: 6 });
    expect(tilesOf(sim, 0).slice(0, 3)).toEqual([[cx, cy - 4], [cx - 1, cy - 4], [cx + 1, cy - 4]]);
    expect(post(sim, 0, cx, cy + 8)).toMatchObject({ post: PostKind.Ground, tiles: 6 });
    expect(Array.from(sim.squads.holder).filter((row) => row === 0)).toHaveLength(6);
  });

  it('walks to its line by the settlers’ ways and stands on it, one man to a tile', () => {
    const sim = settlement(couples(3));
    const cx = sim.camp % SIZE;
    const cy = Math.floor(sim.camp / SIZE);
    bell(sim);
    post(sim, 0, cx, cy - 8);
    let walked = false;
    const standing = () => [0, 2, 4].every((id) => sim.villagers.state[id] === VillagerState.Standing);
    runUntil(sim, standing, TICKS_PER_DAY / 4, () => (walked ||= sim.villagers.state[0] === VillagerState.Posting));
    expect(walked).toBe(true);
    expect([onCenterOf(sim, 0, cx, cy - 8), onCenterOf(sim, 2, cx + 1, cy - 8), onCenterOf(sim, 4, cx - 1, cy - 8)]).toEqual([true, true, true]);
  });

  it('is ok with no tile where another squad holds every walkable tile, and its men serve at the camp', () => {
    const sim = settlement(couples(1));
    bell(sim);
    sim.squads.holder.fill(7);
    expect(post(sim, 0, 5, 5)).toEqual({ ok: true, order: 'post', post: PostKind.Ground, tiles: 0 });
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing, TICKS_PER_DAY / 4);
    expect(Math.hypot(sim.villagers.x[0]! - (sim.camp % SIZE) - 0.5, sim.villagers.y[0]! - Math.floor(sim.camp / SIZE) - 0.5)).toBeLessThanOrEqual(CAMP_RADIUS);
  });

  it('gives a man left over the free tile nearest the chosen tile however far it lies, and he fights on the ground round it', () => {
    const rows = grass().map((row, y) => (y < 26 ? `${'~'.repeat(26)}${row.slice(26)}` : row));
    const sim = settlement(couples(1), rows);
    bell(sim);
    expect(post(sim, 0, 13, 13)).toEqual({ ok: true, order: 'post', post: PostKind.Ground, tiles: 1 });
    expect(tilesOf(sim, 0)[0]).toEqual([26, 13]);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing && onCenterOf(sim, 0, 26, 13), TICKS_PER_DAY / 4);
    strayOn(sim, 27, 13);
    expect(foeOf(sim, 0)).toBe(0);
    runUntil(sim, () => sim.monsters.health[0]! < SHAMBLER_HEALTH, 100, () => {
      sim.monsters.state[0] = MonsterState.Walking;
      sim.monsters.x[0] = 27.5;
      sim.monsters.y[0] = 13.5;
    });
  });

  it('taken off its post lets go of its tiles and stands at the camp as the levy does', () => {
    const sim = settlement(couples(2));
    const cx = sim.camp % SIZE;
    const cy = Math.floor(sim.camp / SIZE);
    bell(sim);
    post(sim, 0, cx, cy - 8);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing && sim.villagers.state[2] === VillagerState.Standing, TICKS_PER_DAY / 4);
    expect(applyCommand(sim, { kind: 'unpostSquad', squad: 0 })).toEqual({ ok: true, order: 'post', post: PostKind.None, tiles: 0 });
    expect([tilesOf(sim, 0).slice(0, 2), Array.from(sim.squads.holder).some((row) => row >= 0)]).toEqual([[null, null], false]);
    const atCamp = (id: number) => Math.hypot(sim.villagers.x[id]! - cx - 0.5, sim.villagers.y[id]! - cy - 0.5) <= CAMP_RADIUS;
    runUntil(sim, () => atCamp(0) && atCamp(2) && sim.villagers.state[0] === VillagerState.Standing, TICKS_PER_DAY / 4);
  });

  it('keeps its line when a segment of its section falls, and the breach is in its ground', () => {
    const sim = settlement(couples(6));
    const cx = sim.camp % SIZE;
    const cy = Math.floor(sim.camp / SIZE);
    standing(sim, cx - 6, cy - 5, cx + 6, cy - 5);
    bell(sim);
    post(sim, 0, cx, cy - 5);
    const line = tilesOf(sim, 0);
    strayOn(sim, cx, cy - 7);
    expect(foeOf(sim, 0)).toBe(-1);
    fellSegment(sim, sim.orders.siteOf[at(sim.map, cx, cy - 5)]!);
    expect([tilesOf(sim, 0), sim.squads.post[0]]).toEqual([line, PostKind.Section]);
    expect(foeOf(sim, 0)).toBe(0);
  });

  it('walks by the camp at dusk to be judged there, then goes back to its post for the night', () => {
    const sim = settlement(couples(1));
    const cx = sim.camp % SIZE;
    const cy = Math.floor(sim.camp / SIZE);
    bell(sim);
    post(sim, 0, cx, cy - 8);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing, TICKS_PER_DAY / 4);
    runUntil(sim, () => isNight(sim.tick), TICKS_PER_DAY);
    let judgedAway = false;
    runUntil(sim, () => sim.villagers.judged[0] === 1, 200, () => (judgedAway ||= sim.villagers.state[0] === VillagerState.Standing));
    expect([judgedAway, onCenterOf(sim, 0, cx, cy)]).toEqual([false, true]);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing, 200);
    expect([onCenterOf(sim, 0, cx, cy - 8), sim.villagers.judged[0], isNight(sim.tick)]).toEqual([true, 1, true]);
  });

  it('walks by the camp first when posted by night before it is judged', () => {
    const sim = settlement(couples(1));
    const cx = sim.camp % SIZE;
    const cy = Math.floor(sim.camp / SIZE);
    sim.tick = duskOf(0) + 10;
    bell(sim);
    post(sim, 0, cx, cy - 8);
    runUntil(sim, () => sim.villagers.judged[0] === 1, 200, () => expect(sim.villagers.judged[0] === 1 || sim.villagers.state[0] !== VillagerState.Posting).toBe(true));
    expect(onCenterOf(sim, 0, cx, cy)).toBe(true);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing, 200);
    expect(onCenterOf(sim, 0, cx, cy - 8)).toBe(true);
  });
});

describe('a squad posted at a gate', () => {
  it('leaves the gate’s tile when the player closes it, so it shuts, and goes back to it when it opens', () => {
    const sim = settlement(couples(2));
    const cx = sim.camp % SIZE;
    const cy = Math.floor(sim.camp / SIZE);
    gatedRing(sim, cx, cy);
    const gateTile = at(sim.map, cx, cy - 5);
    const closed = (on: boolean) => applyCommand(sim, { kind: 'setSwitch', slot: sim.orders.siteOf[gateTile]!, switch: SiteSwitch.Closed, on });
    bell(sim);
    post(sim, 0, cx, cy - 5);
    expect(tilesOf(sim, 0)[0]).toEqual([cx, cy - 5]);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing && onCenterOf(sim, 0, cx, cy - 5), TICKS_PER_DAY / 4);
    closed(true);
    runUntil(sim, () => sim.map.kinds[gateTile] !== TileKind.Gate, 50);
    expect([tilesOf(sim, 0)[0], sim.squads.holder[gateTile]]).toEqual([[cx, cy - 5], 0]);
    closed(false);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing && onCenterOf(sim, 0, cx, cy - 5), TICKS_PER_DAY / 4);
  });

  /** Two men posted at the gate of a gated ring, the first standing on the gate's tile, and a switch that closes the gate or opens it. */
  function atTheGate() {
    const sim = settlement(couples(2));
    const cx = sim.camp % SIZE;
    const cy = Math.floor(sim.camp / SIZE);
    gatedRing(sim, cx, cy);
    const gateTile = at(sim.map, cx, cy - 5);
    const closed = (on: boolean) => applyCommand(sim, { kind: 'setSwitch', slot: sim.orders.siteOf[gateTile]!, switch: SiteSwitch.Closed, on });
    bell(sim);
    post(sim, 0, cx, cy - 5);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing && onCenterOf(sim, 0, cx, cy - 5), TICKS_PER_DAY / 4);
    return { sim, cx, cy, gateTile, closed };
  }

  it('leaves the gate’s tile when the player closes it while he fights a shambler outside, so it shuts', () => {
    const { sim, cx, cy, gateTile, closed } = atTheGate();
    strayOn(sim, cx, cy - 6);
    const pin = () => {
      if (sim.tally.shamblersKilled > 0) return;
      sim.monsters.state[0] = MonsterState.Walking;
      sim.monsters.x[0] = cx + 0.5;
      sim.monsters.y[0] = cy - 5.5;
    };
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Fighting, 20, pin);
    closed(true);
    runUntil(sim, () => sim.map.kinds[gateTile] !== TileKind.Gate, 50, pin);
    expect(Math.floor(sim.villagers.y[0]!)).toBeGreaterThan(cy - 5);
  });

  it('is judged at the camp, not at the gate, when the player closes it at dusk before his judgement', () => {
    const { sim, cx, cy, closed } = atTheGate();
    runUntil(sim, () => isNight(sim.tick + 1), TICKS_PER_DAY);
    closed(true);
    runUntil(sim, () => sim.villagers.judged[0] === 1, 200);
    expect(Math.hypot(sim.villagers.x[0]! - cx - 0.5, sim.villagers.y[0]! - cy - 0.5)).toBeLessThanOrEqual(CAMP_RADIUS);
  });
});

describe('a posted squad’s ground', () => {
  /** One man posted on open ground at (cx, cy - 8) and standing on his tile there. */
  function posted() {
    const sim = settlement(couples(1));
    const cx = sim.camp % SIZE;
    const cy = Math.floor(sim.camp / SIZE);
    bell(sim);
    post(sim, 0, cx, cy - 8);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing, TICKS_PER_DAY / 4);
    return { sim, cx, cy };
  }

  it('reaches 4 tiles of walk from its line, by the settlers’ ways', () => {
    const { sim, cx, cy } = posted();
    strayOn(sim, cx, cy - 12);
    expect(foeOf(sim, 0)).toBe(0);
    strayOn(sim, cx, cy - 13);
    expect(foeOf(sim, 0)).toBe(-1);
    strayOn(sim, cx + 3, cy - 11);
    expect(foeOf(sim, 0)).toBe(-1);
    strayOn(sim, cx, cy - 11);
    expect(foeOf(sim, 0)).toBe(0);
    standing(sim, cx - 1, cy - 10, cx + 1, cy - 10);
    expect(foeOf(sim, 0)).toBe(-1);
  });

  it('gives each man of a squad the shambler on it nearest him', () => {
    const sim = settlement(couples(2));
    const cx = sim.camp % SIZE;
    const cy = Math.floor(sim.camp / SIZE);
    bell(sim);
    post(sim, 0, cx, cy - 8);
    expect(tilesOf(sim, 0).slice(0, 2)).toEqual([[cx, cy - 8], [cx + 1, cy - 8]]);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing && sim.villagers.state[2] === VillagerState.Standing, TICKS_PER_DAY / 4);
    strayOn(sim, cx + 3, cy - 8, 0);
    strayOn(sim, cx - 2, cy - 8, 1);
    sim.villagers.foe[2] = -1;
    expect([foeOf(sim, 0), squadFoe(sim, 2)]).toEqual([1, 0]);
  });

  it('follows its ground laid anew while the shamblers stand where they were listed', () => {
    const { sim, cx, cy } = posted();
    strayOn(sim, cx, cy - 11);
    expect(foeOf(sim, 0)).toBe(0);
    standing(sim, cx - 1, cy - 10, cx + 1, cy - 10);
    sim.villagers.foe[0] = -1;
    expect(squadFoe(sim, 0)).toBe(-1);
  });

  it('is where a man fights, and he goes back to his tile without chasing a shambler beyond it', () => {
    const { sim, cx, cy } = posted();
    const pin = (x: number, y: number) => () => {
      sim.monsters.state[0] = MonsterState.Walking;
      sim.monsters.x[0] = x;
      sim.monsters.y[0] = y;
    };
    strayOn(sim, cx, cy - 11);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Fighting, 20, pin(cx + 0.5, cy - 10.5));
    let farthest = Infinity;
    runUntil(sim, () => onCenterOf(sim, 0, cx, cy - 8) && sim.villagers.state[0] === VillagerState.Standing, 400, () => {
      pin(cx + 0.5, cy - 13.5)();
      farthest = Math.min(farthest, sim.villagers.y[0]!);
    });
    expect(farthest).toBeGreaterThan(cy - 12);
  });

  it('does not cross a gate: a man behind an open gate stays on his tile while the man in it fights', () => {
    const sim = settlement(couples(2));
    const cx = sim.camp % SIZE;
    const cy = Math.floor(sim.camp / SIZE);
    gatedRing(sim, cx, cy);
    bell(sim);
    post(sim, 0, cx, cy - 5);
    expect(tilesOf(sim, 0).slice(0, 2)).toEqual([[cx, cy - 5], [cx, cy - 4]]);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing && sim.villagers.state[2] === VillagerState.Standing, TICKS_PER_DAY / 4);
    strayOn(sim, cx, cy - 6);
    let fought = false;
    runUntil(sim, () => sim.tally.shamblersKilled === 1, 1000, () => {
      fought ||= sim.villagers.state[0] === VillagerState.Fighting;
      expect([sim.villagers.state[2], onCenterOf(sim, 2, cx, cy - 4), onCenterOf(sim, 0, cx, cy - 5)]).toEqual([VillagerState.Standing, true, true]);
    });
    expect(fought).toBe(true);
  });
});

describe('a posted man closing in', () => {
  it('never steps onto a gate other than his own tile, though the shambler stands on the ground by the walk round the wall’s end', () => {
    const sim = settlement(couples(6));
    standing(sim, 15, 14, 21, 14);
    gate(sim, 19, 14);
    bell(sim);
    expect(post(sim, 0, 19, 13)).toMatchObject({ post: PostKind.Gate, tiles: 6 });
    expect(tilesOf(sim, 0)).toEqual([[19, 14], [19, 15], [18, 15], [20, 15], [17, 15], [21, 15]]);
    const men = menOf(sim, 0);
    runUntil(sim, () => men.every((id) => sim.villagers.state[id] === VillagerState.Standing), TICKS_PER_DAY / 4);
    strayOn(sim, 21, 13);
    const gateTile = at(sim.map, 19, 14);
    let fought = false;
    runUntil(sim, () => sim.tick % 400 === 399, 400, () => {
      if (sim.tally.shamblersKilled === 0) {
        sim.monsters.state[0] = MonsterState.Walking;
        sim.monsters.x[0] = 21.5;
        sim.monsters.y[0] = 13.5;
      }
      fought ||= sim.villagers.state[men[5]!] === VillagerState.Fighting && Math.floor(sim.villagers.y[men[5]!]!) === 13;
      for (const id of men.slice(1)) expect(at(sim.map, Math.floor(sim.villagers.x[id]!), Math.floor(sim.villagers.y[id]!))).not.toBe(gateTile);
    });
    expect(fought).toBe(true);
  });
  it('walks round the wall’s end, off the gate, to strike a shambler on his ground that a walk over the gate reaches sooner', () => {
    const sim = settlement(couples(1));
    standing(sim, 15, 14, 19, 14);
    gate(sim, 19, 14);
    const gateTile = at(sim.map, 19, 14);
    const closed = (on: boolean) => applyCommand(sim, { kind: 'setSwitch', slot: sim.orders.siteOf[gateTile]!, switch: SiteSwitch.Closed, on });
    closed(true);
    expect(closeGates(sim)).toBe(true);
    bell(sim);
    expect(post(sim, 0, 19, 15)).toMatchObject({ post: PostKind.Gate, tiles: 1 });
    expect(tilesOf(sim, 0)[0]).toEqual([19, 15]);
    closed(false);
    expect(sim.map.kinds[gateTile]).toBe(TileKind.Gate);
    runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing && onCenterOf(sim, 0, 19, 15), TICKS_PER_DAY / 4);
    strayOn(sim, 20, 13);
    const pin = () => {
      sim.monsters.state[0] = MonsterState.Walking;
      sim.monsters.x[0] = 20.5;
      sim.monsters.y[0] = 13.5;
      sim.monsters.health[0] = SHAMBLER_HEALTH;
    };
    pin();
    expect(foeOf(sim, 0)).toBe(0);
    let struck = false;
    runUntil(sim, () => struck, 400, () => {
      struck = sim.monsters.health[0]! < SHAMBLER_HEALTH;
      expect(at(sim.map, Math.floor(sim.villagers.x[0]!), Math.floor(sim.villagers.y[0]!))).not.toBe(gateTile);
      expect(blowReaches(sim, sim.villagers.x[0]!, sim.villagers.y[0]!, 20.5, 13.5, BLOWS.fists) || !struck).toBe(true);
      pin();
    });
  });
});

describe('the reach across the palisade', () => {
  it('lets a spear behind a closed gate kill a shambler breaking it, 2 tiles away, and fists strike nothing there', () => {
    for (const spear of [true, false]) {
      const sim = settlement(couples(1));
      const cx = sim.camp % SIZE;
      const cy = Math.floor(sim.camp / SIZE);
      gatedRing(sim, cx, cy);
      gate(sim, cx, cy - 5, SiteSwitch.Closed);
      expect(closeGates(sim)).toBe(true);
      if (spear) sim.villagers.weapon[0] = Good.Spear;
      bell(sim);
      post(sim, 0, cx, cy - 5);
      runUntil(sim, () => sim.villagers.state[0] === VillagerState.Standing, TICKS_PER_DAY / 4);
      expect(onCenterOf(sim, 0, cx, cy - 4)).toBe(true);
      strayOn(sim, cx, cy - 6);
      const killed = () => sim.tally.shamblersKilled === 1;
      if (spear) runUntil(sim, killed, 100, () => expect(onCenterOf(sim, 0, cx, cy - 4) || killed()).toBe(true));
      else {
        runUntil(sim, () => sim.tick % 200 === 199, 200);
        expect([sim.monsters.health[0], sim.monsters.state[0], sim.villagers.state[0]]).toEqual([SHAMBLER_HEALTH, MonsterState.Breaking, VillagerState.Standing]);
      }
    }
  });

  it('carries a spear 2 tiles across one gate and no farther, and over no plain segment', () => {
    const { sim, cx, cy } = openMap();
    standing(sim, cx - 6, cy - 5, cx + 6, cy - 5);
    gate(sim, cx, cy - 5);
    const spear = (dx: number, x: number) => blowReaches(sim, x + 0.5, cy - 3.5, x + dx + 0.5, cy - 5.5, BLOWS.spear);
    expect([spear(0, cx), spear(1, cx), spear(0, cx + 2)]).toEqual([true, false, false]);
    expect(blowReaches(sim, cx + 0.5, cy - 3.5, cx + 0.5, cy - 5.5, BLOWS.fists)).toBe(false);
  });

  it('lets no blow, spear, fists or a shambler’s, across a diagonal wall, as it reaches across open ground', () => {
    const { sim, cx, cy } = openMap();
    const blows: readonly Blow[] = [BLOWS.spear, BLOWS.fists, BLOWS.shambler];
    const across = (x: number, y: number) => blows.map((blow) => blowReaches(sim, x + 0.9, y + 0.9, x + 1.1, y + 1.1, blow));
    expect(across(cx + 2, cy - 7)).toEqual([true, true, true]);
    standing(sim, cx + 2, cy - 6);
    standing(sim, cx + 3, cy - 7);
    expect(across(cx + 2, cy - 7)).toEqual([false, false, false]);
  });

  it('lets no blow across the corner of a plain segment that the straight way clips or passes through', () => {
    const { sim } = openMap();
    const clip = () => blowReaches(sim, 19.99, 14.1, 20.1, 13.99, BLOWS.fists);
    const throughCorner = () => blowReaches(sim, 19.5, 14.5, 20.5, 13.5, BLOWS.spear);
    expect([clip(), throughCorner()]).toEqual([true, true]);
    standing(sim, 20, 14);
    expect([clip(), throughCorner()]).toEqual([false, false]);
  });

  it('answers as the plain reach does where no palisade tile stands between', () => {
    const { sim, cx, cy } = openMap();
    standing(sim, cx - 6, cy - 9, cx + 6, cy - 9);
    for (const blow of [BLOWS.spear, BLOWS.fists, BLOWS.shambler]) {
      for (let dx = -2; dx <= 2; dx += 0.25) {
        for (let dy = -2; dy <= 2; dy += 0.25) {
          const plain = dx * dx + dy * dy <= blow.reach * blow.reach;
          expect(blowReaches(sim, cx + 0.3, cy + 0.6, cx + 0.3 + dx, cy + 0.6 + dy, blow)).toBe(plain);
        }
      }
    }
  });
});
