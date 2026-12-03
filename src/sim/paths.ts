import type { FlowField } from './flowField';
import { DIRECTIONS, type TileMap, stepLength, stepTo, tileAt, walkable } from './map';
import type { Sim } from './sim';
import { type TileHeap, clearHeap, createTileHeap, popTile, pushTile } from './tileHeap';

/** A villager keeps this many tiles of its route. A longer route is planned again from its last kept tile. */
export const MAX_PATH = 256;

/** Scratch for `findPath`, so a search allocates nothing. Not part of the simulation's state. */
export interface PathSearch {
  /** Walk length from the start of the search, valid where `reached` holds the current search. */
  readonly walked: Float64Array;
  /** The tile each tile was reached from, back toward the start. */
  readonly parent: Int32Array;
  /** The search in which each tile was last reached, and last settled. */
  readonly reached: Uint32Array;
  readonly settled: Uint32Array;
  readonly heap: TileHeap;
  searches: number;
  /** A walk of 0 on every tile: the landmark of a search toward a tile that the landmark's own field does not reach. */
  readonly noLandmark: Float64Array;
}

export function createPathSearch(tiles: number): PathSearch {
  return {
    walked: new Float64Array(tiles),
    parent: new Int32Array(tiles),
    reached: new Uint32Array(tiles),
    settled: new Uint32Array(tiles),
    heap: createTileHeap(tiles),
    searches: 0,
    noLandmark: new Float64Array(tiles),
  };
}

/**
 * Equal keys go to the tile walked farther, so the search runs along one of many
 * equally short routes instead of widening across all of them. Walk lengths are
 * sums of 1 and √2 that differ by far more than this times a walk, so it never
 * orders unequal keys.
 */
const TIE_BREAK = 1e-9;

/** The shortest walk between two tiles over open land, where a diagonal step is √2 long. */
function octile(dx: number, dy: number): number {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  return Math.max(ax, ay) + (Math.SQRT2 - 1) * Math.min(ax, ay);
}

/**
 * Searches for a shortest walk from `from` to `to` over the steps that units
 * take, by A*. When it returns true, following `parent` from `to` walks back to
 * `from`, where the parent is -1.
 *
 * The walks of a flow field to any goal guide the search as a landmark: no walk
 * between two tiles is shorter than the gap between their walks to the goal.
 * The camp's field guides it almost straight along a route that leaves the camp.
 * The landmark is a field that the same steps make, which segments stop, so a
 * walk to its goal joins every tile it reaches: no walk leads from one of them
 * to a walkable tile it does not reach, nor back, and the search ends at once.
 * Toward a tile it does not reach, it guides nothing, and the search takes a
 * walk of 0 everywhere as its landmark.
 */
export function findPath(map: TileMap, landmark: FlowField, search: PathSearch, from: number, to: number): boolean {
  const { size } = map;
  const { walked, parent, reached, settled, heap } = search;
  const fromJoined = landmark.walk[from] !== Infinity;
  const toJoined = landmark.walk[to] !== Infinity;
  if (fromJoined !== toJoined && walkable(map, fromJoined ? to : from)) return false;
  const landmarkWalk = toJoined ? landmark.walk : search.noLandmark;
  const current = ++search.searches;
  const toX = to % size;
  const toY = (to - toX) / size;
  const toWalk = landmarkWalk[to]!;
  walked[from] = 0;
  parent[from] = -1;
  reached[from] = current;
  pushTile(heap, from, octile((from % size) - toX, Math.floor(from / size) - toY));
  while (heap.size > 0) {
    const tile = popTile(heap);
    if (tile === to) {
      clearHeap(heap);
      return true;
    }
    settled[tile] = current;
    const x = tile % size;
    const y = (tile - x) / size;
    const here = walked[tile]!;
    for (let direction = 0; direction < DIRECTIONS; direction++) {
      const neighbor = stepTo(map, x, y, direction);
      if (neighbor < 0 || settled[neighbor] === current) continue;
      const through = here + stepLength(direction);
      if (reached[neighbor] === current && through >= walked[neighbor]!) continue;
      reached[neighbor] = current;
      walked[neighbor] = through;
      parent[neighbor] = tile;
      const nx = neighbor % size;
      const guess = Math.max(octile(nx - toX, (neighbor - nx) / size - toY), Math.abs(landmarkWalk[neighbor]! - toWalk));
      pushTile(heap, neighbor, through + guess - TIE_BREAK * through);
    }
  }
  return false;
}

/** Whether a posted man may stand on `tile`: no palisade gate, or `own`, his tile of the line, or `end`, the tile the search ends on. */
const offGate = (segments: Uint8Array, tile: number, own: number, end: number) => segments[tile] !== 1 || tile === own || tile === end;

/**
 * `findPath` for a posted man, who never steps onto a palisade gate nor cuts a
 * corner past one, but for `own`, his tile of the line, and `to`, the tile he
 * stands on. It is its own function so that `findPath`'s loop stays as small
 * as it is, where `stepTo` inlines. The landmark still guides it, because a
 * walk that keeps off the gates is never shorter than one that does not.
 */
export function findPathOffGates(map: TileMap, landmark: FlowField, search: PathSearch, segments: Uint8Array, from: number, to: number, own: number): boolean {
  const { size } = map;
  const { walked, parent, reached, settled, heap } = search;
  const fromJoined = landmark.walk[from] !== Infinity;
  const toJoined = landmark.walk[to] !== Infinity;
  if (fromJoined !== toJoined && walkable(map, fromJoined ? to : from)) return false;
  const landmarkWalk = toJoined ? landmark.walk : search.noLandmark;
  const current = ++search.searches;
  const toX = to % size;
  const toY = (to - toX) / size;
  const toWalk = landmarkWalk[to]!;
  walked[from] = 0;
  parent[from] = -1;
  reached[from] = current;
  pushTile(heap, from, octile((from % size) - toX, Math.floor(from / size) - toY));
  while (heap.size > 0) {
    const tile = popTile(heap);
    if (tile === to) {
      clearHeap(heap);
      return true;
    }
    settled[tile] = current;
    const x = tile % size;
    const y = (tile - x) / size;
    const here = walked[tile]!;
    for (let direction = 0; direction < DIRECTIONS; direction++) {
      const neighbor = stepTo(map, x, y, direction);
      if (neighbor < 0 || settled[neighbor] === current || !offGate(segments, neighbor, own, to)) continue;
      const nx = neighbor % size;
      if (direction >= 4 && !(offGate(segments, y * size + nx, own, to) && offGate(segments, neighbor - nx + x, own, to))) continue;
      const through = here + stepLength(direction);
      if (reached[neighbor] === current && through >= walked[neighbor]!) continue;
      reached[neighbor] = current;
      walked[neighbor] = through;
      parent[neighbor] = tile;
      const guess = Math.max(octile(nx - toX, (neighbor - nx) / size - toY), Math.abs(landmarkWalk[neighbor]! - toWalk));
      pushTile(heap, neighbor, through + guess - TIE_BREAK * through);
    }
  }
  return false;
}

/**
 * Plans the villager's route from where it stands to the center of tile `to`
 * and keeps up to `MAX_PATH` tiles of it. The first is the villager's own tile.
 * Returns false when no walk reaches `to`.
 */
export function planPath(sim: Sim, id: number, to: number): boolean {
  const here = tileAt(sim.map, sim.villagers.x[id]!, sim.villagers.y[id]!);
  // Searching from the far end leaves parents that read forward from the villager's tile.
  return findPath(sim.map, sim.flow, sim.pathSearch, to, here) && keepRoute(sim, id, here);
}

/** `planPath` for a posted man, whose tile of the line is `own`, on a route that keeps off every other gate, by `findPathOffGates`. */
export function planPathOffGates(sim: Sim, id: number, to: number, own: number): boolean {
  const here = tileAt(sim.map, sim.villagers.x[id]!, sim.villagers.y[id]!);
  return findPathOffGates(sim.map, sim.flow, sim.pathSearch, sim.segments, to, here, own) && keepRoute(sim, id, here);
}

/** Keeps up to `MAX_PATH` tiles of the route the last search found, from `here`, the villager's tile, on. */
function keepRoute(sim: Sim, id: number, here: number): boolean {
  const { villagers, pathSearch } = sim;
  const { path } = villagers;
  const row = id * MAX_PATH;
  let length = 0;
  for (let tile = here; tile !== -1 && length < MAX_PATH; tile = pathSearch.parent[tile]!) path[row + length++] = tile;
  villagers.pathLength[id] = length;
  villagers.pathCursor[id] = 0;
  return true;
}

/** Ends the villager's route at the point it stands on, so it is at work on its own tile without a step to the tile's middle. */
export function stopWhereItStands(sim: Sim, id: number): void {
  const { map, villagers } = sim;
  const here = tileAt(map, villagers.x[id]!, villagers.y[id]!);
  villagers.path[id * MAX_PATH] = here;
  villagers.pathLength[id] = 1;
  villagers.pathCursor[id] = 1;
  villagers.workTile[id] = here;
}
