import { blowRange, blowReaches, onTheHunt, villagerBlow } from './combat';
import { CELL, firstCell, lastCell } from './grid';
import { DIRECTIONS, stepLength, stepTo, walkable } from './map';
import { MAX_MONSTERS } from './monsters';
import { type Orders, SiteSwitch, switchedOn, wantsOpen } from './orders';
import type { Sim } from './sim';
import { NO_TASK, VillagerState } from './villagerState';

/** The places of a squad. */
export const SQUAD_MEN = 6;
/** The rows of the squad table. A man who finds no free row joins no squad and serves as stage 7's levy does. */
export const MAX_SQUADS = 512;
/** A posted squad fights on the tiles within this much walk of any tile of its line. */
export const SQUAD_GROUND = 4;
/** A tile of a line lies at most this many tiles from the chosen tile, on both axes. */
export const LINE_REACH = 6;
/** An opening of the palisade is up to this many walkable tiles between two palisade tiles in a row, a column or a diagonal. */
export const GAP_WIDTH = 3;
/**
 * The side of the square box, centered on a place's tile of the line, that
 * holds the ground round it. A tile within `SQUAD_GROUND` of walk of a tile of
 * the line lies within `SQUAD_GROUND` of it on both axes, so the boxes of a
 * line hold all of its ground, wherever its tiles lie.
 */
const PLACE_BOX = 2 * SQUAD_GROUND + 1;
/** The entries of the boxes of a squad's places: `PLACE_BOX` by `PLACE_BOX` for each place, in place order, row by row. */
const SQUAD_BOXES = SQUAD_MEN * PLACE_BOX * PLACE_BOX;

/** What a row of the squad table holds. Stage 8.5 adds the guard. */
export const SquadKind = { Free: 0, Levy: 1 } as const;
export type SquadKind = (typeof SquadKind)[keyof typeof SquadKind];

/** Where a squad is posted: at a gate, at a gap, at a section of the palisade, on open ground, or nowhere. */
export const PostKind = { None: 0, Gate: 1, Gap: 2, Section: 3, Ground: 4 } as const;
export type PostKind = (typeof PostKind)[keyof typeof PostKind];

/** What `postSquad` and `unpostSquad` did: the post, `PostKind.None` once off it, and how many men got a tile of the line. */
export interface PostOutcome {
  readonly ok: true;
  readonly order: 'post';
  readonly post: PostKind;
  readonly tiles: number;
}

/** What `layLine` reads: the land, the palisade, its gates, and the camp's tile. */
export type LineSite = Pick<Sim, 'map' | 'segments' | 'orders' | 'camp'>;

/** The side of the window of tiles that a line's walk along the palisade looks at, centered on the chosen tile. */
const WINDOW = 2 * (LINE_REACH + 1) + 1;

/** Scratch for `layLine`, which writes the post it found into `post`. Not part of the simulation's state. */
export interface LineScratch {
  post: PostKind;
  /** The palisade and opening tiles of the walk, in the order the line takes them. */
  readonly order: Int32Array;
  /** `stamp` on each tile of the window that the walk reached. */
  readonly seen: Int32Array;
  stamp: number;
}

export function createLineScratch(): LineScratch {
  return { post: PostKind.None, order: new Int32Array(WINDOW * WINDOW), seen: new Int32Array(WINDOW * WINDOW), stamp: 0 };
}

/**
 * The squads. Row `r` of each column belongs to squad `r`, and place `p` of
 * squad `r` is entry `r * SQUAD_MEN + p` of `men` and `tiles`. A place is
 * empty while its man is -1: it was never filled, or its man died or left.
 */
export interface Squads {
  /** One `SquadKind` for each row. */
  readonly kind: Uint8Array;
  /** The squad's number among the levy's squads of this bell, from 1, for the panel's name. */
  readonly number: Uint16Array;
  readonly men: Int32Array;
  /** The tile of the line each place holds, or -1. A dead man's tile stays his place's. */
  readonly tiles: Int32Array;
  /** One `PostKind` for each row. */
  readonly post: Uint8Array;
  /** The tile the player chose for the post, from which a joiner's tile is laid by the same rule, or -1. */
  readonly chosen: Int32Array;
  /** For each map tile, the squad whose line holds it, or -1. */
  readonly holder: Int32Array;
  /** `SQUAD_BOXES` entries for each row: 1 on each tile of the squad's ground, in the box `slotOf` gives it. */
  readonly ground: Uint8Array;
  /** The settlers' field's `changes` when each squad's ground was laid, or -1 when it must be laid again. */
  readonly groundChanges: Int32Array;
  /** The levy's squads formed since the bell. */
  levyCount: number;
  readonly line: LineScratch;
  /** Scratch for a joiner's tile. */
  readonly laid: Int32Array;
  /** Scratch for the ground's walk over the boxes of a squad's places: the shortest walk to each tile, the tiles to look from, and 1 on those queued. */
  readonly walk: Float64Array;
  readonly queue: Int32Array;
  readonly queued: Uint8Array;
  /**
   * Scratch for `squadFoe`: the hunting shamblers on the ground of squad
   * `foesOf`, the first `foeCount` entries of `foes`, as build `foesBuild` of
   * the shambler grid lists them. `foesOf` is -1 when no list holds.
   */
  readonly foes: Int32Array;
  foeCount: number;
  foesOf: number;
  foesBuild: number;
}

export function createSquads(tiles: number): Squads {
  return {
    kind: new Uint8Array(MAX_SQUADS),
    number: new Uint16Array(MAX_SQUADS),
    men: new Int32Array(MAX_SQUADS * SQUAD_MEN).fill(-1),
    tiles: new Int32Array(MAX_SQUADS * SQUAD_MEN).fill(-1),
    post: new Uint8Array(MAX_SQUADS),
    chosen: new Int32Array(MAX_SQUADS).fill(-1),
    holder: new Int32Array(tiles).fill(-1),
    ground: new Uint8Array(MAX_SQUADS * SQUAD_BOXES),
    groundChanges: new Int32Array(MAX_SQUADS).fill(-1),
    levyCount: 0,
    line: createLineScratch(),
    laid: new Int32Array(SQUAD_MEN),
    walk: new Float64Array(SQUAD_BOXES),
    queue: new Int32Array(SQUAD_BOXES),
    queued: new Uint8Array(SQUAD_BOXES),
    foes: new Int32Array(MAX_MONSTERS),
    foeCount: 0,
    foesOf: -1,
    foesBuild: -1,
  };
}

/** Row, column, the diagonal down to the right, and the diagonal up to the right: the step along each axis of a run. */
const AXIS_X = Int8Array.of(1, 0, 1, 1);
const AXIS_Y = Int8Array.of(0, 1, 1, -1);
/** The step to the two sides of a run along each axis: above and below a row, left and right of a column or a diagonal. */
const SIDE_X = Int8Array.of(0, 1, 1, 1);
const SIDE_Y = Int8Array.of(1, 0, 0, 0);

const onMap = (size: number, x: number, y: number) => x >= 0 && y >= 0 && x < size && y < size;

/** Whether a finished palisade segment or gate stands on tile (x, y), which may lie off the map. */
function palisadeAt(at: LineSite, x: number, y: number): boolean {
  const { size } = at.map;
  return onMap(size, x, y) && at.segments[y * size + x] === 1;
}

function gateOn(orders: Orders, segments: Uint8Array, tile: number): boolean {
  return segments[tile] === 1 && switchedOn(orders, orders.siteOf[tile]!, SiteSwitch.Gate);
}

/** How many steps from (x, y) along (dx, dy), over walkable tiles with no segment, a palisade tile lies, up to `GAP_WIDTH`, or 0. */
function palisadeAlong(at: LineSite, x: number, y: number, dx: number, dy: number): number {
  const { map, segments } = at;
  for (let step = 1; step <= GAP_WIDTH; step++) {
    const nx = x + dx * step;
    const ny = y + dy * step;
    if (!onMap(map.size, nx, ny)) return 0;
    const tile = ny * map.size + nx;
    if (segments[tile] === 1) return step;
    if (!walkable(map, tile)) return 0;
  }
  return 0;
}

/** The axes along which a palisade tile (x, y) touches another palisade tile, one bit each in the order of `AXIS_X`. */
function runsOf(at: LineSite, x: number, y: number): number {
  let runs = 0;
  for (let axis = 0; axis < 4; axis++) {
    if (palisadeAt(at, x + AXIS_X[axis]!, y + AXIS_Y[axis]!) || palisadeAt(at, x - AXIS_X[axis]!, y - AXIS_Y[axis]!)) runs |= 1 << axis;
  }
  return runs;
}

/**
 * Whether tile (x, y) is an opening: a walkable tile with no segment that lies
 * between two palisade tiles at most `GAP_WIDTH + 1` apart in a row, a column
 * or a diagonal, with only such tiles between them, where that axis is a run
 * of one of the two, or one of them stands in no run. The run is what tells a
 * gap from the inside of a corner, whose tiles lie between its two arms on a
 * diagonal that neither arm runs along.
 */
function openingAt(at: LineSite, x: number, y: number): boolean {
  const { map, segments } = at;
  if (!onMap(map.size, x, y)) return false;
  const tile = y * map.size + x;
  if (segments[tile] === 1 || !walkable(map, tile)) return false;
  for (let axis = 0; axis < 4; axis++) {
    const ahead = palisadeAlong(at, x, y, AXIS_X[axis]!, AXIS_Y[axis]!);
    if (ahead === 0) continue;
    const behind = palisadeAlong(at, x, y, -AXIS_X[axis]!, -AXIS_Y[axis]!);
    if (behind === 0 || ahead + behind > GAP_WIDTH + 1) continue;
    const runsAhead = runsOf(at, x + AXIS_X[axis]! * ahead, y + AXIS_Y[axis]! * ahead);
    const runsBehind = runsOf(at, x - AXIS_X[axis]! * behind, y - AXIS_Y[axis]! * behind);
    if (((runsAhead | runsBehind) & (1 << axis)) !== 0 || runsAhead === 0 || runsBehind === 0) return true;
  }
  return false;
}

const partOfPalisade = (at: LineSite, x: number, y: number) => palisadeAt(at, x, y) || openingAt(at, x, y);

/**
 * The tiles of a squad's line for `count` men, laid from the chosen tile into
 * `out`, as the stage 8 brief's "Squads and formations" lays them. It returns
 * how many it laid, and writes the post into `scratch.post`. A tile is passed
 * over when it is not walkable, when `holder` gives it to a squad, or when it
 * is laid already. It reads nothing but `at`, `holder` and its arguments, and
 * writes only `out` and `scratch`.
 */
export function layLine(at: LineSite, chosen: number, count: number, holder: Int32Array, out: Int32Array, scratch: LineScratch): number {
  const { size } = at.map;
  const x = chosen % size;
  const y = (chosen - x) / size;
  const start = startOf(at, x, y);
  let laid: number;
  if (start < 0) {
    scratch.post = PostKind.Ground;
    laid = layAcross(at, x, y, count, holder, out);
  } else {
    scratch.post = gateOn(at.orders, at.segments, start) ? PostKind.Gate : at.segments[start] === 1 ? PostKind.Section : PostKind.Gap;
    laid = layAlong(at, x, y, start, count, holder, out, scratch);
  }
  return layLeftOvers(at, x, y, laid, count, holder, out);
}

/** The palisade or opening tile nearest tile (x, y) among it and the eight it touches, equally near ones to the lowest tile, or -1. */
function startOf(at: LineSite, x: number, y: number): number {
  const { size } = at.map;
  let best = -1;
  let bestDistance = Infinity;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const distance = dx * dx + dy * dy;
      if (distance >= bestDistance || !partOfPalisade(at, x + dx, y + dy)) continue;
      best = (y + dy) * size + x + dx;
      bestDistance = distance;
    }
  }
  return best;
}

/** Whether a tile may be laid for the line at (x, y): walkable, within `reach` of it on both axes, held by no squad, and not laid already. */
function free(at: LineSite, x: number, y: number, reach: number, tile: number, holder: Int32Array, out: Int32Array, laid: number): boolean {
  const { size } = at.map;
  const tx = tile % size;
  if (Math.abs(tx - x) > reach || Math.abs((tile - tx) / size - y) > reach) return false;
  if (!walkable(at.map, tile) || holder[tile]! >= 0) return false;
  for (let index = 0; index < laid; index++) if (out[index] === tile) return false;
  return true;
}

/**
 * Walks the palisade's tiles and openings that touch by a side or a corner,
 * breadth first from `start` and within one tile past `LINE_REACH` of the
 * chosen tile (x, y), each depth nearest the chosen tile first, and lays the
 * tiles each gives in that order. Breadth first is what grows the line both
 * ways, one tile to each side in turn.
 */
function layAlong(at: LineSite, x: number, y: number, start: number, count: number, holder: Int32Array, out: Int32Array, scratch: LineScratch): number {
  const { size } = at.map;
  const { order, seen } = scratch;
  const stamp = ++scratch.stamp;
  const reach = LINE_REACH + 1;
  const sx = start % size;
  seen[windowIndex(x, y, sx, (start - sx) / size)] = stamp;
  order[0] = start;
  let tail = 1;
  for (let depth = 0, end = 1; depth < end; end = tail) {
    for (; depth < end; depth++) {
      const tile = order[depth]!;
      const tx = tile % size;
      const ty = (tile - tx) / size;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = tx + dx;
          const ny = ty + dy;
          if (Math.abs(nx - x) > reach || Math.abs(ny - y) > reach || seen[windowIndex(x, y, nx, ny)] === stamp || !partOfPalisade(at, nx, ny)) continue;
          seen[windowIndex(x, y, nx, ny)] = stamp;
          order[tail++] = ny * size + nx;
        }
      }
    }
    sortByNearness(order, end, tail, size, x, y);
  }
  let laid = 0;
  for (let index = 0; index < tail && laid < count; index++) {
    const tile = order[index]!;
    const tx = tile % size;
    const ty = (tile - tx) / size;
    if (at.segments[tile] !== 1 || gateOn(at.orders, at.segments, tile)) {
      if (free(at, x, y, LINE_REACH, tile, holder, out, laid)) out[laid++] = tile;
      if (laid === count) break;
    }
    let runs = 0;
    for (let axis = 0; axis < 4 && laid < count; axis++) {
      const ax = AXIS_X[axis]!;
      const ay = AXIS_Y[axis]!;
      if (!partOfPalisade(at, tx + ax, ty + ay) && !partOfPalisade(at, tx - ax, ty - ay)) continue;
      runs++;
      laid = layInside(at, x, y, tx, ty, axis, holder, out, laid);
    }
    if (runs === 0) {
      laid = layInside(at, x, y, tx, ty, 0, holder, out, laid);
      if (laid < count) laid = layInside(at, x, y, tx, ty, 1, holder, out, laid);
    }
  }
  return laid;
}

/** The index in the walk's window centered on tile (x, y) of tile (tx, ty). */
const windowIndex = (x: number, y: number, tx: number, ty: number) => (ty - y + LINE_REACH + 1) * WINDOW + tx - x + LINE_REACH + 1;

/** The square of the straight distance between the centers of `tile` and tile (x, y). */
function distanceTo(tile: number, size: number, x: number, y: number): number {
  const tx = tile % size;
  return (tx - x) ** 2 + ((tile - tx) / size - y) ** 2;
}

/** Sorts `order` from `from` to `to` by nearness to tile (x, y) in a straight line, equally near tiles to the lowest. */
function sortByNearness(order: Int32Array, from: number, to: number, size: number, x: number, y: number): void {
  for (let index = from + 1; index < to; index++) {
    const tile = order[index]!;
    const distance = distanceTo(tile, size, x, y);
    let at = index;
    for (; at > from; at--) {
      const before = order[at - 1]!;
      const beforeDistance = distanceTo(before, size, x, y);
      if (beforeDistance < distance || (beforeDistance === distance && before < tile)) break;
      order[at] = before;
    }
    order[at] = tile;
  }
}

/**
 * Lays the inside neighbor of palisade tile (tx, ty) along `axis`: of its two
 * sides across the run, the one nearer the camp's center, equally near ones to
 * the lowest tile. A side that is a palisade tile, or off the map, gives none.
 */
function layInside(at: LineSite, x: number, y: number, tx: number, ty: number, axis: number, holder: Int32Array, out: Int32Array, laid: number): number {
  const { size } = at.map;
  const campX = at.camp % size;
  const campY = (at.camp - campX) / size;
  const ox = SIDE_X[axis]!;
  const oy = SIDE_Y[axis]!;
  const before = (tx - ox - campX) ** 2 + (ty - oy - campY) ** 2;
  const after = (tx + ox - campX) ** 2 + (ty + oy - campY) ** 2;
  const sign = before <= after ? -1 : 1;
  const ix = tx + sign * ox;
  const iy = ty + sign * oy;
  if (!onMap(size, ix, iy) || palisadeAt(at, ix, iy)) return laid;
  const tile = iy * size + ix;
  if (free(at, x, y, LINE_REACH, tile, holder, out, laid)) out[laid++] = tile;
  return laid;
}

/**
 * Lays the line on open ground: across the straight way from the camp's
 * center to tile (x, y), or east to west on the camp's center, from the
 * chosen tile out, one step to each side in turn, up to `LINE_REACH` steps.
 */
function layAcross(at: LineSite, x: number, y: number, count: number, holder: Int32Array, out: Int32Array): number {
  const { size } = at.map;
  const campX = at.camp % size;
  const campY = (at.camp - campX) / size;
  let sx = 1;
  let sy = 0;
  if (x !== campX || y !== campY) {
    const turn = Math.round(Math.atan2(x - campX, campY - y) / (Math.PI / 4)) * (Math.PI / 4);
    sx = Math.round(Math.cos(turn));
    sy = Math.round(Math.sin(turn));
  }
  let laid = 0;
  for (let step = 0; step <= LINE_REACH && laid < count; step++) {
    for (let sign = 1; sign >= -1 && laid < count; sign -= 2) {
      if (step === 0 && sign < 0) continue;
      const nx = x + sign * step * sx;
      const ny = y + sign * step * sy;
      if (onMap(size, nx, ny) && free(at, x, y, LINE_REACH, ny * size + nx, holder, out, laid)) out[laid++] = ny * size + nx;
    }
  }
  return laid;
}

/**
 * Lays, for each man left over, the free walkable tile nearest tile (x, y) in
 * a straight line, equally near ones to the lowest tile, anywhere on the map.
 * It looks over the rings of tiles round (x, y), one tile farther out on both
 * axes each, until the nearest a ring can hold lies farther than the best.
 */
function layLeftOvers(at: LineSite, x: number, y: number, laid: number, count: number, holder: Int32Array, out: Int32Array): number {
  const { size } = at.map;
  const last = Math.max(x, y, size - 1 - x, size - 1 - y);
  while (laid < count) {
    let best = -1;
    let bestDistance = Infinity;
    for (let ring = 0; ring <= last && ring * ring <= bestDistance; ring++) {
      for (let ty = Math.max(y - ring, 0); ty <= Math.min(y + ring, size - 1); ty++) {
        const across = Math.abs(ty - y) === ring ? 1 : 2 * ring;
        for (let tx = x - ring; tx <= x + ring; tx += across) {
          if (tx < 0 || tx >= size) continue;
          const tile = ty * size + tx;
          const distance = (tx - x) ** 2 + (ty - y) ** 2;
          if (distance > bestDistance || (distance === bestDistance && tile > best) || !free(at, x, y, size, tile, holder, out, laid)) continue;
          best = tile;
          bestDistance = distance;
        }
      }
    }
    if (best < 0) break;
    out[laid++] = best;
  }
  return laid;
}

/** Lets go of every tile the squad's line holds. */
function releaseTiles(squads: Squads, row: number): void {
  for (let index = row * SQUAD_MEN; index < (row + 1) * SQUAD_MEN; index++) {
    const tile = squads.tiles[index]!;
    if (tile >= 0 && squads.holder[tile] === row) squads.holder[tile] = -1;
    squads.tiles[index] = -1;
  }
}

/** Sends a levied man back to the levy's camp, as one just called: he marches to the camp center with no route. */
export function marchBack(sim: Sim, id: number): void {
  const { villagers } = sim;
  if (villagers.task[id] !== NO_TASK || villagers.state[id] === VillagerState.ShutOut) return;
  villagers.state[id] = VillagerState.Marching;
  villagers.workTile[id] = -1;
  villagers.pathLength[id] = 0;
  villagers.pathCursor[id] = 0;
}

/**
 * Enlists a man just called in the levy's last squad with room, the one with
 * the highest number that has an empty place, or in a new squad in the lowest
 * free row. He takes the first empty place that keeps a tile, as a dead man's,
 * or else the first empty place. In a posted squad, a place with no tile gets
 * the next tile the line's rule gives, every held tile passed over, or else a
 * left-over tile. With no row free he joins no squad.
 */
export function joinSquad(sim: Sim, id: number): void {
  const { squads, villagers } = sim;
  const { kind, men, tiles } = squads;
  let row = -1;
  for (let at = 0; at < MAX_SQUADS; at++) {
    if (kind[at] !== SquadKind.Levy || (row >= 0 && squads.number[at]! < squads.number[row]!)) continue;
    for (let place = 0; place < SQUAD_MEN; place++) {
      if (men[at * SQUAD_MEN + place] !== -1) continue;
      row = at;
      break;
    }
  }
  if (row < 0) row = formSquad(squads);
  if (row < 0) return;
  const base = row * SQUAD_MEN;
  let place = -1;
  for (let at = 0; at < SQUAD_MEN && place < 0; at++) if (men[base + at] === -1 && tiles[base + at]! >= 0) place = at;
  for (let at = 0; at < SQUAD_MEN && place < 0; at++) if (men[base + at] === -1) place = at;
  men[base + place] = id;
  villagers.squad[id] = row;
  villagers.place[id] = place;
  if (squads.post[row] === PostKind.None || tiles[base + place]! >= 0) return;
  if (layLine(sim, squads.chosen[row]!, 1, squads.holder, squads.laid, squads.line) === 0) return;
  const tile = squads.laid[0]!;
  tiles[base + place] = tile;
  squads.holder[tile] = row;
  squads.groundChanges[row] = -1;
}

/** Takes a levy squad in the lowest free row, with every place empty and no post, and returns its row, or -1 when none is free. */
function formSquad(squads: Squads): number {
  for (let row = 0; row < MAX_SQUADS; row++) {
    if (squads.kind[row] !== SquadKind.Free) continue;
    squads.kind[row] = SquadKind.Levy;
    squads.number[row] = ++squads.levyCount;
    squads.post[row] = PostKind.None;
    squads.chosen[row] = -1;
    squads.groundChanges[row] = -1;
    squads.men.fill(-1, row * SQUAD_MEN, (row + 1) * SQUAD_MEN);
    squads.tiles.fill(-1, row * SQUAD_MEN, (row + 1) * SQUAD_MEN);
    return row;
  }
  return -1;
}

/** Empties a man's place in his squad, as when he dies or leaves the levy. His place keeps its tile, for the next man who joins. */
export function leaveSquad(sim: Sim, id: number): void {
  const { squads, villagers } = sim;
  const row = villagers.squad[id]!;
  if (row < 0) return;
  squads.men[row * SQUAD_MEN + villagers.place[id]!] = -1;
  villagers.squad[id] = -1;
  villagers.atPost[id] = 0;
}

/** Ends every levy squad, as the bell does when it dismisses the levy: its men leave it, its line lets go of its tiles, and its row is free. */
export function endLevySquads(sim: Sim): void {
  const { squads, villagers } = sim;
  for (let row = 0; row < MAX_SQUADS; row++) {
    if (squads.kind[row] !== SquadKind.Levy) continue;
    for (let index = row * SQUAD_MEN; index < (row + 1) * SQUAD_MEN; index++) {
      const man = squads.men[index]!;
      if (man < 0) continue;
      villagers.squad[man] = -1;
      villagers.atPost[man] = 0;
      squads.men[index] = -1;
    }
    releaseTiles(squads, row);
    squads.kind[row] = SquadKind.Free;
    squads.post[row] = PostKind.None;
    squads.chosen[row] = -1;
  }
  squads.levyCount = 0;
}

const inUse = (sim: Sim, row: number) => Number.isInteger(row) && row >= 0 && row < MAX_SQUADS && sim.squads.kind[row] !== SquadKind.Free;

/**
 * Posts a squad from tile (x, y): it lays the line for its men anew, the
 * first man in place order on the first tile laid, and sends each man to his
 * tile at once. A man left with no tile serves at the camp. Nothing happens to
 * a free row, a tile off the map, or a settlement that died out.
 */
export function postSquad(sim: Sim, row: number, x: number, y: number): PostOutcome | undefined {
  const { squads, map } = sim;
  if (sim.over || !inUse(sim, row) || !Number.isInteger(x) || !Number.isInteger(y) || !onMap(map.size, x, y)) return undefined;
  const wasPosted = squads.post[row] !== PostKind.None;
  releaseTiles(squads, row);
  const base = row * SQUAD_MEN;
  let count = 0;
  for (let place = 0; place < SQUAD_MEN; place++) if (squads.men[base + place]! >= 0) count++;
  const chosen = y * map.size + x;
  const laid = layLine(sim, chosen, count, squads.holder, squads.laid, squads.line);
  for (let place = 0, next = 0; place < SQUAD_MEN; place++) {
    const man = squads.men[base + place]!;
    if (man < 0) continue;
    const tile = next < laid ? squads.laid[next++]! : -1;
    squads.tiles[base + place] = tile;
    if (tile >= 0) {
      squads.holder[tile] = row;
      sim.villagers.pathLength[man] = 0;
      sim.villagers.pathCursor[man] = 0;
    } else if (wasPosted) marchBack(sim, man);
  }
  squads.post[row] = squads.line.post;
  squads.chosen[row] = chosen;
  squads.groundChanges[row] = -1;
  return { ok: true, order: 'post', post: squads.line.post, tiles: laid };
}

/** Takes a squad off its post. Its men serve as stage 7's levy does, at the camp. Nothing happens to a free row or a settlement that died out. */
export function unpostSquad(sim: Sim, row: number): PostOutcome | undefined {
  const { squads } = sim;
  if (sim.over || !inUse(sim, row)) return undefined;
  const wasPosted = squads.post[row] !== PostKind.None;
  releaseTiles(squads, row);
  squads.post[row] = PostKind.None;
  squads.chosen[row] = -1;
  if (wasPosted) {
    for (let index = row * SQUAD_MEN; index < (row + 1) * SQUAD_MEN; index++) {
      const man = squads.men[index]!;
      if (man >= 0) marchBack(sim, man);
    }
  }
  return { ok: true, order: 'post', post: PostKind.None, tiles: 0 };
}

/**
 * The tile of a levied man's line, while his squad is posted, the tile has a
 * walk to the camp, and it is no gate the player wants shut, or -1. A man
 * whose tile is a closing gate leaves it so that it can shut, and his tile
 * stays his for when it opens again.
 */
export function postTileOf(sim: Sim, id: number): number {
  const { squads, villagers, orders } = sim;
  const row = villagers.squad[id]!;
  if (row < 0 || squads.post[row] === PostKind.None) return -1;
  const tile = squads.tiles[row * SQUAD_MEN + villagers.place[id]!]!;
  if (tile < 0 || sim.flow.next[tile] === -1) return -1;
  return sim.segments[tile] === 1 && !wantsOpen(orders, orders.siteOf[tile]!) ? -1 : tile;
}

/**
 * The entry of tile (x, y) in the boxes of a squad's places: in the box of the
 * first place with a tile whose box holds it, or -1 when none does.
 */
function slotOf(squads: Squads, size: number, row: number, x: number, y: number): number {
  for (let place = 0; place < SQUAD_MEN; place++) {
    const tile = squads.tiles[row * SQUAD_MEN + place]!;
    if (tile < 0) continue;
    const bx = x - (tile % size) + SQUAD_GROUND;
    const by = y - Math.floor(tile / size) + SQUAD_GROUND;
    if (bx >= 0 && by >= 0 && bx < PLACE_BOX && by < PLACE_BOX) return (place * PLACE_BOX + by) * PLACE_BOX + bx;
  }
  return -1;
}

/** The map tile of entry `slot` in the boxes of a squad's places. It may lie off the map. */
function slotX(squads: Squads, size: number, row: number, slot: number): number {
  const tile = squads.tiles[row * SQUAD_MEN + Math.floor(slot / (PLACE_BOX * PLACE_BOX))]!;
  return (tile % size) + (slot % PLACE_BOX) - SQUAD_GROUND;
}

function slotY(squads: Squads, size: number, row: number, slot: number): number {
  const tile = squads.tiles[row * SQUAD_MEN + Math.floor(slot / (PLACE_BOX * PLACE_BOX))]!;
  return Math.floor(tile / size) + (Math.floor(slot / PLACE_BOX) % PLACE_BOX) - SQUAD_GROUND;
}

/** Whether cell (gx, gy) of a shambler grid holds a tile of the box of any of a squad's places. */
function cellInBoxes(squads: Squads, size: number, row: number, gx: number, gy: number): boolean {
  for (let place = 0; place < SQUAD_MEN; place++) {
    const tile = squads.tiles[row * SQUAD_MEN + place]!;
    if (tile < 0) continue;
    const tx = tile % size;
    const ty = (tile - tx) / size;
    if (gx * CELL <= tx + SQUAD_GROUND && (gx + 1) * CELL > tx - SQUAD_GROUND && gy * CELL <= ty + SQUAD_GROUND && (gy + 1) * CELL > ty - SQUAD_GROUND) return true;
  }
  return false;
}

/**
 * Lays a posted squad's ground anew when the settlers' ways changed since it
 * was last laid, or its line did: every tile within `SQUAD_GROUND` of walk, by
 * the settlers' ways, from a tile of its line, held by a man or not, marked in
 * the box `slotOf` gives it. The walk never steps onto a gate: a tile of the
 * line on an open gate is ground, and the walk goes on from it no farther, so
 * the squad does not cross a gate to fight. A fallen segment's tile is
 * walkable and joins the ground.
 */
function layGround(sim: Sim, row: number): void {
  const { map, squads, segments } = sim;
  if (squads.groundChanges[row] === sim.flow.changes) return;
  squads.groundChanges[row] = sim.flow.changes;
  if (squads.foesOf === row) squads.foesOf = -1;
  const { size } = map;
  const { walk, queue, queued } = squads;
  walk.fill(Infinity);
  queued.fill(0);
  let head = 0;
  let queuedCount = 0;
  for (let index = row * SQUAD_MEN; index < (row + 1) * SQUAD_MEN; index++) {
    const tile = squads.tiles[index]!;
    if (tile < 0) continue;
    const slot = slotOf(squads, size, row, tile % size, Math.floor(tile / size));
    if (queued[slot] === 1) continue;
    walk[slot] = 0;
    queued[slot] = 1;
    queue[(head + queuedCount++) % SQUAD_BOXES] = slot;
  }
  while (queuedCount > 0) {
    const slot = queue[head]!;
    head = (head + 1) % SQUAD_BOXES;
    queuedCount--;
    queued[slot] = 0;
    const x = slotX(squads, size, row, slot);
    const y = slotY(squads, size, row, slot);
    if (segments[y * size + x] === 1 || !walkable(map, y * size + x)) continue;
    for (let direction = 0; direction < DIRECTIONS; direction++) {
      const to = stepTo(map, x, y, direction);
      if (to < 0 || segments[to] === 1) continue;
      const near = slotOf(squads, size, row, to % size, (to - (to % size)) / size);
      const through = walk[slot]! + stepLength(direction);
      if (near < 0 || through > SQUAD_GROUND || through >= walk[near]!) continue;
      walk[near] = through;
      if (queued[near] === 1) continue;
      queued[near] = 1;
      queue[(head + queuedCount++) % SQUAD_BOXES] = near;
    }
  }
  const base = row * SQUAD_BOXES;
  for (let slot = 0; slot < SQUAD_BOXES; slot++) squads.ground[base + slot] = walk[slot]! <= SQUAD_GROUND ? 1 : 0;
}

/** Whether a point lies on a posted squad's ground, as last laid. */
function onGround(sim: Sim, row: number, x: number, y: number): boolean {
  const slot = slotOf(sim.squads, sim.map.size, row, Math.floor(x), Math.floor(y));
  return slot >= 0 && sim.squads.ground[row * SQUAD_BOXES + slot] === 1;
}

/**
 * Lists in `squads.foes` the hunting shamblers on a posted squad's ground,
 * unless the list holds them already for this build of the shambler grid and
 * this laying of the ground. It looks only in the cells that hold a tile of
 * the boxes of the squad's places, where all of the ground lies. The men of a squad come
 * one after another in the villagers' move, so the squad looks over its
 * ground about once a tick and not once for each man.
 */
function listGroundFoes(sim: Sim, row: number): void {
  const { squads, monsters, shamblerGrid: grid } = sim;
  if (squads.foesOf === row && squads.foesBuild === grid.builds) return;
  squads.foesOf = row;
  squads.foesBuild = grid.builds;
  squads.foeCount = 0;
  const { size } = sim.map;
  let x0 = size;
  let y0 = size;
  let x1 = -1;
  let y1 = -1;
  for (let index = row * SQUAD_MEN; index < (row + 1) * SQUAD_MEN; index++) {
    const tile = squads.tiles[index]!;
    if (tile < 0) continue;
    const tx = tile % size;
    const ty = (tile - tx) / size;
    x0 = Math.min(x0, tx);
    y0 = Math.min(y0, ty);
    x1 = Math.max(x1, tx);
    y1 = Math.max(y1, ty);
  }
  const { head, next, cells } = grid;
  for (let gy = firstCell(y0, SQUAD_GROUND); gy <= lastCell(grid, y1, SQUAD_GROUND); gy++) {
    for (let gx = firstCell(x0, SQUAD_GROUND); gx <= lastCell(grid, x1, SQUAD_GROUND); gx++) {
      if (!cellInBoxes(squads, size, row, gx, gy)) continue;
      for (let shambler = head[gy * cells + gx]!; shambler >= 0; shambler = next[shambler]!) {
        if (onTheHunt(monsters.state[shambler]!) && onGround(sim, row, monsters.x[shambler]!, monsters.y[shambler]!)) squads.foes[squads.foeCount++] = shambler;
      }
    }
  }
}

/**
 * The shambler a posted man fights, kept in his `foe`: the one he has while it
 * hunts and his blow reaches it, or it stands on his squad's ground within his
 * blow's reach; or else the hunting shambler nearest him, equally near ones to
 * the lowest row, that stands on the ground or that his blow reaches, among
 * those in the cells that hold a tile of the boxes of his squad's places; or -1. He never keeps one that left the ground
 * beyond his blow, so he goes back to his tile. Those on the ground come from
 * the squad's list, and those his blow reaches from the cells within
 * `blowRange` of him.
 */
export function squadFoe(sim: Sim, id: number): number {
  const { villagers, monsters, shamblerGrid: grid, squads } = sim;
  const { size } = sim.map;
  const row = villagers.squad[id]!;
  layGround(sim, row);
  const blow = villagerBlow(villagers, id);
  const vx = villagers.x[id]!;
  const vy = villagers.y[id]!;
  const kept = villagers.foe[id]!;
  if (kept >= 0 && onTheHunt(monsters.state[kept]!)) {
    const kx = monsters.x[kept]!;
    const ky = monsters.y[kept]!;
    if (blowReaches(sim, vx, vy, kx, ky, blow) || (onGround(sim, row, kx, ky) && (kx - vx) ** 2 + (ky - vy) ** 2 <= blow.reach * blow.reach)) return kept;
  }
  listGroundFoes(sim, row);
  let best = -1;
  let bestDistance = Infinity;
  for (let index = 0; index < squads.foeCount; index++) {
    const shambler = squads.foes[index]!;
    const distance = (monsters.x[shambler]! - vx) ** 2 + (monsters.y[shambler]! - vy) ** 2;
    if (distance > bestDistance || (distance === bestDistance && shambler > best)) continue;
    best = shambler;
    bestDistance = distance;
  }
  const range = blowRange(blow);
  const { head, next, cells } = grid;
  for (let gy = firstCell(vy, range); gy <= lastCell(grid, vy, range); gy++) {
    for (let gx = firstCell(vx, range); gx <= lastCell(grid, vx, range); gx++) {
      if (!cellInBoxes(squads, size, row, gx, gy)) continue;
      for (let shambler = head[gy * cells + gx]!; shambler >= 0; shambler = next[shambler]!) {
        if (!onTheHunt(monsters.state[shambler]!)) continue;
        const x = monsters.x[shambler]!;
        const y = monsters.y[shambler]!;
        const distance = (x - vx) ** 2 + (y - vy) ** 2;
        if (distance > range * range || distance > bestDistance || (distance === bestDistance && shambler > best)) continue;
        if (!blowReaches(sim, vx, vy, x, y, blow)) continue;
        best = shambler;
        bestDistance = distance;
      }
    }
  }
  villagers.foe[id] = best;
  return best;
}
