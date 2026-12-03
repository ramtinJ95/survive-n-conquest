import { type FlowField, closeFlowTiles, openFlowTile, rebuildFlowField } from './flowField';
import { TileKind, walkable } from './map';
import type { Sim } from './sim';

/** Int32 values per changed tile in `takeTileChanges`: tile, kind, tree, good, count, sown at, cut at. */
export const TILE_CHANGE_STRIDE = 7;

/** The tiles changed since the last `takeTileChanges`, each listed once, in the order of their first change. */
export interface TileChanges {
  readonly listed: Uint8Array;
  readonly tiles: Int32Array;
  count: number;
}

export function createTileChanges(tiles: number): TileChanges {
  return { listed: new Uint8Array(tiles), tiles: new Int32Array(tiles), count: 0 };
}

/** Lists a tile whose kind, tree, stack, or crop changed, for the renderer. */
export function noteTileChange(sim: Sim, tile: number): void {
  const changes = sim.tileChanges;
  if (changes.listed[tile]) return;
  changes.listed[tile] = 1;
  changes.tiles[changes.count++] = tile;
}

/** Nobody reads what the monsters' field gained and lost, so each change of it forgets them, and its lists never fill. */
function forgetChanges(flow: FlowField): void {
  flow.gainedCount = 0;
  flow.lostCount = 0;
}

/** Changes the kind of a tile, records the change for the renderer, and brings both routes to the camp up to date. */
export function changeTile(sim: Sim, tile: number, kind: TileKind): void {
  const { map, flow, monsterFlow } = sim;
  if (map.kinds[tile] === kind) return;
  const wasWalkable = walkable(map, tile);
  map.kinds[tile] = kind;
  noteTileChange(sim, tile);
  const isWalkable = walkable(map, tile);
  if (isWalkable && !wasWalkable) {
    openFlowTile(map, flow, tile);
    openFlowTile(map, monsterFlow, tile);
  } else if (wasWalkable && !isWalkable) {
    rebuildFlowField(map, flow);
    rebuildFlowField(map, monsterFlow);
  }
  forgetChanges(monsterFlow);
}

/**
 * The land each finished building cut off from the camp, whose villagers the
 * settle after the finish moves to the camp's land. Scratch for that settle.
 * Not part of the simulation's state.
 */
export interface LostLand {
  /** The finish in which each tile was last cut off so, counted in `finishes`. */
  readonly finish: Uint32Array;
  finishes: number;
}

export function createLostLand(tiles: number): LostLand {
  return { finish: new Uint32Array(tiles), finishes: 0 };
}

/**
 * Brings both routes to the camp up to date after `count` tiles of `tiles`
 * stopped settlers, their kinds already set, as a building finished. Where
 * `strands` is false, the land that lost its walk with them is marked in
 * `sim.lostLand`, so the villagers on it move to the camp's land, as on land
 * that reached the camp only across a house's site. A palisade segment's finish
 * strands them: it can shut a ring whose gates are closed, and a settler a
 * closed ring shuts out stays where he stands.
 */
export function closeTiles(sim: Sim, tiles: Int32Array, count: number, strands: boolean): void {
  const { flow, lostLand } = sim;
  closeFlowTiles(sim.map, flow, tiles, count);
  closeFlowTiles(sim.map, sim.monsterFlow, tiles, count);
  forgetChanges(sim.monsterFlow);
  lostLand.finishes += 1;
  for (let i = 0; !strands && i < flow.lostCount; i++) lostLand.finish[flow.lost[i]!] = lostLand.finishes;
}

/** Brings the monsters' field up to date after `count` tiles of `tiles` became segments that settlers walk, as a gate finished open. */
export function closeToMonsters(sim: Sim, tiles: Int32Array, count: number): void {
  closeFlowTiles(sim.map, sim.monsterFlow, tiles, count);
  forgetChanges(sim.monsterFlow);
}

/** Opens a gate's tile to settlers: its kind turns `TileKind.Gate`, and only their field changes, since a gate stops monsters in every state. */
export function openGateTile(sim: Sim, tile: number): void {
  sim.map.kinds[tile] = TileKind.Gate;
  noteTileChange(sim, tile);
  openFlowTile(sim.map, sim.flow, tile);
}

/** Shuts `count` gate tiles of `tiles` to settlers: their kind turns `TileKind.Built`, and only the settlers' field changes. */
export function shutGateTiles(sim: Sim, tiles: Int32Array, count: number): void {
  for (let i = 0; i < count; i++) {
    sim.map.kinds[tiles[i]!] = TileKind.Built;
    noteTileChange(sim, tiles[i]!);
  }
  closeFlowTiles(sim.map, sim.flow, tiles, count);
}

/**
 * Turns the tile of a gate that settlers walk to grass, its segment already
 * off `sim.segments`. Settlers walk it as before, so only the monsters' field
 * changes: the tile and the corners past it open to them.
 */
export function clearGateTile(sim: Sim, tile: number): void {
  sim.map.kinds[tile] = TileKind.Grass;
  noteTileChange(sim, tile);
  openFlowTile(sim.map, sim.monsterFlow, tile);
  forgetChanges(sim.monsterFlow);
}

/**
 * The tiles changed since the last call, as groups of `TILE_CHANGE_STRIDE`: a
 * tile index, then its kind, tree, stack good, stack size, and the ticks its field tile was sown and cut at now. Forgets them.
 */
export function takeTileChanges(sim: Sim): Int32Array {
  const changes = sim.tileChanges;
  const { kinds, trees, stackGood, stackSize } = sim.map;
  const { sownAt, cutAt } = sim.fields;
  const groups = new Int32Array(changes.count * TILE_CHANGE_STRIDE);
  for (let i = 0; i < changes.count; i++) {
    const tile = changes.tiles[i]!;
    const at = i * TILE_CHANGE_STRIDE;
    groups[at] = tile;
    groups[at + 1] = kinds[tile]!;
    groups[at + 2] = trees[tile]!;
    groups[at + 3] = stackGood[tile]!;
    groups[at + 4] = stackSize[tile]!;
    groups[at + 5] = sownAt[tile]!;
    groups[at + 6] = cutAt[tile]!;
    changes.listed[tile] = 0;
  }
  changes.count = 0;
  return groups;
}
