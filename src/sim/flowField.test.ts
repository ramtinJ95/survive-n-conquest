import { describe, expect, it } from 'vitest';
import { Building } from './buildings';
import { TICKS_PER_DAY } from './calendar';
import { campTile } from './camp';
import { type FlowField, closeFlowTiles, createFlowField, openFlowTile } from './flowField';
import { Good, STACK_LIMIT } from './goods';
import { DIRECTIONS, TileKind, type TileMap, copyMap, crossTo, passable, stepLength, stepTo, walkable } from './map';
import { generateMap } from './mapgen';
import { hash } from './noise';
import { openGround } from './orders';
import { NO_STRAYS, applyCommand, createSim, step } from './sim';
import { at, mapFrom } from './testMaps';

/** Builds a segment on each tile `S` marks, which `mapFrom` does not draw, and returns the map and its segments. */
function withSegments(rows: readonly string[]): { map: TileMap; segments: Uint8Array } {
  const map = mapFrom(rows.map((row) => row.replaceAll('S', '.')));
  const segments = new Uint8Array(map.size * map.size);
  rows.join('').split('').forEach((cell, tile) => {
    if (cell !== 'S') return;
    map.kinds[tile] = TileKind.Built;
    segments[tile] = 1;
  });
  return { map, segments };
}

/**
 * The tiles whose next step is not one the field allows, toward a tile with a
 * shorter walk, at the cost of a step onto that tile: 20 times its length onto
 * a segment, its length onto open land. A step onto a segment across a corner
 * counts as bad too.
 */
function badSteps(map: TileMap, flow: FlowField): number[] {
  const { size } = map;
  const bad: number[] = [];
  for (let tile = 0; tile < size * size; tile++) {
    const to = flow.next[tile]!;
    if (to === -1 || tile === flow.goal) continue;
    let direction = -1;
    for (let d = 0; d < DIRECTIONS; d++) if ((flow.segments === null ? stepTo(map, tile % size, Math.floor(tile / size), d) : crossTo(map, tile % size, Math.floor(tile / size), d, flow.segments)) === to) direction = d;
    const onto = flow.segments?.[to] === 1;
    const cost = direction < 0 ? NaN : stepLength(direction) * (onto ? 20 : 1);
    const consistent = Math.abs(flow.walk[tile]! - (flow.walk[to]! + cost)) < 1e-5;
    if (!(flow.segments === null ? walkable(map, tile) : passable(map, tile, flow.segments)) || !(flow.walk[to]! < flow.walk[tile]!) || !consistent || (onto && direction >= 4)) bad.push(tile);
  }
  return bad;
}

const entrancesOf = (flow: FlowField) => Array.from(flow.entrances.subarray(0, flow.entranceCount)).sort((a, b) => a - b);

describe('a flow field that weighs segments', () => {
  it('costs 20 for a step onto a segment and 1 for the step off it, where a field that segments stop has no walk', () => {
    const { map, segments } = withSegments(['#########', '#########', '#...S...#', '#########', '#########', '#########', '#########', '#########', '#########']);
    const goal = at(map, 1, 2);
    const weighed = createFlowField(map, goal, segments);
    const walks = [1, 2, 3, 4, 5, 6, 7].map((x) => weighed.walk[at(map, x, 2)]!);
    [0, 1, 2, 3, 23, 24, 25].forEach((walk, i) => expect(walks[i]).toBeCloseTo(walk, 5));
    expect(weighed.next[at(map, 5, 2)]).toBe(at(map, 4, 2));
    const stopped = createFlowField(map, goal);
    expect(stopped.walk[at(map, 4, 2)]).toBe(Infinity);
    expect(stopped.walk[at(map, 5, 2)]).toBe(Infinity);
    expect(badSteps(map, weighed)).toEqual([]);
  });

  it('lets no diagonal step pass between two segments that touch at a corner, so the way across steps onto one', () => {
    const { map, segments } = withSegments(['########', '########', '####..##', '###S.###', '###.S###', '##..####', '########', '########']);
    const flow = createFlowField(map, at(map, 2, 5), segments);
    const beyond = at(map, 4, 3);
    expect(flow.walk[at(map, 3, 4)]).toBeCloseTo(2, 9);
    expect(flow.walk[beyond]).toBeCloseTo(2 + 1 + 20, 5);
    expect([at(map, 3, 3), at(map, 4, 4)]).toContain(flow.next[beyond]);
    expect(badSteps(map, flow)).toEqual([]);
  });

  it('keeps the walks of a fresh build while runs of segments finish and fall one tile at a time', () => {
    const map = copyMap(generateMap(7, 128));
    const { size } = map;
    const segments = new Uint8Array(size * size);
    const flow = createFlowField(map, campTile(map), segments);
    const kindBefore = map.kinds.slice();
    const standing: number[] = [];
    const one = new Int32Array(1);
    let longest = 0;
    let crossed = 0;
    for (let i = 0; i < 240; i++) {
      if (standing.length > 0 && hash(17, i, 0) % 3 === 0) {
        const tile = standing.splice(hash(17, i, 1) % standing.length, 1)[0]!;
        map.kinds[tile] = kindBefore[tile]!;
        segments[tile] = 0;
        openFlowTile(map, flow, tile);
      } else {
        const direction = hash(17, i, 2) % DIRECTIONS;
        let x = hash(17, i, 3) % size;
        let y = hash(17, i, 4) % size;
        for (let run = 0; run < 1 + (hash(17, i, 5) % 4); run++) {
          const tile = stepTo(map, x, y, direction);
          if (tile < 0 || tile === flow.goal) break;
          x = tile % size;
          y = Math.floor(tile / size);
          map.kinds[tile] = TileKind.Built;
          segments[tile] = 1;
          standing.push(tile);
          one[0] = tile;
          closeFlowTiles(map, flow, one, 1);
        }
      }
      if (i % 20 !== 19) continue;
      const fresh = createFlowField(map, flow.goal, segments);
      const stopped = createFlowField(map, flow.goal);
      for (let tile = 0; tile < size * size; tile++) {
        if (fresh.walk[tile] === Infinity) expect(flow.walk[tile], `tile ${tile}`).toBe(Infinity);
        else longest = Math.max(longest, Math.abs(flow.walk[tile]! - fresh.walk[tile]!));
        if (fresh.walk[tile]! < stopped.walk[tile]!) crossed++;
      }
      expect(entrancesOf(flow)).toEqual(entrancesOf(fresh));
      expect(badSteps(map, flow)).toEqual([]);
    }
    expect(standing.length).toBeGreaterThan(50);
    expect(longest).toBeLessThan(1e-9);
    expect(crossed).toBeGreaterThan(1000);
    const open = copyMap(map);
    for (const tile of standing) open.kinds[tile] = TileKind.Grass;
    const land = createFlowField(open, flow.goal);
    for (let tile = 0; tile < size * size; tile++) expect(flow.next[tile] !== -1, `tile ${tile}`).toBe(land.next[tile] !== -1);
  });
});

describe("the monsters' field", () => {
  it("holds the settlers' walks and steps on every tile in a game with no palisade, while houses and a hut finish and rock is quarried", () => {
    const map = generateMap(7, 96);
    const stacks = [Good.Log, Good.Log, Good.Log, Good.Log, Good.Log, Good.Stone, Good.Stone];
    for (let y = 40, placed = 0; placed < stacks.length; y++) {
      for (let x = 52; x < 60 && placed < stacks.length; x++) {
        if (!openGround(map, at(map, x, y))) continue;
        map.stackGood[at(map, x, y)] = stacks[placed++]!;
        map.stackSize[at(map, x, y)] = STACK_LIMIT;
      }
    }
    const sim = createSim(map, { villagers: 8, monsters: 0, strayNight: NO_STRAYS });
    const campX = sim.camp % map.size;
    const campY = Math.floor(sim.camp / map.size);
    applyCommand(sim, { kind: 'markArea', order: 'quarry', area: { x0: campX - 25, y0: campY - 25, x1: campX + 25, y1: campY + 25 } });
    for (const [building, x] of [[Building.Hut, campX - 4], [Building.House, campX - 1], [Building.House, campX + 2]] as const) {
      expect(applyCommand(sim, { kind: 'place', building, x, y: campY - 4 })).toMatchObject({ ok: true });
    }
    for (let tick = 0; tick < 2 * TICKS_PER_DAY; tick++) step(sim);
    expect(sim.tally.built).toBe(3);
    expect(sim.tally.quarried).toBeGreaterThan(40);
    expect(Array.from(sim.monsterFlow.next)).toEqual(Array.from(sim.flow.next));
    expect(Array.from(sim.monsterFlow.walk)).toEqual(Array.from(sim.flow.walk));
  });
});
