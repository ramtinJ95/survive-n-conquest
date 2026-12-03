export const DEFAULT_MAP_SIZE = 256;

/** Height of every water surface, in meters. Land heights are measured from it. */
export const WATER_LEVEL = 0;

/**
 * Bare is a spent rock tile: open ground at the height the rock had. Built is a tile of a finished building. Gate is
 * the tile of an open palisade gate, which settlers walk through and monsters strike as a segment.
 */
export const TileKind = { Grass: 0, Water: 1, Forest: 2, Rock: 3, Bare: 4, Built: 5, Gate: 6 } as const;
export type TileKind = (typeof TileKind)[keyof typeof TileKind];

/**
 * A square grid of tiles, one meter each, stored row by row. Tile (x, y) is at
 * index `y * size + x`, and its center is at the map position (x + 0.5, y + 0.5).
 */
export interface TileMap {
  readonly seed: number;
  readonly size: number;
  /** Height of each tile center, in meters. */
  readonly heights: Float32Array;
  /** One `TileKind` for each tile. */
  readonly kinds: Uint8Array;
  /** 1 where a tree stands. Trees stand only on forest tiles. */
  readonly trees: Uint8Array;
  /** The `Good` that each tile's stack holds. */
  readonly stackGood: Uint8Array;
  /** How many units each tile's stack holds, from 0 to `STACK_LIMIT`. */
  readonly stackSize: Uint8Array;
}

/** A map with these heights and kinds, no trees, and no goods. */
export function createTileMap(seed: number, size: number, heights: Float32Array, kinds: Uint8Array): TileMap {
  const tiles = size * size;
  return {
    seed,
    size,
    heights,
    kinds,
    trees: new Uint8Array(tiles),
    stackGood: new Uint8Array(tiles),
    stackSize: new Uint8Array(tiles),
  };
}

export function copyMap(map: TileMap): TileMap {
  return {
    seed: map.seed,
    size: map.size,
    heights: map.heights.slice(),
    kinds: map.kinds.slice(),
    trees: map.trees.slice(),
    stackGood: map.stackGood.slice(),
    stackSize: map.stackSize.slice(),
  };
}

/** Units walk on grass, forest, bare ground, and an open gate's tile, which the palisade fences off for monsters (`unfenced`). Water, rock, and buildings stop them. */
export function walkable(map: TileMap, tile: number): boolean {
  const kind = map.kinds[tile]!;
  // The walkable kinds, grass, forest, bare ground and an open gate, are the even ones. One test keeps this small
  // enough that `stepTo` still inlines in the route planner; four comparisons raised the spring run's p99 by 30%.
  return kind < 7 && (kind & 1) === 0;
}

/** Whether a straight walk from one point to another, in steps of a quarter tile, stays on walkable land and cuts no blocked corner. */
export function clearWalk(map: TileMap, fromX: number, fromY: number, toX: number, toY: number): boolean {
  const steps = Math.ceil(Math.hypot(toX - fromX, toY - fromY) * 4);
  let x = fromX;
  let y = fromY;
  for (let at = 1; at <= steps; at++) {
    const nx = fromX + ((toX - fromX) * at) / steps;
    const ny = fromY + ((toY - fromY) * at) / steps;
    if (!canStep(map, x, y, nx, ny)) return false;
    x = nx;
    y = ny;
  }
  return true;
}

/**
 * Whether a step shorter than a tile may go from one position to another. Like
 * a flow field route, it cuts a corner only when both tiles beside it are walkable.
 */
export function canStep(map: TileMap, fromX: number, fromY: number, toX: number, toY: number): boolean {
  if (!walkable(map, tileAt(map, toX, toY))) return false;
  const turnsCorner = Math.floor(fromX) !== Math.floor(toX) && Math.floor(fromY) !== Math.floor(toY);
  return !turnsCorner || (walkable(map, tileAt(map, toX, fromY)) && walkable(map, tileAt(map, fromX, toY)));
}

/**
 * Whether a tile is walkable and `fence` does not mark it. A fence marks tiles
 * a walker never steps onto or cuts a corner past, though they may be walkable,
 * as a monster never steps onto a palisade gate.
 */
export function unfenced(map: TileMap, tile: number, fence: Uint8Array): boolean {
  return walkable(map, tile) && fence[tile] !== 1;
}

/** `clearWalk` for a walker that `fence` stops, by `canStepFenced`. */
export function clearWalkFenced(map: TileMap, fence: Uint8Array, fromX: number, fromY: number, toX: number, toY: number): boolean {
  const steps = Math.ceil(Math.hypot(toX - fromX, toY - fromY) * 4);
  let x = fromX;
  let y = fromY;
  for (let at = 1; at <= steps; at++) {
    const nx = fromX + ((toX - fromX) * at) / steps;
    const ny = fromY + ((toY - fromY) * at) / steps;
    if (!canStepFenced(map, fence, x, y, nx, ny)) return false;
    x = nx;
    y = ny;
  }
  return true;
}

/** `canStep` for a walker that `fence` stops: it steps onto no fenced tile and cuts no corner past one. */
export function canStepFenced(map: TileMap, fence: Uint8Array, fromX: number, fromY: number, toX: number, toY: number): boolean {
  if (!unfenced(map, tileAt(map, toX, toY), fence)) return false;
  const turnsCorner = Math.floor(fromX) !== Math.floor(toX) && Math.floor(fromY) !== Math.floor(toY);
  return !turnsCorner || (unfenced(map, tileAt(map, toX, fromY), fence) && unfenced(map, tileAt(map, fromX, toY), fence));
}

/** The eight directions of a step, the four sides first. */
export const DIRECTIONS = 8;
const STEP_X = Int8Array.of(1, -1, 0, 0, 1, 1, -1, -1);
const STEP_Y = Int8Array.of(0, 0, 1, -1, 1, -1, 1, -1);

/**
 * The walkable tile one step from tile (x, y) in `direction`, or -1. A step goes
 * to one of the eight neighbors and cuts a corner only when both tiles beside it
 * are walkable.
 */
export function stepTo(map: TileMap, x: number, y: number, direction: number): number {
  const { size } = map;
  const nx = x + STEP_X[direction]!;
  const ny = y + STEP_Y[direction]!;
  if (nx < 0 || ny < 0 || nx >= size || ny >= size) return -1;
  const neighbor = ny * size + nx;
  if (!walkable(map, neighbor)) return -1;
  if (direction >= 4 && !(walkable(map, y * size + nx) && walkable(map, ny * size + x))) return -1;
  return neighbor;
}

/** Whether a walker on `tile` may step to `to`, one of its eight neighbors, as `stepTo` allows. */
export function stepAllowed(map: TileMap, tile: number, to: number): boolean {
  if (!walkable(map, tile) || !walkable(map, to)) return false;
  const x = tile % map.size;
  const toX = to % map.size;
  if (x === toX || tile - x === to - toX) return true;
  return walkable(map, tile - x + toX) && walkable(map, to - toX + x);
}

/** `stepAllowed` for a walker that `fence` stops. */
export function stepAllowedFenced(map: TileMap, tile: number, to: number, fence: Uint8Array): boolean {
  if (!unfenced(map, tile, fence) || !unfenced(map, to, fence)) return false;
  const x = tile % map.size;
  const toX = to % map.size;
  if (x === toX || tile - x === to - toX) return true;
  return unfenced(map, tile - x + toX, fence) && unfenced(map, to - toX + x, fence);
}

/**
 * Whether a walker may step onto a tile: walkable land, or a tile that
 * `crossable` marks, which it crosses though it may not be walkable, as the
 * monsters cross a palisade segment or gate. A crossable tile still blocks a
 * corner, walkable or not, so an open gate never opens a corner to them.
 */
export function passable(map: TileMap, tile: number, crossable: Uint8Array): boolean {
  return walkable(map, tile) || crossable[tile] === 1;
}

/**
 * `stepTo` for a walker that may also step onto the tiles `crossable` marks. It
 * is its own function, not a parameter of `stepTo`, because the route planner's
 * search calls `stepTo` for every step it weighs, and a wider `stepTo` stopped
 * inlining there.
 */
export function crossTo(map: TileMap, x: number, y: number, direction: number, crossable: Uint8Array): number {
  const { size } = map;
  const nx = x + STEP_X[direction]!;
  const ny = y + STEP_Y[direction]!;
  if (nx < 0 || ny < 0 || nx >= size || ny >= size) return -1;
  const neighbor = ny * size + nx;
  if (!passable(map, neighbor, crossable)) return -1;
  if (direction >= 4 && !(unfenced(map, y * size + nx, crossable) && unfenced(map, ny * size + x, crossable))) return -1;
  return neighbor;
}

/** `stepAllowed` for a walker that may also step onto the tiles `crossable` marks. */
export function crossAllowed(map: TileMap, tile: number, to: number, crossable: Uint8Array): boolean {
  if (!passable(map, tile, crossable) || !passable(map, to, crossable)) return false;
  const x = tile % map.size;
  const toX = to % map.size;
  if (x === toX || tile - x === to - toX) return true;
  return unfenced(map, tile - x + toX, crossable) && unfenced(map, to - toX + x, crossable);
}

/** The length of a step in `direction`, in tiles. */
export function stepLength(direction: number): number {
  return direction < 4 ? 1 : Math.SQRT2;
}

/** The tile one side step from tile (x, y) in `direction`, from 0 to 3, or -1 off the map. Walkable or not. */
export function sideOf(size: number, x: number, y: number, direction: number): number {
  const nx = x + STEP_X[direction]!;
  const ny = y + STEP_Y[direction]!;
  return nx < 0 || ny < 0 || nx >= size || ny >= size ? -1 : ny * size + nx;
}

/** The index of the tile under a map position inside the map. */
export function tileAt(map: TileMap, x: number, y: number): number {
  return Math.floor(y) * map.size + Math.floor(x);
}

/** Ground height at a map position in tiles. Positions outside the map take the nearest edge. */
export function heightAt(map: TileMap, x: number, y: number): number {
  const { size, heights } = map;
  const cx = Math.min(Math.max(x - 0.5, 0), size - 1);
  const cy = Math.min(Math.max(y - 0.5, 0), size - 1);
  const x0 = Math.min(Math.floor(cx), size - 2);
  const y0 = Math.min(Math.floor(cy), size - 2);
  const fx = cx - x0;
  const fy = cy - y0;
  const i = y0 * size + x0;
  const top = heights[i]! + (heights[i + 1]! - heights[i]!) * fx;
  const bottom = heights[i + size]! + (heights[i + size + 1]! - heights[i + size]!) * fx;
  return top + (bottom - top) * fy;
}
