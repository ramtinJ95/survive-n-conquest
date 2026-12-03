import { describe, expect, it } from 'vitest';
import { BUILDING, deliver, fellSegment, finishBuilding } from './building';
import { BUILDINGS, Building } from './buildings';
import { TICKS_PER_DAY, firstTickOf, seasonAt } from './calendar';
import { aim } from './combat';
import { dawnTick, isDawn } from './daylight';
import { type FlowField, createFlowField } from './flowField';
import { gridVillagers } from './grid';
import { DIRECTIONS, TileKind, type TileMap, copyMap, stepLength, stepTo, tileAt } from './map';
import { MonsterState, SHAMBLER_HEALTH, nextTileIn } from './monsters';
import { Claim, type OrderCommand, SiteState, SiteSwitch, setSiteWork, siteRefusal } from './orders';
import { createPathSearch, findPath } from './paths';
import { Good, refreshStack } from './goods';
import { GATHERING } from './gathering';
import { Sex } from './names';
import { NO_STRAYS, type Population, type Sim, applyCommand, createSim, step } from './sim';
import { TASK_KINDS } from './tasks';
import { SUPPLYING } from './supplying';
import { MAX_PATH } from './paths';
import { Leave, NO_TASK, VillagerState } from './villagerState';
import { at, mapFrom } from './testMaps';

const ALONE: Population = { villagers: 0, monsters: 0, animals: false, strayNight: NO_STRAYS };
const grass = (size: number) => Array.from({ length: size }, () => '.'.repeat(size));
const palisade = (x0: number, y0: number, x1 = x0, y1 = y0): OrderCommand => ({ kind: 'palisade', x0, y0, x1, y1 });
const slotAt = (sim: Sim, x: number, y: number) => sim.orders.siteOf[at(sim.map, x, y)]!;
const duskOf = (day: number) => firstTickOf(day) + TICKS_PER_DAY - dawnTick(seasonAt(firstTickOf(day)));
const turn = (sim: Sim, x: number, y: number, which: SiteSwitch, on: boolean) => applyCommand(sim, { kind: 'setSwitch', slot: slotAt(sim, x, y), switch: which, on });

/** Orders a palisade line and finishes every segment it placed by the same path a builder's last tick takes. */
function standing(sim: Sim, command: OrderCommand) {
  const outcome = applyCommand(sim, command)!;
  for (let slot = 0; slot < sim.orders.sites.used; slot++) {
    if (sim.orders.sites.kind[slot] === Building.Palisade && sim.orders.sites.state[slot] === SiteState.Site) finishBuilding(sim, slot);
  }
  return outcome;
}

/**
 * A square ring of segments 5 tiles round the camp of an open map, closed by
 * the player as a player can: three sides and most of the fourth, then a gate
 * in the north side, then the last segment, on (x0, y0 + 1), which the divide
 * test takes because the gate is open.
 */
function gatedRing(sim: Sim) {
  const { size } = sim.map;
  const cx = sim.camp % size;
  const cy = Math.floor(sim.camp / size);
  const [x0, y0, x1, y1] = [cx - 5, cy - 5, cx + 5, cy + 5];
  standing(sim, palisade(x0, y0, x1, y0));
  standing(sim, palisade(x1, y0 + 1, x1, y1));
  standing(sim, palisade(x1 - 1, y1, x0, y1));
  standing(sim, palisade(x0, y1 - 1, x0, y0 + 2));
  turn(sim, cx, y0, SiteSwitch.Gate, true);
  expect(standing(sim, palisade(x0, y0 + 1))).toMatchObject({ ok: true, tiles: 1 });
  return { cx, cy, x0, y0, x1, y1, gate: at(sim.map, cx, y0) };
}

/** Puts a stray out on a tile, as `comeOut` puts one out at dusk. */
function strayOn(sim: Sim, x: number, y: number): number {
  const { monsters } = sim;
  const tile = at(sim.map, x, y);
  monsters.state[0] = MonsterState.Walking;
  monsters.x[0] = x + 0.5;
  monsters.y[0] = y + 0.5;
  monsters.health[0] = SHAMBLER_HEALTH;
  monsters.home[0] = tile;
  monsters.target[0] = -1;
  monsters.trail[0] = tile;
  monsters.trailLength[0] = 1;
  monsters.used = Math.max(monsters.used, 1);
  return 0;
}

/** The tiles of a flow field whose next tile is not one step on, at the step's length less in walk. */
function offSteps(map: TileMap, flow: FlowField): number[] {
  const { size } = map;
  return Array.from(flow.next.keys()).filter((tile) => {
    const to = flow.next[tile]!;
    if (to === -1 || tile === flow.goal) return false;
    for (let d = 0; d < DIRECTIONS; d++) {
      if (stepTo(map, tile % size, Math.floor(tile / size), d) === to) return Math.abs(flow.walk[tile]! - flow.walk[to]! - stepLength(d)) > 1e-9;
    }
    return true;
  });
}

/** The settlers' field matches one built fresh on a copy of the map, and the route planner finds what that field finds. */
function settlersMatchFresh(sim: Sim, pairs: readonly (readonly [number, number])[]) {
  const map = copyMap(sim.map);
  const fresh = createFlowField(map, sim.camp);
  expect(Array.from(sim.flow.walk)).toEqual(Array.from(fresh.walk));
  expect(offSteps(sim.map, sim.flow)).toEqual([]);
  const search = createPathSearch(map.size * map.size);
  for (const [from, to] of pairs) {
    const exact = createFlowField(map, to);
    const found = findPath(sim.map, sim.flow, search, from, to);
    let length = 0;
    for (let tile = to; found && search.parent[tile] !== -1; tile = search.parent[tile]!) length += Math.hypot((tile % map.size) - (search.parent[tile]! % map.size), Math.floor(tile / map.size) - Math.floor(search.parent[tile]! / map.size));
    expect([from, to, found, found ? Math.abs(length - exact.walk[from]!) < 1e-9 : exact.walk[from]]).toEqual([from, to, exact.walk[from] !== Infinity, found ? true : Infinity]);
  }
}

const monsterField = (sim: Sim) => [Array.from(sim.monsterFlow.walk), Array.from(sim.monsterFlow.next)];

describe('a gate', () => {
  it('is a segment the player switches to a gate, open when it is made, and its tile opens to settlers alone', () => {
    const sim = createSim(mapFrom(grass(32)), ALONE);
    standing(sim, palisade(4, 10, 27, 10));
    const tile = at(sim.map, 12, 10);
    const monsters = monsterField(sim);
    expect(sim.flow.next[tile]).toBe(-1);
    turn(sim, 12, 10, SiteSwitch.Gate, true);
    expect(sim.orders.sites.switches[slotAt(sim, 12, 10)]).toBe(SiteSwitch.Gate);
    expect([sim.map.kinds[tile], sim.segments[tile], sim.gates.open]).toEqual([TileKind.Gate, 1, 1]);
    expect(sim.flow.next[tile]).not.toBe(-1);
    expect(monsterField(sim)).toEqual(monsters);
  });

  it('at the end of a wall or in a diagonal line opens no corner past it to the monsters, and its own tile only to settlers', () => {
    for (const [line, gate] of [[palisade(4, 10, 20, 10), [20, 10]], [palisade(4, 2, 12, 10), [8, 6]]] as const) {
      const sim = createSim(mapFrom(grass(32)), ALONE);
      standing(sim, line);
      const monsters = monsterField(sim);
      turn(sim, gate[0], gate[1], SiteSwitch.Gate, true);
      expect(sim.map.kinds[at(sim.map, gate[0], gate[1])]).toBe(TileKind.Gate);
      expect(monsterField(sim)).toEqual(monsters);
      const map = copyMap(sim.map);
      expect(Array.from(sim.monsterFlow.walk)).toEqual(Array.from(createFlowField(map, sim.camp, sim.segments.slice()).walk));
      expect(Array.from(sim.flow.walk)).toEqual(Array.from(createFlowField(map, sim.camp).walk));
    }
  });

  it('takes the Closed switch only while it is a gate, and turned off clears it, so the next gate made there is open', () => {
    const sim = createSim(mapFrom(grass(32)), ALONE);
    standing(sim, palisade(4, 10, 27, 10));
    const slot = slotAt(sim, 12, 10);
    turn(sim, 12, 10, SiteSwitch.Closed, true);
    expect(sim.orders.sites.switches[slot]).toBe(0);
    turn(sim, 12, 10, SiteSwitch.Exempt, true);
    expect(sim.orders.sites.switches[slot]).toBe(0);
    turn(sim, 12, 10, SiteSwitch.Gate, true);
    turn(sim, 12, 10, SiteSwitch.Closed, true);
    expect(sim.orders.sites.switches[slot]).toBe(SiteSwitch.Gate | SiteSwitch.Closed);
    turn(sim, 12, 10, SiteSwitch.Gate, false);
    expect(sim.orders.sites.switches[slot]).toBe(0);
    turn(sim, 12, 10, SiteSwitch.Gate, true);
    expect(sim.map.kinds[at(sim.map, 12, 10)]).toBe(TileKind.Gate);
  });

  it('lets a settler through on his walk to the camp, onto no segment', () => {
    const sim = createSim(mapFrom(grass(40)), { ...ALONE, villagers: 1 });
    const { cx, y0, gate } = gatedRing(sim);
    sim.tick = duskOf(2);
    sim.villagers.x[0] = cx + 6.5;
    sim.villagers.y[0] = y0 - 4 + 0.5;
    const entered = new Set<number>();
    for (let tick = 0; tick < 600 && tileAt(sim.map, sim.villagers.x[0]!, sim.villagers.y[0]!) !== sim.camp; tick++) {
      step(sim);
      entered.add(tileAt(sim.map, sim.villagers.x[0]!, sim.villagers.y[0]!));
    }
    expect(entered.has(sim.camp)).toBe(true);
    expect(entered.has(gate)).toBe(true);
    expect([...entered].some((tile) => sim.map.kinds[tile] === TileKind.Built)).toBe(false);
  });

  it('stops a shambler, which strikes it as a segment and never steps onto it, open or closed', () => {
    for (const closed of [false, true]) {
      const sim = createSim(mapFrom(grass(40)), ALONE);
      const { cx, y0, gate } = gatedRing(sim);
      if (closed) {
        turn(sim, cx, y0, SiteSwitch.Closed, true);
        step(sim);
        expect(sim.map.kinds[gate]).toBe(TileKind.Built);
      }
      sim.tick = duskOf(7);
      const row = strayOn(sim, cx, 1);
      const entered = new Set<number>();
      for (let tick = 0; tick < 400 && sim.monsters.state[row] !== MonsterState.Breaking; tick++) {
        step(sim);
        entered.add(tileAt(sim.map, sim.monsters.x[row]!, sim.monsters.y[row]!));
      }
      expect([closed, sim.monsters.state[row], nextTileIn(sim, row)]).toEqual([closed, MonsterState.Breaking, gate]);
      expect(entered.has(gate)).toBe(false);
      const health = sim.orders.sites.health[slotAt(sim, cx, y0)]!;
      for (let tick = 0; tick < 41; tick++) step(sim);
      expect(sim.orders.sites.health[slotAt(sim, cx, y0)]).toBe(health - 4);
      expect(sim.monsters.y[row]).toBe(y0 - 0.5);
    }
  });

  it('closes only once nobody stands on its tile, and the player’s close is never refused', () => {
    const sim = createSim(mapFrom(grass(40)), { ...ALONE, villagers: 1 });
    const { cx, y0, gate } = gatedRing(sim);
    const slot = slotAt(sim, cx, y0);
    turn(sim, cx, y0, SiteSwitch.Closed, true);
    expect(sim.orders.sites.switches[slot]).toBe(SiteSwitch.Gate | SiteSwitch.Closed);
    for (let tick = 0; tick < 50; tick++) {
      sim.villagers.x[0] = cx + 0.5;
      sim.villagers.y[0] = y0 + 0.5;
      step(sim);
      expect([sim.map.kinds[gate], sim.gates.closingCount]).toEqual([TileKind.Gate, 1]);
    }
    sim.villagers.x[0] = cx + 0.5;
    sim.villagers.y[0] = y0 + 2.5;
    step(sim);
    expect([sim.map.kinds[gate], sim.gates.closingCount, sim.gates.open]).toEqual([TileKind.Built, 0, 0]);
  });

  it('opened again while closing stays open', () => {
    const sim = createSim(mapFrom(grass(40)), { ...ALONE, villagers: 1 });
    const { cx, y0, gate } = gatedRing(sim);
    sim.villagers.x[0] = cx + 0.5;
    sim.villagers.y[0] = y0 + 0.5;
    turn(sim, cx, y0, SiteSwitch.Closed, true);
    step(sim);
    turn(sim, cx, y0, SiteSwitch.Closed, false);
    sim.villagers.x[0] = cx + 0.5;
    sim.villagers.y[0] = y0 + 2.5;
    for (let tick = 0; tick < 5; tick++) step(sim);
    expect([sim.map.kinds[gate], sim.gates.closingCount, sim.gates.open]).toEqual([TileKind.Gate, 0, 1]);
  });

  it('changes the settlers’ field and the route planner as fresh builds find them, and never the monsters’ field, as it opens, closes and is switched off', () => {
    const sim = createSim(mapFrom(grass(40)), ALONE);
    const { cx, cy, y0, x1, y1 } = gatedRing(sim);
    const monsters = monsterField(sim);
    const outside = at(sim.map, cx + 9, y0 - 3);
    const pairs = [
      [outside, sim.camp],
      [sim.camp, outside],
      [at(sim.map, x1 + 2, y1 + 2), outside],
      [at(sim.map, cx - 2, cy + 3), at(sim.map, cx + 3, cy - 2)],
    ] as const;
    settlersMatchFresh(sim, pairs);
    turn(sim, cx, y0, SiteSwitch.Closed, true);
    step(sim);
    expect(sim.flow.next[outside]).toBe(-1);
    settlersMatchFresh(sim, pairs);
    expect(monsterField(sim)).toEqual(monsters);
    turn(sim, cx, y0, SiteSwitch.Closed, false);
    settlersMatchFresh(sim, pairs);
    expect(monsterField(sim)).toEqual(monsters);
    turn(sim, cx, y0, SiteSwitch.Gate, false);
    step(sim);
    expect(sim.map.kinds[at(sim.map, cx, y0)]).toBe(TileKind.Built);
    settlersMatchFresh(sim, pairs);
    expect(monsterField(sim)).toEqual(monsters);
  });

  it('switched off as the last gate of a ring makes it a segment like any other and seals the ring', () => {
    const sim = createSim(mapFrom(grass(40)), ALONE);
    const { cx, y0, gate } = gatedRing(sim);
    turn(sim, cx, y0, SiteSwitch.Gate, false);
    expect(sim.gates.closingCount).toBe(1);
    step(sim);
    const slot = slotAt(sim, cx, y0);
    expect([sim.map.kinds[gate], sim.segments[gate], sim.orders.sites.switches[slot], sim.orders.sites.state[slot]]).toEqual([TileKind.Built, 1, 0, SiteState.Built]);
    expect(sim.flow.next[at(sim.map, 1, 1)]).toBe(-1);
    expect(siteRefusal(sim.map, sim.orders, Building.Palisade, 30, 30)).toBe(null);
  });

  it('keeps a ring open to the divide test while it is open, and the line across the last opening is refused once it is closed', () => {
    const sim = createSim(mapFrom(grass(40)), ALONE);
    const cx = sim.camp % 40;
    const cy = Math.floor(sim.camp / 40);
    const [x0, y0, x1, y1] = [cx - 5, cy - 5, cx + 5, cy + 5];
    standing(sim, palisade(x0, y0, x1, y0));
    standing(sim, palisade(x1, y0 + 1, x1, y1));
    standing(sim, palisade(x1 - 1, y1, x0, y1));
    standing(sim, palisade(x0, y1 - 1, x0, y0 + 2));
    const last = palisade(x0, y0 + 1);
    expect(applyCommand(sim, last)).toEqual({ ok: false, order: 'palisade', refusal: 'divides' });
    turn(sim, cx, y0, SiteSwitch.Gate, true);
    turn(sim, cx, y0, SiteSwitch.Closed, true);
    expect(sim.map.kinds[at(sim.map, cx, y0)]).toBe(TileKind.Gate);
    expect(applyCommand(sim, last)).toEqual({ ok: false, order: 'palisade', refusal: 'divides' });
    turn(sim, cx, y0, SiteSwitch.Closed, false);
    expect(applyCommand(sim, last)).toEqual({ ok: true, order: 'palisade', tiles: 1, refused: 0 });
  });

  it('removed while open leaves both fields as fresh builds find them', () => {
    const sim = createSim(mapFrom(grass(40)), ALONE);
    const { cx, y0, gate } = gatedRing(sim);
    turn(sim, cx, y0, SiteSwitch.Closed, true);
    expect(sim.gates.closingCount).toBe(1);
    applyCommand(sim, { kind: 'removeSegment', slot: slotAt(sim, cx, y0) });
    expect([sim.map.kinds[gate], sim.segments[gate], sim.gates.open, sim.gates.closingCount]).toEqual([TileKind.Grass, 0, 0, 0]);
    const map = copyMap(sim.map);
    expect(Array.from(sim.flow.walk)).toEqual(Array.from(createFlowField(map, sim.camp).walk));
    expect(Array.from(sim.monsterFlow.walk)).toEqual(Array.from(createFlowField(map, sim.camp, sim.segments.slice()).walk));
    expect(offSteps(sim.map, sim.flow)).toEqual([]);
  });
});

describe('a route across a gate that shuts', () => {
  it('is planned again where its walker meets the gate, who goes round through a gap and onto no gate', () => {
    const sim = createSim(mapFrom(grass(40)), { ...ALONE, villagers: 1 });
    standing(sim, palisade(1, 10, 38, 10));
    turn(sim, 20, 10, SiteSwitch.Gate, true);
    const gate = at(sim.map, 20, 10);
    const pile = at(sim.map, 20, 4);
    sim.map.stackGood[pile] = Good.Log;
    sim.map.stackSize[pile] = 2;
    refreshStack(sim, pile);
    applyCommand(sim, palisade(20, 30));
    const site = slotAt(sim, 20, 30);
    const crosses = () => Array.from(sim.villagers.path.subarray(0, sim.villagers.pathLength[0]!)).includes(gate);
    for (let tick = 0; tick < 600 && !(sim.villagers.task[0] === TASK_KINDS.indexOf(SUPPLYING) + 1 && crosses() && sim.villagers.y[0]! > 14); tick++) step(sim);
    expect([sim.villagers.task[0], crosses()]).toEqual([TASK_KINDS.indexOf(SUPPLYING) + 1, true]);
    turn(sim, 20, 10, SiteSwitch.Closed, true);
    let onGate = false;
    for (let tick = 0; tick < 1500 && sim.map.stackSize[at(sim.map, 20, 30)] === 0; tick++) {
      step(sim);
      onGate ||= tileAt(sim.map, sim.villagers.x[0]!, sim.villagers.y[0]!) === gate;
    }
    expect([sim.map.kinds[gate], onGate, sim.map.stackGood[at(sim.map, 20, 30)], sim.map.stackSize[at(sim.map, 20, 30)], sim.orders.sites.state[site]]).toEqual([TileKind.Built, false, Good.Log, 1, SiteState.Site]);
  });
});

describe('the side of a shambler at a gated ring', () => {
  function aimAt(sim: Sim, shambler: readonly [number, number], settler: readonly [number, number]): number {
    strayOn(sim, shambler[0], shambler[1]);
    sim.villagers.x[0] = settler[0] + 0.5;
    sim.villagers.y[0] = settler[1] + 0.5;
    gridVillagers(sim);
    aim(sim, 0);
    return sim.monsters.target[0]!;
  }

  it('leaves out a settler inside the ring whether its gate is open or closed, and takes one outside it', () => {
    const sim = createSim(mapFrom(grass(40)), { ...ALONE, villagers: 1 });
    const { cx, y0 } = gatedRing(sim);
    expect(aimAt(sim, [cx, y0 - 2], [cx, y0 + 2])).toBe(-1);
    expect(aimAt(sim, [cx, y0 - 2], [cx + 3, y0 - 3])).toBe(0);
    expect(aimAt(sim, [cx, y0 - 2], [cx, y0])).toBe(-1);
    sim.villagers.y[0] = y0 + 2.5;
    turn(sim, cx, y0, SiteSwitch.Closed, true);
    step(sim);
    expect(sim.map.kinds[at(sim.map, cx, y0)]).toBe(TileKind.Built);
    expect(aimAt(sim, [cx, y0 - 2], [cx, y0 + 2])).toBe(-1);
    expect(aimAt(sim, [cx, y0 - 2], [cx + 3, y0 - 3])).toBe(0);
    expect(aimAt(sim, [cx, y0 + 3], [cx, y0 + 2])).toBe(0);
  });
});

describe('a shambler turning back at dawn', () => {
  it('stands where a gate on its trail stops it, open as it is, until daylight kills it', () => {
    const sim = createSim(mapFrom(grass(64)), ALONE);
    sim.tick = duskOf(7);
    const x = sim.camp % 64;
    const row = strayOn(sim, x, 4);
    for (let tick = 0; tick < 2000 && !isDawn(sim.tick); tick++) step(sim);
    expect(sim.monsters.y[row]).toBeGreaterThan(20);
    standing(sim, palisade(6, 15, 58, 15));
    turn(sim, x, 15, SiteSwitch.Gate, true);
    expect(sim.map.kinds[at(sim.map, x, 15)]).toBe(TileKind.Gate);
    const dawn = sim.tick;
    let northmost = Infinity;
    while (sim.monsters.state[row] !== MonsterState.Gone && sim.tick < dawn + 1000) {
      step(sim);
      if (sim.monsters.state[row] !== MonsterState.Gone) northmost = Math.min(northmost, sim.monsters.y[row]!);
    }
    expect(northmost).toBe(16.5);
  });
});

describe('a settler shut out by a closed gate', () => {
  /** A gated ring on an open map of 40 tiles, its gate closed, with villager `id` put on a tile outside it, east of the ring. */
  function shutRing(population: Population) {
    const sim = createSim(mapFrom(grass(40)), population);
    const ring = gatedRing(sim);
    turn(sim, ring.cx, ring.y0, SiteSwitch.Closed, true);
    const place = (id: number, x: number, y: number) => {
      for (const xs of [sim.villagers.x, sim.villagers.targetX]) xs[id] = x + 0.5;
      for (const ys of [sim.villagers.y, sim.villagers.targetY]) ys[id] = y + 0.5;
    };
    return { sim, ...ring, place };
  }
  const tileOf = (sim: Sim, id: number) => tileAt(sim.map, sim.villagers.x[id]!, sim.villagers.y[id]!);

  it('at dusk walks the monsters’ way to the wall, sleeps there in the open, and is judged at dawn as one who never came home', () => {
    const { sim, x1, cy, place } = shutRing({ ...ALONE, villagers: 2 });
    place(1, x1 + 6, cy - 3);
    step(sim);
    sim.tick = duskOf(2);
    const missed = sim.tally.missed;
    const states = new Set<number>();
    let last = -1;
    while (!isDawn(sim.tick)) {
      step(sim);
      states.add(sim.villagers.state[1]!);
      last = tileOf(sim, 1);
    }
    expect([...states]).toEqual([VillagerState.ShutOut]);
    expect(sim.flow.next[last]).toBe(-1);
    expect(sim.segments[sim.monsterFlow.next[last]!]).toBe(1);
    expect(last % 40).toBe(x1 + 1);
    expect(sim.villagers.state[0]).toBe(VillagerState.Settling);
    step(sim);
    expect([sim.villagers.missedMeals[0], sim.villagers.missedMeals[1], sim.tally.missed - missed]).toEqual([0, 1, 1]);
  });

  it('at dusk goes in to his house when it stands on his side of the closed gate', () => {
    const { sim, x1, cy, place } = shutRing({ ...ALONE, villagers: 2 });
    expect(applyCommand(sim, { kind: 'place', building: Building.House, x: x1 + 8, y: cy })).toMatchObject({ ok: true });
    finishBuilding(sim, slotAt(sim, x1 + 8, cy));
    expect(sim.households.home[sim.villagers.household[1]!]).toBe(slotAt(sim, x1 + 8, cy));
    place(1, x1 + 6, cy - 3);
    for (let tick = 0; tick < 20; tick++) step(sim);
    expect(sim.villagers.state[1]).toBe(VillagerState.ShutOut);
    sim.tick = duskOf(2);
    const states = new Set<number>();
    while (!isDawn(sim.tick)) {
      step(sim);
      states.add(sim.villagers.state[1]!);
    }
    expect(states.has(VillagerState.ShutOut)).toBe(false);
    expect(states.has(VillagerState.Inside)).toBe(true);
  });

  it('at dusk goes in to his house through the open gate of an outer ring, closed gates of an inner ring between him and the camp', () => {
    const { sim, cx, cy, x1, place } = shutRing({ ...ALONE, villagers: 2 });
    const r = 12;
    standing(sim, palisade(cx - r, cy - r, cx + r, cy - r));
    standing(sim, palisade(cx + r, cy - r + 1, cx + r, cy + r));
    standing(sim, palisade(cx + r - 1, cy + r, cx - r, cy + r));
    standing(sim, palisade(cx - r, cy + r - 1, cx - r, cy - r + 1));
    turn(sim, cx + r, cy, SiteSwitch.Gate, true);
    expect(applyCommand(sim, { kind: 'place', building: Building.House, x: x1 + 3, y: cy })).toMatchObject({ ok: true });
    finishBuilding(sim, slotAt(sim, x1 + 3, cy));
    place(1, cx + r + 3, cy - 3);
    step(sim);
    sim.tick = duskOf(2);
    const states = new Set<number>();
    while (!isDawn(sim.tick)) {
      step(sim);
      states.add(sim.villagers.state[1]!);
    }
    expect(states.has(VillagerState.ShutOut)).toBe(false);
    expect(states.has(VillagerState.Inside)).toBe(true);
  });

  it('shut out between an outer and an inner ring goes in to his house once the outer gate opens in the night, the inner one still closed', () => {
    const { sim, cx, cy, x1, place } = shutRing({ ...ALONE, villagers: 2 });
    const r = 12;
    standing(sim, palisade(cx - r, cy - r, cx + r, cy - r));
    standing(sim, palisade(cx + r, cy - r + 1, cx + r, cy + r));
    standing(sim, palisade(cx + r - 1, cy + r, cx - r, cy + r));
    standing(sim, palisade(cx - r, cy + r - 1, cx - r, cy - r + 1));
    turn(sim, cx + r, cy, SiteSwitch.Gate, true);
    turn(sim, cx + r, cy, SiteSwitch.Closed, true);
    for (let tick = 0; tick < 5; tick++) step(sim);
    expect(applyCommand(sim, { kind: 'place', building: Building.House, x: x1 + 3, y: cy })).toMatchObject({ ok: true });
    finishBuilding(sim, slotAt(sim, x1 + 3, cy));
    place(1, cx + r + 3, cy - 3);
    step(sim);
    sim.tick = duskOf(2);
    for (let tick = 0; tick < 60; tick++) step(sim);
    expect(sim.villagers.state[1]).toBe(VillagerState.ShutOut);
    turn(sim, cx + r, cy, SiteSwitch.Closed, false);
    for (let tick = 0; tick < 600 && sim.villagers.state[1] !== VillagerState.Inside; tick++) step(sim);
    expect(sim.villagers.state[1]).toBe(VillagerState.Inside);
  });

  it('on the camp’s side, his house outside the closed gate, goes in once the gate opens in the night', () => {
    const { sim, cx, x1, y0, cy } = shutRing({ ...ALONE, villagers: 2 });
    expect(applyCommand(sim, { kind: 'place', building: Building.House, x: x1 + 8, y: cy })).toMatchObject({ ok: true });
    finishBuilding(sim, slotAt(sim, x1 + 8, cy));
    step(sim);
    sim.tick = duskOf(2);
    for (let tick = 0; tick < 40; tick++) step(sim);
    expect([sim.villagers.state[0], sim.villagers.workTile[0]]).toEqual([VillagerState.GoingIn, -1]);
    turn(sim, cx, y0, SiteSwitch.Closed, false);
    for (let tick = 0; tick < 400 && sim.villagers.state[0] !== VillagerState.Inside; tick++) step(sim);
    expect(sim.villagers.state[0]).toBe(VillagerState.Inside);
  });

  it('by day looks for no work and sets none aside, and once the gate opens goes on with his day', () => {
    const rows = grass(40).map((row, y) => (y === 20 ? row.slice(0, 20) + 'T' + row.slice(21) : row));
    const sim = createSim(mapFrom(rows), { ...ALONE, villagers: 1 });
    const { cx, y0, x1, cy } = gatedRing(sim);
    expect(sim.flow.next[at(sim.map, 20, 20)]).not.toBe(-1);
    turn(sim, cx, y0, SiteSwitch.Closed, true);
    for (const xs of [sim.villagers.x, sim.villagers.targetX]) xs[0] = x1 + 6.5;
    for (const ys of [sim.villagers.y, sim.villagers.targetY]) ys[0] = cy + 0.5;
    applyCommand(sim, { kind: 'markArea', order: 'chop', area: { x0: 20, y0: 20, x1: 20, y1: 20 } });
    for (let tick = 0; tick < 200; tick++) step(sim);
    expect([sim.villagers.state[0], sim.villagers.task[0], sim.gathering.setAsideCount]).toEqual([VillagerState.ShutOut, NO_TASK, 0]);
    turn(sim, cx, y0, SiteSwitch.Closed, false);
    for (let tick = 0; tick < 10; tick++) step(sim);
    expect([sim.villagers.state[0], sim.villagers.task[0]]).toEqual([VillagerState.Walking, TASK_KINDS.indexOf(GATHERING) + 1]);
  });

  it('on his way to the camp stops at the wall when the gate shuts, and goes on to the camp when it opens again in the night', () => {
    const sim = createSim(mapFrom(grass(40)), { ...ALONE, villagers: 1 });
    const { cx, y0 } = gatedRing(sim);
    for (const xs of [sim.villagers.x, sim.villagers.targetX]) xs[0] = cx + 8.5;
    for (const ys of [sim.villagers.y, sim.villagers.targetY]) ys[0] = y0 - 6 + 0.5;
    sim.tick = duskOf(2);
    for (let tick = 0; tick < 5; tick++) step(sim);
    expect(sim.villagers.state[0]).toBe(VillagerState.GoingToCamp);
    turn(sim, cx, y0, SiteSwitch.Closed, true);
    step(sim);
    step(sim);
    expect(sim.villagers.state[0]).toBe(VillagerState.ShutOut);
    for (let tick = 0; tick < 200; tick++) step(sim);
    expect(sim.villagers.state[0]).toBe(VillagerState.ShutOut);
    turn(sim, cx, y0, SiteSwitch.Closed, false);
    while (!isDawn(sim.tick) && sim.villagers.state[0] !== VillagerState.Settling) step(sim);
    expect(sim.villagers.state[0]).toBe(VillagerState.Settling);
    expect(sim.villagers.judged[0]).toBe(1);
  });

  it('who is levied waits at the wall, and the dawn judges him as one never judged at the camp', () => {
    const settlers = [{ members: [{ sex: Sex.Man, age: 30 }, { sex: Sex.Woman, age: 28 }] }];
    const { sim, x1, cy, place } = shutRing({ ...ALONE, villagers: 2, settlers });
    place(0, x1 + 6, cy - 3);
    step(sim);
    sim.tick = duskOf(2);
    step(sim);
    applyCommand(sim, { kind: 'ringBell' });
    expect(sim.villagers.leave[0]).toBe(Leave.Levy);
    const states = new Set<number>();
    while (!isDawn(sim.tick)) {
      step(sim);
      states.add(sim.villagers.state[0]!);
    }
    expect([...states]).toEqual([VillagerState.ShutOut]);
    expect(sim.flow.next[tileOf(sim, 0)]).toBe(-1);
    expect(sim.villagers.judged[0]).toBe(0);
    step(sim);
    expect([sim.villagers.leave[0], sim.villagers.missedMeals[0]]).toEqual([Leave.Levy, 1]);
  });

  it('stays outside, with a shambler there, when a building behind the ring is finished', () => {
    const { sim, cx, cy, x1, place } = shutRing({ ...ALONE, villagers: 2 });
    place(1, x1 + 3, cy + 1);
    step(sim);
    expect(sim.map.kinds[at(sim.map, cx, cy - 5)]).toBe(TileKind.Built);
    const row = strayOn(sim, x1 + 6, cy - 2);
    sim.monsters.state[row] = MonsterState.TurningBack;
    expect(applyCommand(sim, { kind: 'place', building: Building.Hut, x: cx + 2, y: cy + 2 })).toMatchObject({ ok: true });
    const slot = slotAt(sim, cx + 2, cy + 2);
    for (let unit = 0; unit < 8; unit++) deliver(sim, slot, Good.Log);
    setSiteWork(sim.orders, slot, BUILDINGS[Building.Hut].workTicks - 3);
    let builder = -1;
    for (let tick = 0; tick < 400 && sim.orders.sites.state[slot] !== SiteState.Built; tick++) {
      step(sim);
      if (sim.villagers.task[0] === TASK_KINDS.indexOf(BUILDING) + 1) builder = 0;
    }
    expect([builder, sim.orders.sites.state[slot]]).toEqual([0, SiteState.Built]);
    expect(sim.villagers.state[1]).toBe(VillagerState.ShutOut);
    expect(sim.flow.next[tileAt(sim.map, sim.villagers.x[1]!, sim.villagers.y[1]!)]).toBe(-1);
    expect(sim.flow.next[tileAt(sim.map, sim.monsters.x[row]!, sim.monsters.y[row]!)]).toBe(-1);
    expect(sim.monsters.x[row]).toBe(x1 + 6.5);
  });
});

describe('a fallen segment or gate', () => {
  /** Both fields match fresh builds on a copy of the map. */
  function fieldsMatchFresh(sim: Sim) {
    const map = copyMap(sim.map);
    expect(Array.from(sim.flow.walk)).toEqual(Array.from(createFlowField(map, sim.camp).walk));
    expect(Array.from(sim.monsterFlow.walk)).toEqual(Array.from(createFlowField(map, sim.camp, sim.segments.slice()).walk));
    expect(offSteps(sim.map, sim.flow)).toEqual([]);
  }

  it('falls to a stray’s blows, open or closed, and becomes its site again with its claim and switches, its tile open in both fields', () => {
    for (const closed of [false, true]) {
      const sim = createSim(mapFrom(grass(40)), ALONE);
      const { cx, y0, gate } = gatedRing(sim);
      const slot = slotAt(sim, cx, y0);
      if (closed) {
        turn(sim, cx, y0, SiteSwitch.Closed, true);
        step(sim);
      }
      sim.tick = duskOf(7);
      const row = strayOn(sim, cx, 1);
      for (let tick = 0; tick < 1200 && sim.orders.sites.state[slot] === SiteState.Built; tick++) step(sim);
      const switches = closed ? SiteSwitch.Gate | SiteSwitch.Closed : SiteSwitch.Gate;
      expect([sim.orders.sites.state[slot], sim.orders.sites.switches[slot], sim.orders.sites.work[slot], sim.orders.sites.health[slot]]).toEqual([SiteState.Site, switches, 0, 0]);
      expect([sim.orders.claims[gate], sim.orders.siteOf[gate], sim.map.kinds[gate], sim.segments[gate]]).toEqual([Claim.Site, slot, TileKind.Grass, 0]);
      expect([sim.gates.open, sim.gates.closingCount, sim.tally.segmentsFallen]).toEqual([0, 0, 1]);
      fieldsMatchFresh(sim);
      for (let tick = 0; tick < 40; tick++) step(sim);
      expect(sim.monsters.y[row]).toBeGreaterThan(y0 + 1);
    }
  });

  it('built again across a shambler’s trail stops its turn back at dawn, until daylight kills it', () => {
    const sim = createSim(mapFrom(grass(40)), ALONE);
    const { cx, y0, gate } = gatedRing(sim);
    const slot = slotAt(sim, cx, y0);
    turn(sim, cx, y0, SiteSwitch.Gate, false);
    step(sim);
    expect(sim.map.kinds[gate]).toBe(TileKind.Built);
    sim.tick = duskOf(7);
    const row = strayOn(sim, cx, 1);
    for (let tick = 0; tick < 1200 && sim.orders.sites.state[slot] === SiteState.Built; tick++) step(sim);
    for (let tick = 0; tick < 100; tick++) step(sim);
    expect([sim.orders.sites.state[slot], sim.monsters.y[row]! > y0 + 2]).toEqual([SiteState.Site, true]);
    finishBuilding(sim, slot);
    expect(sim.map.kinds[gate]).toBe(TileKind.Built);
    while (!isDawn(sim.tick)) step(sim);
    let northmost = Infinity;
    while (sim.monsters.state[row] !== MonsterState.Gone) {
      step(sim);
      if (sim.monsters.state[row] !== MonsterState.Gone) northmost = Math.min(northmost, sim.monsters.y[row]!);
    }
    expect(northmost).toBe(y0 + 1.5);
  });

  it('that was closing leaves the closing gates', () => {
    const sim = createSim(mapFrom(grass(40)), { ...ALONE, villagers: 1 });
    const { cx, y0 } = gatedRing(sim);
    sim.villagers.x[0] = cx + 0.5;
    sim.villagers.y[0] = y0 + 0.5;
    turn(sim, cx, y0, SiteSwitch.Closed, true);
    expect(sim.gates.closingCount).toBe(1);
    fellSegment(sim, slotAt(sim, cx, y0));
    expect([sim.gates.closingCount, sim.gates.open]).toEqual([0, 0]);
  });

  it('is supplied and built again by settlers, and a gate comes back open or closed as its switches say', () => {
    for (const [switches, kind] of [[SiteSwitch.Gate, TileKind.Gate], [SiteSwitch.Gate | SiteSwitch.Closed, TileKind.Built], [0, TileKind.Built]] as const) {
      const map = mapFrom(grass(40));
      const sim = createSim(map, { ...ALONE, villagers: 4 });
      const { cx, cy, y0, gate } = gatedRing(sim);
      const slot = slotAt(sim, cx, y0);
      if (switches !== SiteSwitch.Gate) turn(sim, cx, y0, SiteSwitch.Gate, false);
      if (switches !== 0) turn(sim, cx, y0, SiteSwitch.Gate, true);
      if ((switches & SiteSwitch.Closed) !== 0) turn(sim, cx, y0, SiteSwitch.Closed, true);
      step(sim);
      const pile = at(sim.map, cx - 3, cy + 3);
      sim.map.stackGood[pile] = Good.Log;
      sim.map.stackSize[pile] = 4;
      refreshStack(sim, pile);
      fellSegment(sim, slot);
      const built = sim.tally.built;
      for (let tick = 0; tick < 2 * TICKS_PER_DAY && sim.orders.sites.state[slot] !== SiteState.Built; tick++) step(sim);
      expect([switches, sim.orders.sites.state[slot], sim.orders.sites.switches[slot], sim.orders.sites.health[slot], sim.map.kinds[gate], sim.segments[gate]]).toEqual([switches, SiteState.Built, switches, 40, kind, 1]);
      expect([sim.tally.built - built, sim.map.stackSize[pile]]).toEqual([1, 2]);
      expect(sim.gates.open).toBe(kind === TileKind.Gate ? 1 : 0);
      fieldsMatchFresh(sim);
    }
  });
});
