import { DIRECTIONS, type TileMap, crossAllowed, crossTo, passable, stepAllowed, stepLength, stepTo, walkable } from './map';
import { type TileHeap, createTileHeap, popTile, pushTile } from './tileHeap';

/** Monsters enter on walkable tiles this close to the map edge. */
export const ENTRY_BAND = 4;
/** In a field that weighs segments, a step onto a palisade segment costs this many times a step onto open land. */
export const SEGMENT_WALK = 20;
/**
 * Taken off each step onto a segment, so that a way through a segment that costs
 * as much as the way round is the cheaper one, as the brief's "a tie included"
 * asks. It lies far above the rounding of a walk's sum and far below the
 * smallest difference between two walks of a map.
 */
const SEGMENT_TIE = 1e-6;

/**
 * Shortest walks over land from every tile to one goal tile, for any number of
 * walkers. The field changes in place when a tile opens or closes, and nothing
 * allocates after `createFlowField`.
 */
export interface FlowField {
  readonly goal: number;
  /** For each tile, the next tile on its shortest walk to the goal. The goal holds itself, and a tile with no walk holds -1. */
  readonly next: Int32Array;
  /** For each tile, the length of its shortest walk to the goal in tiles, or Infinity when it has none. */
  readonly walk: Float64Array;
  /** The first `entranceCount` entries are the walkable tiles within `ENTRY_BAND` of the map edge that have a walk to the goal. */
  readonly entrances: Int32Array;
  entranceCount: number;
  /**
   * 1 on each palisade segment, which a field that weighs segments crosses at
   * `SEGMENT_WALK` times the cost of a step onto open land, or null in a field
   * that segments stop. In either a segment blocks a corner.
   */
  readonly segments: Uint8Array | null;
  /** How many times the field changed, so that what is worked out from it knows when to work it out again. */
  changes: number;
  /**
   * The first `gainedCount` are the tiles that gained a walk to the goal since
   * whoever reads them last set `gainedCount` to 0. A rebuild lists every tile
   * that has a walk.
   */
  readonly gained: Int32Array;
  gainedCount: number;
  /** The first `lostCount` are the tiles that lost their walk to the goal since whoever reads them last set `lostCount` to 0. */
  readonly lost: Int32Array;
  lostCount: number;
  readonly heap: TileHeap;
  /** Scratch for `closeFlowTiles`: the tiles whose walks it searches again. */
  readonly stale: Int32Array;
}

export function inEntryBand(size: number, tile: number): boolean {
  const x = tile % size;
  const y = Math.floor(tile / size);
  return Math.min(x, y, size - 1 - x, size - 1 - y) < ENTRY_BAND;
}

function entryBandTiles(size: number): number {
  const inner = Math.max(size - 2 * ENTRY_BAND, 0);
  return size * size - inner * inner;
}

/** Settles every queued tile and spreads shorter walks from it, as Dijkstra's search does. */
function spread(map: TileMap, flow: FlowField): void {
  const { size } = map;
  const { walk, next, heap, entrances, gained, segments } = flow;
  while (heap.size > 0) {
    const tile = popTile(heap);
    const x = tile % size;
    const y = (tile - x) / size;
    const here = walk[tile]!;
    const segment = segments !== null && segments[tile] === 1;
    for (let direction = 0; direction < DIRECTIONS; direction++) {
      const neighbor = segments === null ? stepTo(map, x, y, direction) : crossTo(map, x, y, direction, segments);
      if (neighbor < 0) continue;
      const through = segment ? here + stepLength(direction) * SEGMENT_WALK - SEGMENT_TIE : here + stepLength(direction);
      const before = walk[neighbor]!;
      if (through >= before) continue;
      if (before === Infinity) {
        gained[flow.gainedCount++] = neighbor;
        if (inEntryBand(size, neighbor)) entrances[flow.entranceCount++] = neighbor;
      }
      walk[neighbor] = through;
      next[neighbor] = tile;
      pushTile(heap, neighbor, through);
    }
  }
}

/** Builds the whole field again in place, as a tile that stops walkers needs. */
export function rebuildFlowField(map: TileMap, flow: FlowField): void {
  const { goal, walk, next, entrances } = flow;
  flow.changes += 1;
  walk.fill(Infinity);
  next.fill(-1);
  flow.entranceCount = 0;
  flow.gainedCount = 0;
  walk[goal] = 0;
  next[goal] = goal;
  flow.gained[flow.gainedCount++] = goal;
  if (inEntryBand(map.size, goal)) entrances[flow.entranceCount++] = goal;
  pushTile(flow.heap, goal, 0);
  spread(map, flow);
}

/** Builds the flow field to one goal tile, such as the camp, that weighs the `segments` it is given or that segments stop. */
export function createFlowField(map: TileMap, goal: number, segments: Uint8Array | null = null): FlowField {
  const tiles = map.size * map.size;
  const flow: FlowField = {
    goal,
    next: new Int32Array(tiles),
    walk: new Float64Array(tiles),
    entrances: new Int32Array(entryBandTiles(map.size)),
    entranceCount: 0,
    segments,
    changes: 0,
    gained: new Int32Array(tiles),
    gainedCount: 0,
    lost: new Int32Array(tiles),
    lostCount: 0,
    heap: createTileHeap(tiles),
    stale: new Int32Array(tiles),
  };
  rebuildFlowField(map, flow);
  flow.gainedCount = 0;
  return flow;
}

/**
 * Brings the field up to date after `tile` turned walkable, its kind and
 * segments already set. Only walks can grow shorter, so the search restarts
 * from the tiles around it with the walks they have. The 3x3 around the tile is
 * queued, not only the tile, because its side neighbors gain diagonal steps
 * past it. In a field that weighs segments, a segment that opened kept its
 * walk, and queuing it spreads the cheaper steps onto it.
 */
export function openFlowTile(map: TileMap, flow: FlowField, tile: number): void {
  const { size } = map;
  const x = tile % size;
  const y = (tile - x) / size;
  flow.changes += 1;
  for (let ny = Math.max(y - 1, 0); ny <= Math.min(y + 1, size - 1); ny++) {
    for (let nx = Math.max(x - 1, 0); nx <= Math.min(x + 1, size - 1); nx++) {
      const neighbor = ny * size + nx;
      const walk = flow.walk[neighbor]!;
      if (walk !== Infinity) pushTile(flow.heap, neighbor, walk);
    }
  }
  spread(map, flow);
}

/**
 * Brings the field up to date after `count` tiles of `tiles` stopped walkers,
 * or, in a field that weighs segments, became segments, whose kinds and
 * segments are already set. Only a walk whose route stepped onto them, or cut
 * a corner they now block, can grow longer, so only those tiles search again,
 * from the walks around them that still stand. A tile that finds no walk is
 * listed in `lost`, and a tile that finds a longer one is not a gain.
 */
export function closeFlowTiles(map: TileMap, flow: FlowField, tiles: Int32Array, count: number): void {
  const { size } = map;
  const { walk, next, stale, entrances, segments } = flow;
  flow.changes += 1;
  let staleCount = 0;
  for (let i = 0; i < count; i++) {
    const tile = tiles[i]!;
    const x = tile % size;
    const y = (tile - x) / size;
    for (let ny = Math.max(y - 1, 0); ny <= Math.min(y + 1, size - 1); ny++) {
      for (let nx = Math.max(x - 1, 0); nx <= Math.min(x + 1, size - 1); nx++) {
        const near = ny * size + nx;
        if (next[near] === -1 || near === flow.goal || (next[near] !== tile && (segments === null ? stepAllowed(map, near, next[near]!) : crossAllowed(map, near, next[near]!, segments)))) continue;
        walk[near] = Infinity;
        next[near] = -1;
        stale[staleCount++] = near;
      }
    }
  }
  // Every tile whose route led through a stale tile is stale too. Clearing `next` as a tile joins keeps it from joining twice.
  for (let head = 0; head < staleCount; head++) {
    const tile = stale[head]!;
    const x = tile % size;
    const y = (tile - x) / size;
    for (let ny = Math.max(y - 1, 0); ny <= Math.min(y + 1, size - 1); ny++) {
      for (let nx = Math.max(x - 1, 0); nx <= Math.min(x + 1, size - 1); nx++) {
        const near = ny * size + nx;
        if (next[near] !== tile) continue;
        walk[near] = Infinity;
        next[near] = -1;
        stale[staleCount++] = near;
      }
    }
  }
  let kept = 0;
  for (let i = 0; i < flow.entranceCount; i++) {
    const entrance = entrances[i]!;
    if (walk[entrance] !== Infinity) entrances[kept++] = entrance;
  }
  flow.entranceCount = kept;
  for (let i = 0; i < staleCount; i++) {
    const tile = stale[i]!;
    if (segments === null ? !walkable(map, tile) : !passable(map, tile, segments)) continue;
    const x = tile % size;
    const y = (tile - x) / size;
    for (let ny = Math.max(y - 1, 0); ny <= Math.min(y + 1, size - 1); ny++) {
      for (let nx = Math.max(x - 1, 0); nx <= Math.min(x + 1, size - 1); nx++) {
        const near = ny * size + nx;
        if (walk[near] !== Infinity) pushTile(flow.heap, near, walk[near]!);
      }
    }
  }
  const gained = flow.gainedCount;
  spread(map, flow);
  flow.gainedCount = gained;
  for (let i = 0; i < staleCount; i++) {
    const tile = stale[i]!;
    if (walk[tile] === Infinity) flow.lost[flow.lostCount++] = tile;
  }
}
