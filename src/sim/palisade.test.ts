import { describe, expect, it } from 'vitest';
import { BUILDING, finishBuilding } from './building';
import { BUILDINGS, Building } from './buildings';
import { TICKS_PER_DAY, firstTickOf, seasonAt } from './calendar';
import { aim } from './combat';
import { dawnTick, isDawn } from './daylight';
import { type FlowField, createFlowField } from './flowField';
import { Good } from './goods';
import { gridVillagers } from './grid';
import { TileKind, stepAllowed, tileAt } from './map';
import { ALARM_REACH, CLEAR_OF, MonsterState, SHAMBLER_HEALTH, nearSettlement, strayTiles } from './monsters';
import { type OrderCommand, type OrderOutcome, Claim, SiteState, applyOrder, createOrders, lineEffect, siteRefusal } from './orders';
import { walkable } from './map';
import { hash } from './noise';
import { snapLine } from './line';
import { NO_STRAYS, type Population, type Sim, applyCommand, createSim, step } from './sim';
import { TASK_KINDS } from './tasks';
import { at, mapFrom } from './testMaps';

const BUILD = TASK_KINDS.indexOf(BUILDING) + 1;

const palisade = (x0: number, y0: number, x1 = x0, y1 = y0): OrderCommand => ({ kind: 'palisade', x0, y0, x1, y1 });
const grass = (size: number) => Array.from({ length: size }, () => '.'.repeat(size));
const slotAt = (sim: Sim, x: number, y: number) => sim.orders.siteOf[at(sim.map, x, y)]!;

/** A map of open grass, `size` tiles a side, with each tile `kind` names drawn as it says. */
function drawn(size: number, kind: (x: number, y: number) => string | null): string[] {
  return Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => kind(x, y) ?? '.').join(''));
}

/** Orders a palisade line and finishes every segment it placed by the same path a builder's last tick takes. */
function standing(sim: Sim, command: OrderCommand): OrderOutcome {
  const outcome = applyCommand(sim, command)!;
  for (let slot = 0; slot < sim.orders.sites.used; slot++) {
    if (sim.orders.sites.kind[slot] === Building.Palisade && sim.orders.sites.state[slot] === SiteState.Site) finishBuilding(sim, slot);
  }
  return outcome;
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

const duskOf = (day: number) => firstTickOf(day) + TICKS_PER_DAY - dawnTick(seasonAt(firstTickOf(day)));

describe('a palisade segment', () => {
  it('is one tile for 2 logs and 100 ticks of building work', () => {
    const kind = BUILDINGS[Building.Palisade];
    expect([kind.side, kind.needs, kind.workTicks]).toEqual([1, { [Good.Log]: 2 }, 100]);
  });

  it('is supplied and built by one builder at a time, who stands on a tile beside it, in 100 ticks of work', () => {
    const map = mapFrom(grass(24));
    for (const x of [2, 3, 4]) {
      map.stackGood[at(map, x, 2)] = Good.Log;
      map.stackSize[at(map, x, 2)] = 2;
    }
    const sim = createSim(map, { villagers: 6, monsters: 0, animals: false });
    expect(applyCommand(sim, palisade(17, 6))).toEqual({ ok: true, order: 'palisade', tiles: 1, refused: 0 });
    const slot = slotAt(sim, 17, 6);
    const segment = at(map, 17, 6);
    const beside = [at(map, 16, 6), at(map, 18, 6), at(map, 17, 5), at(map, 17, 7)];
    let most = 0;
    let worked = 0;
    for (let tick = 0; tick < 2 * TICKS_PER_DAY && sim.orders.sites.state[slot] !== SiteState.Built; tick++) {
      const work = sim.orders.sites.work[slot]!;
      step(sim);
      if (sim.orders.sites.work[slot]! > work || sim.orders.sites.state[slot] === SiteState.Built) worked++;
      const builders = Array.from(sim.villagers.task.subarray(0, sim.villagers.count).keys()).filter(
        (id) => sim.villagers.task[id] === BUILD && sim.villagers.taskTile[id] === segment,
      );
      most = Math.max(most, builders.length);
      for (const id of builders) expect(beside).toContain(sim.villagers.workTile[id]);
    }
    expect(sim.orders.sites.state[slot]).toBe(SiteState.Built);
    expect(most).toBe(1);
    expect(worked).toBe(100);
    expect(sim.map.kinds[segment]).toBe(TileKind.Built);
    expect(sim.map.stackSize[segment]).toBe(0);
  });

  it('takes a slot of its own for each tile of its line', () => {
    const sim = createSim(mapFrom(grass(24)), { villagers: 0, monsters: 0, animals: false });
    expect(applyCommand(sim, palisade(14, 3, 18, 3))).toEqual({ ok: true, order: 'palisade', tiles: 5, refused: 0 });
    const slots = [14, 15, 16, 17, 18].map((x) => slotAt(sim, x, 3));
    expect(new Set(slots).size).toBe(5);
    for (const slot of slots) expect([sim.orders.sites.kind[slot], sim.orders.sites.state[slot]]).toEqual([Building.Palisade, SiteState.Site]);
  });

  it('once finished stops a settler: the way round leads through the gap and steps on no segment', () => {
    const sim = createSim(mapFrom(grass(32)), { villagers: 0, monsters: 0, animals: false });
    const before = sim.flow.walk[at(sim.map, 15, 4)]!;
    standing(sim, palisade(2, 10, 14, 10));
    standing(sim, palisade(16, 10, 29, 10));
    expect(sim.flow.next[at(sim.map, 10, 10)]).toBe(-1);
    const route: number[] = [];
    for (let tile = at(sim.map, 8, 4); tile !== sim.flow.goal; tile = sim.flow.next[tile]!) route.push(tile);
    expect(route).toContain(at(sim.map, 15, 10));
    expect(route.some((tile) => sim.map.kinds[tile] === TileKind.Built)).toBe(false);
    expect(sim.flow.walk[at(sim.map, 15, 4)]).toBe(before);
  });

  it('in a diagonal line stops a walker, who may not step between two segments that touch at a corner', () => {
    const sim = createSim(mapFrom(grass(32)), { villagers: 0, monsters: 0, animals: false });
    standing(sim, palisade(4, 2, 12, 10));
    expect(stepAllowed(sim.map, at(sim.map, 7, 6), at(sim.map, 8, 5))).toBe(false);
    const route: number[] = [];
    for (let tile = at(sim.map, 10, 3); tile !== sim.flow.goal; tile = sim.flow.next[tile]!) route.push(tile);
    const crossed = route.some((tile) => {
      const x = tile % 32;
      const y = Math.floor(tile / 32);
      return y > x - 2 && x >= 4 && x <= 12 && y >= 2 && y <= 10;
    });
    expect(crossed).toBe(false);
    expect(route.some((tile) => (tile % 32) > 12 || Math.floor(tile / 32) < 2)).toBe(true);
  });
});

describe('a shambler at a palisade', () => {
  it('walks round through its gap, onto no segment, to the camp', () => {
    const sim = createSim(mapFrom(grass(64)), { villagers: 0, monsters: 0, animals: false });
    sim.tick = duskOf(7);
    const campX = sim.flow.goal % 64;
    standing(sim, palisade(6, 20, campX - 1, 20));
    standing(sim, palisade(campX + 1, 20, 58, 20));
    const gap = at(sim.map, campX, 20);
    const row = strayOn(sim, campX - 12, 4);
    const here = () => tileAt(sim.map, sim.monsters.x[row]!, sim.monsters.y[row]!);
    const tiles = new Set<number>();
    for (let tick = 0; tick < 1400 && sim.flow.next[here()] !== sim.flow.goal; tick++) {
      step(sim);
      tiles.add(here());
    }
    expect([...tiles].some((tile) => sim.map.kinds[tile] === TileKind.Built)).toBe(false);
    expect(tiles.has(gap)).toBe(true);
    expect(sim.flow.next[tileAt(sim.map, sim.monsters.x[row]!, sim.monsters.y[row]!)]).toBe(sim.flow.goal);
  });

  it('counts a segment as a building for the 20-tile rules of the alarm and a stray’s spawn', () => {
    const sim = createSim(mapFrom(grass(96)), { villagers: 0, monsters: 0, animals: false });
    const campX = sim.flow.goal % 96;
    const campY = Math.floor(sim.flow.goal / 96);
    const far = { x: campX + 40, y: campY };
    expect(ALARM_REACH).toBe(20);
    expect(nearSettlement(sim, far.x + 0.5, far.y + 0.5 - 19.5, ALARM_REACH)).toBe(false);
    applyCommand(sim, palisade(far.x, far.y - 1));
    expect(sim.orders.sites.state[slotAt(sim, far.x, far.y - 1)]).toBe(SiteState.Site);
    expect(nearSettlement(sim, far.x + 0.5, far.y + 0.5 - 19.5, ALARM_REACH)).toBe(true);
    expect(nearSettlement(sim, far.x + 0.5, far.y + 0.5 - 21.5, ALARM_REACH)).toBe(false);
    const fromSegment = (tile: number) => Math.hypot((tile % 96) - far.x, Math.floor(tile / 96) - (far.y - 1));
    const clear = Array.from(sim.monsters.candidates.subarray(0, strayTiles(sim, true)));
    expect(clear.length).toBeGreaterThan(0);
    expect(clear.some((tile) => fromSegment(tile) <= CLEAR_OF)).toBe(false);
    const ring = Array.from(sim.monsters.candidates.subarray(0, strayTiles(sim, false)));
    expect(ring.some((tile) => fromSegment(tile) <= CLEAR_OF)).toBe(true);
  });
});

describe('a palisade line', () => {
  /** Grass with water down column 11 but for a gap of 3 tiles, so the land east of it reaches the camp only through the gap. */
  const pass = () => drawn(16, (x, y) => (x === 11 && (y < 5 || y > 7) ? '~' : null));

  it('refuses the segment that would cut land off from the camp, checked from the tile the drag went down on, and orders the rest', () => {
    const down = createSim(mapFrom(pass()), { villagers: 0, monsters: 0, animals: false });
    expect(applyCommand(down, palisade(11, 3, 11, 9))).toEqual({ ok: true, order: 'palisade', tiles: 2, refused: 5 });
    expect([5, 6, 7].map((y) => down.orders.claims[at(down.map, 11, y)])).toEqual([Claim.Site, Claim.Site, Claim.None]);
    const up = createSim(mapFrom(pass()), { villagers: 0, monsters: 0, animals: false });
    expect(applyCommand(up, palisade(11, 7, 11, 5))).toEqual({ ok: true, order: 'palisade', tiles: 2, refused: 1 });
    expect([5, 6, 7].map((y) => up.orders.claims[at(up.map, 11, y)])).toEqual([Claim.None, Claim.Site, Claim.Site]);
    expect(applyCommand(up, palisade(11, 5))).toEqual({ ok: false, order: 'palisade', refusal: 'divides' });
  });

  it('refuses the tiles a building refuses: water, rock, trees, a building, and the camp', () => {
    const map = mapFrom(drawn(20, (x, y) => (y !== 9 ? null : x === 1 ? '~' : x === 3 ? '#' : x === 5 ? 'T' : null)));
    const sim = createSim(map, { villagers: 0, monsters: 0, animals: false });
    expect(sim.flow.goal).toBe(at(map, 9, 9));
    applyCommand(sim, { kind: 'place', building: Building.Hut, x: 14, y: 8 });
    const seen: [number, string | null][] = [];
    const fits = lineEffect(map, sim.orders, snapLine(0, 9, 19, 9), (tile, refusal) => seen.push([tile % 20, refusal]));
    expect(seen).toEqual([
      [0, null],
      [1, 'water'],
      [2, null],
      [3, 'rock'],
      [4, null],
      [5, 'trees'],
      [6, null],
      [7, 'camp'],
      [8, 'camp'],
      [9, 'camp'],
      [10, 'camp'],
      [11, 'camp'],
      [12, null],
      [13, null],
      [14, 'site'],
      [15, 'site'],
      [16, null],
      [17, null],
      [18, null],
      [19, null],
    ]);
    expect(fits).toBe(10);
    expect(applyCommand(sim, palisade(0, 9, 19, 9))).toEqual({ ok: true, order: 'palisade', tiles: 10, refused: 10 });
  });
});

describe('a palisade of lines side by side', () => {
  it('refuses the segment that would leave a segment with no free side to build it from, so every segment it orders is built', () => {
    const map = mapFrom(grass(32));
    for (const x of [2, 3, 4, 5, 6]) {
      map.stackGood[at(map, x, 28)] = Good.Log;
      map.stackSize[at(map, x, 28)] = 4;
    }
    const sim = createSim(map, { villagers: 6, monsters: 0, animals: false });
    expect(applyCommand(sim, palisade(5, 5, 7, 5))).toMatchObject({ ok: true, tiles: 3 });
    expect(applyCommand(sim, palisade(5, 4, 7, 4))).toMatchObject({ ok: true, tiles: 3 });
    expect(applyCommand(sim, palisade(5, 6, 7, 6))).toEqual({ ok: true, order: 'palisade', tiles: 2, refused: 1 });
    expect(sim.orders.claims[at(sim.map, 6, 6)]).toBe(Claim.None);
    expect(applyCommand(sim, palisade(6, 6))).toEqual({ ok: false, order: 'palisade', refusal: 'walled' });
    expect(siteRefusal(sim.map, sim.orders, Building.Palisade, 6, 6)).toBe('walled');
    for (let tick = 0; tick < 3 * TICKS_PER_DAY; tick++) step(sim);
    const slots = Array.from(sim.orders.sites.kind.subarray(0, sim.orders.sites.used).keys()).filter((slot) => sim.orders.sites.state[slot] !== SiteState.Free);
    expect(slots.map((slot) => sim.orders.sites.state[slot])).toEqual(slots.map(() => SiteState.Built));
    expect(slots.length).toBe(8);
  });

  it('refuses a segment again on a tile that finished segments close in on every side', () => {
    const sim = createSim(mapFrom(grass(32)), { villagers: 0, monsters: 0, animals: false });
    for (const y of [4, 5, 6]) expect(standing(sim, palisade(5, y, 7, y))).toMatchObject({ ok: true, tiles: 3 });
    expect(sim.orders.sites.state[slotAt(sim, 6, 5)]).toBe(SiteState.Built);
    applyCommand(sim, { kind: 'removeSegment', slot: slotAt(sim, 6, 5) });
    expect(applyCommand(sim, palisade(6, 5))).toEqual({ ok: false, order: 'palisade', refusal: 'walled' });
  });
});

describe('removing a segment', () => {
  it('by Cancel takes away a site that is not finished, with the logs that arrived left on its tile', () => {
    const sim = createSim(mapFrom(grass(24)), { villagers: 0, monsters: 0, animals: false });
    applyCommand(sim, palisade(17, 4, 19, 4));
    const slot = slotAt(sim, 18, 4);
    expect(applyCommand(sim, { kind: 'markArea', order: 'cancel', area: { x0: 18, y0: 4, x1: 18, y1: 4 } })).toEqual({ ok: true, order: 'cancel', tiles: 1 });
    expect(sim.orders.sites.state[slot]).toBe(SiteState.Free);
    expect(sim.orders.claims[at(sim.map, 18, 4)]).toBe(Claim.None);
    expect(sim.orders.claims[at(sim.map, 17, 4)]).toBe(Claim.Site);
  });

  it('from its panel opens a finished segment’s tile in the routes, frees its slot, and gives no logs back', () => {
    const sim = createSim(mapFrom(grass(32)), { villagers: 0, monsters: 0, animals: false });
    standing(sim, palisade(2, 10, 14, 10));
    standing(sim, palisade(16, 10, 29, 10));
    const tile = at(sim.map, 10, 10);
    const slot = slotAt(sim, 10, 10);
    const around = sim.flow.walk[at(sim.map, 10, 8)]!;
    applyCommand(sim, { kind: 'markArea', order: 'cancel', area: { x0: 10, y0: 10, x1: 10, y1: 10 } });
    expect(sim.orders.sites.state[slot]).toBe(SiteState.Built);
    applyCommand(sim, { kind: 'removeSegment', slot });
    expect(sim.orders.sites.state[slot]).toBe(SiteState.Free);
    expect(sim.orders.claims[tile]).toBe(Claim.None);
    expect(sim.map.kinds[tile]).toBe(TileKind.Grass);
    expect(sim.flow.next[tile]).not.toBe(-1);
    expect(sim.flow.walk[at(sim.map, 10, 8)]).toBeLessThan(around);
    let route = at(sim.map, 10, 8);
    while (route !== sim.flow.goal && route !== tile) route = sim.flow.next[route]!;
    expect(route).toBe(tile);
    expect(sim.map.stackSize[tile]).toBe(0);
    expect(Array.from(sim.map.stackSize).reduce((sum, units) => sum + units, 0)).toBe(0);
  });

  it('from its panel leaves a site, a building of another kind, and a free slot as they are', () => {
    const sim = createSim(mapFrom(grass(24)), { villagers: 0, monsters: 0, animals: false });
    applyCommand(sim, palisade(17, 4));
    applyCommand(sim, { kind: 'place', building: Building.Hut, x: 3, y: 3 });
    finishBuilding(sim, slotAt(sim, 3, 3));
    for (const slot of [slotAt(sim, 17, 4), slotAt(sim, 3, 3), 900]) {
      const state = sim.orders.sites.state[slot];
      applyCommand(sim, { kind: 'removeSegment', slot });
      expect(sim.orders.sites.state[slot]).toBe(state);
    }
  });
});

describe('a shambler on a segment as it is finished', () => {
  it('steps off it to the tile beside it on the camp’s side, and its trail starts there', () => {
    const map = mapFrom(grass(32));
    map.stackGood[at(map, 4, 4)] = Good.Log;
    map.stackSize[at(map, 4, 4)] = 2;
    const sim = createSim(map, { villagers: 1, monsters: 0, animals: false });
    const campX = sim.flow.goal % 32;
    const campY = Math.floor(sim.flow.goal / 32);
    const [x, y] = [campX - 3, campY - 6];
    applyCommand(sim, palisade(x, y));
    const slot = slotAt(sim, x, y);
    for (let tick = 0; tick < TICKS_PER_DAY && sim.orders.sites.work[slot]! < 99; tick++) step(sim);
    expect(sim.villagers.task[0]).toBe(BUILD);
    const row = strayOn(sim, x, y);
    const east = sim.flow.walk[at(sim.map, x + 1, y)]!;
    const south = sim.flow.walk[at(sim.map, x, y + 1)]!;
    expect(south).toBeLessThan(east);
    for (let tick = 0; tick < 10 && sim.orders.sites.state[slot] !== SiteState.Built; tick++) step(sim);
    expect(sim.orders.sites.state[slot]).toBe(SiteState.Built);
    expect([Math.floor(sim.monsters.x[row]!), Math.floor(sim.monsters.y[row]!)]).toEqual([x, y + 1]);
    expect(sim.monsters.trail[0]).toBe(at(sim.map, x, y + 1));
  });
});

describe('a villager on a segment as it is finished', () => {
  it('steps off it to the tile beside it on the camp’s side', () => {
    const map = mapFrom(grass(32));
    map.stackGood[at(map, 4, 4)] = Good.Log;
    map.stackSize[at(map, 4, 4)] = 2;
    const sim = createSim(map, { villagers: 2, monsters: 0, animals: false });
    const campY = Math.floor(sim.flow.goal / 32);
    applyCommand(sim, palisade(12, campY - 6));
    const slot = slotAt(sim, 12, campY - 6);
    for (let tick = 0; tick < TICKS_PER_DAY && sim.orders.sites.work[slot]! < 99; tick++) step(sim);
    const builder = sim.villagers.task[0] === BUILD ? 0 : 1;
    expect(sim.villagers.task[builder]).toBe(BUILD);
    const other = 1 - builder;
    for (const xs of [sim.villagers.x, sim.villagers.targetX]) xs[other] = 12.5;
    for (const ys of [sim.villagers.y, sim.villagers.targetY]) ys[other] = campY - 6 + 0.5;
    for (let tick = 0; tick < 10 && sim.orders.sites.state[slot] !== SiteState.Built; tick++) step(sim);
    expect(sim.orders.sites.state[slot]).toBe(SiteState.Built);
    expect([Math.floor(sim.villagers.x[other]!), Math.floor(sim.villagers.y[other]!)]).toEqual([12, campY - 5]);
  });
});

describe('the divide test of a segment', () => {
  /** Whether closing `tile` leaves some tile that a walk from the camp reached unreached, by two plain walks over the whole map. */
  function cutsOff(rows: readonly string[], blocked: (tile: number) => boolean, camp: number, tile: number): boolean {
    const size = rows.length;
    const map = mapFrom(rows);
    const walk = (closed: number) => {
      const seen = new Uint8Array(size * size);
      const queue = [camp];
      seen[camp] = 1;
      while (queue.length > 0) {
        const at = queue.pop()!;
        const x = at % size;
        for (const next of [x > 0 ? at - 1 : -1, x < size - 1 ? at + 1 : -1, at - size, at + size]) {
          if (next < 0 || next >= size * size || seen[next] || next === closed || !walkable(map, next) || blocked(next)) continue;
          seen[next] = 1;
          queue.push(next);
        }
      }
      return seen;
    };
    const before = walk(-1);
    const after = walk(tile);
    return before.some((reached, at) => reached === 1 && at !== tile && after[at] === 0);
  }

  it('refuses exactly the tiles whose closing cuts land off, on maps of scattered water, rock, and sites', () => {
    const size = 14;
    let refused = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const rows = Array.from({ length: size }, (_, y) =>
        Array.from({ length: size }, (_, x) => {
          const draw = hash(seed, x, y) % 100;
          return draw < 18 ? '~' : draw < 26 ? '#' : '.';
        }).join(''),
      );
      const map = mapFrom(rows);
      const camp = at(map, 7, 7);
      map.kinds[camp] = 0;
      const orders = createOrders(map, camp);
      for (let index = 0; index < 6; index++) {
        const tile = hash(seed, 99, index) % (size * size);
        applyOrder(map, orders, { kind: 'palisade', x0: tile % size, y0: Math.floor(tile / size), x1: tile % size, y1: Math.floor(tile / size) });
      }
      for (let tile = 0; tile < size * size; tile++) {
        const x = tile % size;
        const y = Math.floor(tile / size);
        const refusal = siteRefusal(map, orders, Building.Palisade, x, y);
        if (refusal !== null && refusal !== 'divides') continue;
        const expected = cutsOff(rows.map((row, ry) => (ry === 7 ? row.slice(0, 7) + '.' + row.slice(8) : row)), (near) => orders.claims[near] === Claim.Site, camp, tile);
        expect([seed, x, y, refusal === 'divides']).toEqual([seed, x, y, expected]);
        if (expected) refused++;
      }
    }
    expect(refused).toBeGreaterThan(50);
  });
});

const NIGHT_ALONE: Population = { villagers: 0, monsters: 0, animals: false, strayNight: NO_STRAYS };

/**
 * Rock, 40 tiles a side, with a corridor down column 19 from the north edge to
 * a room round the camp at (19, 19), a tile on row 10 for a segment, and a way
 * round that tile: east along row 9 for `round` tiles, two tiles down, and back
 * along row 11. From (19, 2) the walk to the camp across row 10 is 17 tiles,
 * and the way round is `2 * round` tiles longer.
 */
function detour(round: number): string[] {
  return Array.from({ length: 40 }, (_, y) =>
    Array.from({ length: 40 }, (_, x) => {
      const corridor = x === 19 && y >= 1 && y <= 17;
      const room = y >= 18 && y <= 22 && x >= 15 && x <= 25;
      const way = ((y === 9 || y === 11) && x >= 19 && x <= 19 + round) || (y === 10 && x === 19 + round);
      return corridor || room || way ? '.' : '#';
    }).join(''),
  );
}

/** A segment finished on (19, 10) of `detour(round)`, and a stray on (19, 2) at the dusk of day 7. */
function atTheWall(round: number, population: Population = NIGHT_ALONE) {
  const sim = createSim(mapFrom(detour(round)), population);
  expect(sim.camp).toBe(at(sim.map, 19, 19));
  standing(sim, palisade(19, 10));
  sim.tick = duskOf(7);
  return { sim, row: strayOn(sim, 19, 2), slot: slotAt(sim, 19, 10), segment: at(sim.map, 19, 10) };
}

/** Steps until the stray stands on the last tile before the camp's, or the night ends, and returns the tiles it entered and whether it was ever breaking. */
function walkIn(sim: Sim, row: number) {
  const here = () => tileAt(sim.map, sim.monsters.x[row]!, sim.monsters.y[row]!);
  const entered = new Set<number>();
  let broke = false;
  for (let tick = 0; tick < 1000 && sim.monsterFlow.next[here()] !== sim.camp; tick++) {
    step(sim);
    entered.add(here());
    broke ||= sim.monsters.state[row] === MonsterState.Breaking;
  }
  expect(sim.monsterFlow.next[here()]).toBe(sim.camp);
  return { entered, broke };
}

/**
 * Finishes a ring of segments round the box from (x0, y0) to (x1, y1), which
 * shuts the land inside off from the camp. The divide test refuses the segment
 * that would close a ring, so the land inside is water while the ring is
 * ordered, a change the routes are never told of.
 */
function ring(sim: Sim, x0: number, y0: number, x1: number, y1: number): void {
  const inside: number[] = [];
  for (let y = y0 + 1; y < y1; y++) for (let x = x0 + 1; x < x1; x++) inside.push(at(sim.map, x, y));
  const kinds = inside.map((tile) => sim.map.kinds[tile]!);
  for (const tile of inside) sim.map.kinds[tile] = TileKind.Water;
  for (const line of [palisade(x0, y0, x1, y0), palisade(x0, y1, x1, y1), palisade(x0, y0 + 1, x0, y1 - 1), palisade(x1, y0 + 1, x1, y1 - 1)]) {
    expect(applyCommand(sim, line)).toMatchObject({ ok: true, refused: 0 });
  }
  inside.forEach((tile, i) => (sim.map.kinds[tile] = kinds[i]!));
  standing(sim, palisade(x0, y0));
}

describe('a shambler whose way round a segment is long', () => {
  it('walks round by a way 18 tiles longer than the way across the segment, and breaks the segment when the way round is 20 tiles longer', () => {
    const short = atTheWall(9);
    const round = walkIn(short.sim, short.row);
    expect(round.broke).toBe(false);
    expect(round.entered.has(at(short.sim.map, 28, 10))).toBe(true);
    expect(round.entered.has(short.segment)).toBe(false);
    expect(short.sim.orders.sites.health[short.slot]).toBe(40);

    const long = atTheWall(10);
    const through = walkIn(long.sim, long.row);
    expect(through.broke).toBe(true);
    expect(through.entered.has(long.segment)).toBe(true);
    expect(through.entered.has(at(long.sim.map, 29, 10))).toBe(false);
    expect(long.sim.tally.segmentsFallen).toBe(1);
  });

  it('stands before the segment and strikes it 2 every 20 ticks, and the 20th blow fells it 380 ticks after the first, when the shambler walks in', () => {
    const { sim, row, slot, segment } = atTheWall(10);
    let first = -1;
    const health: number[] = [];
    for (let tick = 0; tick < 1000 && sim.orders.sites.state[slot] === SiteState.Built; tick++) {
      step(sim);
      if (first < 0 && sim.monsters.state[row] === MonsterState.Breaking) {
        first = tick;
        expect([sim.monsters.x[row], sim.monsters.y[row]]).toEqual([19.5, 9.5]);
      }
      if (first >= 0) health.push(sim.orders.sites.health[slot]!);
    }
    expect(first).toBeGreaterThan(0);
    expect(health).toEqual(Array.from({ length: 381 }, (_, after) => 38 - 2 * Math.floor(after / 20)));
    expect([sim.orders.sites.state[slot], sim.map.kinds[segment], sim.segments[segment]]).toEqual([SiteState.Site, TileKind.Grass, 0]);
    expect(sim.tally.segmentsFallen).toBe(1);
    expect([sim.monsters.x[row], sim.monsters.y[row]]).toEqual([19.5, 9.5]);
    step(sim);
    expect(sim.monsters.state[row]).toBe(MonsterState.Walking);
    expect(sim.monsters.y[row]).toBeGreaterThan(9.5);
  });

  it('leaves its fallen segment’s tile open in both fields, as fields built fresh on the map are', () => {
    const { sim, slot } = atTheWall(10);
    for (let tick = 0; tick < 1000 && sim.orders.sites.state[slot] === SiteState.Built; tick++) step(sim);
    expect(sim.tally.segmentsFallen).toBe(1);
    const { size } = sim.map;
    const offStep = (flow: FlowField) =>
      Array.from(flow.next.keys()).filter((tile) => {
        const to = flow.next[tile]!;
        if (to === -1 || tile === sim.camp) return false;
        const length = Math.hypot((tile % size) - (to % size), Math.floor(tile / size) - Math.floor(to / size));
        return length > 1.5 || flow.walk[tile] !== flow.walk[to]! + length;
      });
    for (const [flow, fresh] of [[sim.flow, createFlowField(sim.map, sim.camp)], [sim.monsterFlow, createFlowField(sim.map, sim.camp, sim.segments)]] as const) {
      expect(Array.from(flow.walk)).toEqual(Array.from(fresh.walk));
      expect(offStep(flow)).toEqual([]);
    }
  });

  it('leaves the segment it strikes for a settler on its side who comes into sight, and chases him', () => {
    const { sim, row, slot } = atTheWall(10, { ...NIGHT_ALONE, villagers: 1 });
    for (let tick = 0; tick < 1000 && sim.monsters.state[row] !== MonsterState.Breaking; tick++) step(sim);
    for (let tick = 0; tick < 50; tick++) step(sim);
    const health = sim.orders.sites.health[slot]!;
    expect(health).toBeLessThan(40);
    sim.villagers.x[0] = 25.5;
    sim.villagers.y[0] = 9.5;
    for (let tick = 0; tick < 20; tick++) step(sim);
    expect([sim.monsters.state[row], sim.monsters.target[row]]).toEqual([MonsterState.Attacking, 0]);
    expect(sim.monsters.x[row]).toBeGreaterThan(20);
    expect(sim.orders.sites.health[slot]).toBe(health);
  });

  it('turns back at dawn and stands where a segment built on its trail stops it, until daylight kills it', () => {
    const sim = createSim(mapFrom(grass(64)), NIGHT_ALONE);
    sim.tick = duskOf(7);
    const row = strayOn(sim, sim.camp % 64, 4);
    for (let tick = 0; tick < 2000 && !isDawn(sim.tick); tick++) step(sim);
    expect(sim.monsters.y[row]).toBeGreaterThan(20);
    standing(sim, palisade(6, 15, 58, 15));
    const dawn = sim.tick;
    let northmost = Infinity;
    while (sim.monsters.state[row] !== MonsterState.Gone && sim.tick < dawn + 1000) {
      step(sim);
      if (sim.monsters.state[row] !== MonsterState.Gone) northmost = Math.min(northmost, sim.monsters.y[row]!);
    }
    expect(northmost).toBe(16.5);
    expect(sim.tick).toBe(dawn + 451);
  });
});

describe('the side of a shambler', () => {
  /** Open grass, 48 tiles a side, with two rings of segments north east of the camp, each round 3 by 3 tiles that only the monsters reach. */
  function pockets() {
    const sim = createSim(mapFrom(grass(48)), { villagers: 2, monsters: 0, animals: false, strayNight: NO_STRAYS });
    ring(sim, 31, 3, 35, 7);
    ring(sim, 37, 3, 41, 7);
    return sim;
  }
  /** Stands the shambler of row 0 and the settlers where the pairs say, lists the settlers, and lets the shambler pick its victim. */
  function aimFrom(sim: Sim, [x, y]: readonly [number, number], ...settlers: (readonly [number, number])[]): number {
    strayOn(sim, x, y);
    settlers.forEach(([sx, sy], id) => {
      sim.villagers.x[id] = sx + 0.5;
      sim.villagers.y[id] = sy + 0.5;
    });
    gridVillagers(sim);
    aim(sim, 0);
    return sim.monsters.target[0]!;
  }

  it('is the land the settlers reach, shut off from what segments enclose, which the monsters’ field still reaches', () => {
    const sim = pockets();
    const inside = at(sim.map, 33, 5);
    expect([sim.flow.next[inside], sim.monsterFlow.next[inside] === -1]).toEqual([-1, false]);
    expect(aimFrom(sim, [30, 5], [33, 5], [40, 20])).toBe(-1);
    expect(sim.monsters.state[0]).toBe(MonsterState.Walking);
    expect(aimFrom(sim, [30, 5], [33, 5], [30, 8])).toBe(1);
    expect(aimFrom(sim, [30, 5], [30, 8], [33, 5])).toBe(0);
    sim.villagers.x[0] = 33.5;
    sim.villagers.y[0] = 5.5;
    gridVillagers(sim);
    aim(sim, 0);
    expect([sim.monsters.target[0], sim.monsters.state[0]]).toEqual([-1, MonsterState.Walking]);
  });

  it('inside a ring is the land inside it, and neither the land outside nor inside another ring', () => {
    const sim = pockets();
    expect(aimFrom(sim, [34, 5], [32, 4], [40, 20])).toBe(0);
    expect(aimFrom(sim, [34, 5], [38, 5], [36, 5])).toBe(-1);
    expect(aimFrom(sim, [38, 5], [34, 5], [40, 5])).toBe(1);
  });

  it('inside a ring takes in the land beyond a wall of segments inside it once a segment of the wall is taken down', () => {
    const sim = createSim(mapFrom(grass(48)), { villagers: 1, monsters: 0, animals: false, strayNight: NO_STRAYS });
    standing(sim, palisade(34, 4, 34, 6));
    ring(sim, 31, 3, 37, 7);
    expect(aimFrom(sim, [33, 5], [35, 5])).toBe(-1);
    applyCommand(sim, { kind: 'removeSegment', slot: slotAt(sim, 34, 5) });
    expect(sim.flow.next[at(sim.map, 34, 5)]).toBe(-1);
    expect(aimFrom(sim, [33, 5], [35, 5])).toBe(0);
  });
});

describe('the two fields', () => {
  it('take a settler home round a segment that the monsters’ field leads a shambler across', () => {
    const { sim, segment } = atTheWall(10, { ...NIGHT_ALONE, villagers: 1 });
    const before = at(sim.map, 19, 9);
    expect([sim.flow.next[before], sim.monsterFlow.next[before]]).toEqual([at(sim.map, 20, 9), segment]);
    sim.monsters.state[0] = MonsterState.Gone;
    sim.villagers.x[0] = 19.5;
    sim.villagers.y[0] = 3.5;
    const entered = new Set<number>();
    for (let tick = 0; tick < 1000 && tileAt(sim.map, sim.villagers.x[0]!, sim.villagers.y[0]!) !== sim.camp; tick++) {
      step(sim);
      entered.add(tileAt(sim.map, sim.villagers.x[0]!, sim.villagers.y[0]!));
    }
    expect(entered.has(sim.camp)).toBe(true);
    expect(entered.has(at(sim.map, 29, 10))).toBe(true);
    expect(entered.has(segment)).toBe(false);
  });

  it('let a stray come out on land that only the monsters’ field reaches', () => {
    const sim = createSim(mapFrom(grass(96)), NIGHT_ALONE);
    const campX = sim.camp % 96;
    const campY = Math.floor(sim.camp / 96);
    ring(sim, campX + 32, campY - 2, campX + 36, campY + 2);
    const inside = at(sim.map, campX + 34, campY);
    expect(sim.flow.next[inside]).toBe(-1);
    expect(Array.from(sim.monsters.candidates.subarray(0, strayTiles(sim, false)))).toContain(inside);
  });
});
