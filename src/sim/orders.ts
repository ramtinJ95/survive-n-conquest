import { BUILDINGS, Building, type BuildingName, footprintStart, kindOf, siteX0, siteY0 } from './buildings';
import { campTile, underCamp } from './camp';
import { Claim } from './claims';
import { type Line, lineX, lineY, snapLine } from './line';
import { TileKind, type TileMap, walkable } from './map';
import type { PostOutcome } from './squads';

export { Claim };

/** Built: a finished building. */
export const SiteState = { Free: 0, Site: 1, Built: 2 } as const;
export type SiteState = (typeof SiteState)[keyof typeof SiteState];

export const MAX_SITES = 1024;
/** The most that the highest of a site's tiles may stand above the lowest, in meters. */
export const MAX_SITE_RISE = 1.5;

/**
 * Sites and buildings of every kind, one fixed-capacity table. A slot index is
 * the site's stable id. x, y is the anchor tile, from which `footprintStart`
 * finds the footprint.
 */
export interface Sites {
  readonly x: Int16Array;
  readonly y: Int16Array;
  /** One `Building` for each slot. */
  readonly kind: Uint8Array;
  readonly state: Uint8Array;
  /** Ticks of building work done on each site. Work on a cancelled site is lost. */
  readonly work: Uint16Array;
  /** The places of a finished workplace that the player wants filled. 0 at every other slot. */
  readonly places: Uint8Array;
  /** The player's switches on each finished building, a set of `SiteSwitch` bits. 0 at every other slot. */
  readonly switches: Uint8Array;
  /** The health of each finished palisade segment, which shamblers' blows take. 0 at every other slot. */
  readonly health: Uint8Array;
  /** One past the highest slot ever placed, so no site or building lies at or above it. It never shrinks. */
  used: number;
}

export interface Orders {
  /** Tiles along each side of the map. */
  readonly size: number;
  /** The camp tile, from campTile(map). */
  readonly camp: number;
  /**
   * One Claim per tile, an array the size of the map. Chop only on tree tiles, Quarry only on rock tiles,
   * Stockpile and Site only on open ground, Field only on grass. A tile holds at most one claim, so illegal combinations cannot
   * be represented. Site covers both unfinished sites and finished buildings; the sites table tells them apart.
   */
  readonly claims: Uint8Array;
  readonly sites: Sites;
  /** The slot of the site or building on each tile, or -1. */
  readonly siteOf: Int16Array;
  /** The tiles and site slots changed since the last `takeOrderChanges`. A refused order changes nothing and lists nothing. */
  readonly changes: {
    readonly listed: Uint8Array;
    readonly tiles: Int32Array;
    tileCount: number;
    readonly slots: Uint8Array;
  };
  /** Scratch for the divide test, so placing a site allocates nothing. Not part of the orders' state. */
  readonly reached: Uint8Array;
  readonly queue: Int32Array;
  /**
   * Scratch for a palisade's line: 1 on each tile that takes a segment earlier in the line being checked, which the
   * divide test counts as a site, and those tiles in line order. Not part of the orders' state.
   */
  readonly held: Uint8Array;
  readonly lineTiles: Int32Array;
}

/** Inclusive tile rectangle; corners in any order; the sim normalizes and clips to the map. */
export interface TileArea {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

export type AreaOrder = 'chop' | 'quarry' | 'stockpile' | 'field' | 'cancel';

export type OrderCommand =
  | { readonly kind: 'markArea'; readonly order: AreaOrder; readonly area: TileArea }
  // x, y is the anchor tile: the center of a house, the top left of a hut.
  | { readonly kind: 'place'; readonly building: Building; readonly x: number; readonly y: number }
  // A palisade segment on each tile of the line a drag draws from (x0, y0) toward (x1, y1) that takes one.
  | { readonly kind: 'palisade'; readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number };

export type Refusal =
  // Area orders that would change no tile.
  | 'no-trees'
  | 'no-rock'
  | 'no-open-ground'
  | 'no-grass'
  | 'nothing-to-cancel'
  // A tile of the site.
  | 'off-map'
  | 'water'
  | 'rock'
  | 'trees'
  | 'camp'
  | 'site'
  | 'stockpile'
  | 'field'
  | 'goods'
  // The whole site.
  | 'uneven'
  | 'divides'
  | 'walled'
  | 'full';

export type OrderOutcome =
  | { readonly ok: true; readonly order: AreaOrder | Exclude<BuildingName, 'palisade'>; readonly tiles: number }
  // `tiles` segments placed, and `refused` tiles of the line that took none.
  | { readonly ok: true; readonly order: 'palisade'; readonly tiles: number; readonly refused: number }
  | PostOutcome
  | { readonly ok: false; readonly order: AreaOrder | BuildingName; readonly refusal: Refusal };

/**
 * The switches the player sets on a finished building, each a bit of
 * `Sites.switches`, beside its places. A building's switches are all off
 * until the player sets one. Later orders to buildings are further bits.
 */
export const SiteSwitch = {
  /** A workplace whose men the bell does not call. */
  Exempt: 1,
  /** A palisade segment that is a gate. */
  Gate: 2,
  /** A gate the player closed. */
  Closed: 4,
} as const;
export type SiteSwitch = (typeof SiteSwitch)[keyof typeof SiteSwitch];

/** Int32 values per changed site in `OrderChanges.sites`: slot, anchor x, anchor y, state, work, kind, places, switches, health. */
export const SITE_CHANGE_STRIDE = 9;

/** What changed in the orders since the last frame, as the worker sends it to the main thread. */
export interface OrderChanges {
  /** Pairs of a tile index and its claim now. */
  readonly claims: Int32Array;
  /** Groups of `SITE_CHANGE_STRIDE`: a site slot, its anchor x and y, its state, its work, its kind, its places, its switches, and its health now. */
  readonly sites: Int32Array;
}

export function createOrders(map: TileMap, camp: number = campTile(map)): Orders {
  const tiles = map.size * map.size;
  return {
    size: map.size,
    camp,
    claims: new Uint8Array(tiles),
    sites: {
      x: new Int16Array(MAX_SITES),
      y: new Int16Array(MAX_SITES),
      kind: new Uint8Array(MAX_SITES),
      state: new Uint8Array(MAX_SITES),
      work: new Uint16Array(MAX_SITES),
      places: new Uint8Array(MAX_SITES),
      switches: new Uint8Array(MAX_SITES),
      health: new Uint8Array(MAX_SITES),
      used: 0,
    },
    siteOf: new Int16Array(tiles).fill(-1),
    changes: { listed: new Uint8Array(tiles), tiles: new Int32Array(tiles), tileCount: 0, slots: new Uint8Array(MAX_SITES) },
    reached: new Uint8Array(tiles),
    queue: new Int32Array(tiles),
    held: new Uint8Array(tiles),
    lineTiles: new Int32Array(map.size),
  };
}

/** Grass, forest with no tree, or a spent rock tile. */
export function openGround(map: TileMap, tile: number): boolean {
  const kind = map.kinds[tile];
  return kind === TileKind.Grass || kind === TileKind.Bare || (kind === TileKind.Forest && map.trees[tile] === 0);
}

/** Sets a tile's claim and lists the tile for `takeOrderChanges`. */
export function setClaim(orders: Orders, tile: number, value: Claim): void {
  orders.claims[tile] = value;
  const { changes } = orders;
  if (changes.listed[tile]) return;
  changes.listed[tile] = 1;
  changes.tiles[changes.tileCount++] = tile;
}

/** Points the footprint of a building of kind `building` anchored on (x, y) at `slot`, or at no site when `slot` is -1. */
function pointFootprint(orders: Orders, building: Building, x: number, y: number, slot: number): void {
  const { size } = orders;
  const { side } = BUILDINGS[building];
  const x0 = footprintStart(x, side);
  const y0 = footprintStart(y, side);
  for (let ty = y0; ty < y0 + side; ty++) orders.siteOf.fill(slot, ty * size + x0, ty * size + x0 + side);
}

/** Places a site in a free slot or frees one. Either way the slot starts with no work, no places, no switch set, and no health. */
function setSite(orders: Orders, slot: number, building: Building, x: number, y: number, state: SiteState): void {
  orders.sites.x[slot] = x;
  orders.sites.y[slot] = y;
  orders.sites.kind[slot] = building;
  orders.sites.state[slot] = state;
  orders.sites.work[slot] = 0;
  orders.sites.places[slot] = 0;
  orders.sites.switches[slot] = 0;
  orders.sites.health[slot] = 0;
  orders.changes.slots[slot] = 1;
  orders.sites.used = Math.max(orders.sites.used, slot + 1);
  pointFootprint(orders, building, x, y, state === SiteState.Free ? -1 : slot);
}

/** Sets the ticks of building work done on a site, and lists the site for `takeOrderChanges`. */
export function setSiteWork(orders: Orders, slot: number, work: number): void {
  orders.sites.work[slot] = work;
  orders.changes.slots[slot] = 1;
}

/** Sets how many places of a finished workplace the player wants filled, and lists the site for `takeOrderChanges`. */
export function setSitePlaces(orders: Orders, slot: number, places: number): void {
  orders.sites.places[slot] = places;
  orders.changes.slots[slot] = 1;
}

/** Sets the health of a finished palisade segment, and lists the site for `takeOrderChanges`. */
export function setSiteHealth(orders: Orders, slot: number, health: number): void {
  orders.sites.health[slot] = health;
  orders.changes.slots[slot] = 1;
}

/** Turns a switch of a building on or off, and lists the site for `takeOrderChanges`. */
export function setSiteSwitch(orders: Orders, slot: number, which: SiteSwitch, on: boolean): void {
  const { switches } = orders.sites;
  switches[slot] = on ? switches[slot]! | which : switches[slot]! & ~which;
  orders.changes.slots[slot] = 1;
}

/** Whether a switch of the building in `slot` is on. */
export function switchedOn(orders: Orders, slot: number, which: SiteSwitch): boolean {
  return (orders.sites.switches[slot]! & which) !== 0;
}

/** Whether the palisade segment in `slot` is a gate the player wants open: its Gate switch on and its Closed switch off. */
export function wantsOpen(orders: Orders, slot: number): boolean {
  return (orders.sites.switches[slot]! & (SiteSwitch.Gate | SiteSwitch.Closed)) === SiteSwitch.Gate;
}

/** Turns a site whose work is done into a building. */
export function finishSite(orders: Orders, slot: number): void {
  orders.sites.state[slot] = SiteState.Built;
  orders.changes.slots[slot] = 1;
}

/** The area with its corners in order, clipped to the map. */
export function clip(map: TileMap, { x0, y0, x1, y1 }: TileArea): TileArea {
  const last = map.size - 1;
  return {
    x0: Math.max(Math.min(x0, x1), 0),
    y0: Math.max(Math.min(y0, y1), 0),
    x1: Math.min(Math.max(x0, x1), last),
    y1: Math.min(Math.max(y0, y1), last),
  };
}

function siteTouches(sites: Sites, slot: number, area: TileArea): boolean {
  const x0 = siteX0(sites, slot);
  const y0 = siteY0(sites, slot);
  const last = kindOf(sites, slot).side - 1;
  return x0 + last >= area.x0 && x0 <= area.x1 && y0 + last >= area.y0 && y0 <= area.y1;
}

interface AreaRule {
  /** The claim that the order leaves on each tile it changes. */
  readonly claim: Claim;
  readonly refusal: Refusal;
  readonly changes: (map: TileMap, orders: Orders, tile: number) => boolean;
}

const AREA_RULES: Record<AreaOrder, AreaRule> = {
  chop: {
    claim: Claim.Chop,
    refusal: 'no-trees',
    changes: (map, orders, tile) => orders.claims[tile] === Claim.None && map.trees[tile] === 1,
  },
  quarry: {
    claim: Claim.Quarry,
    refusal: 'no-rock',
    changes: (map, orders, tile) => orders.claims[tile] === Claim.None && map.kinds[tile] === TileKind.Rock,
  },
  stockpile: {
    claim: Claim.Stockpile,
    refusal: 'no-open-ground',
    changes: (map, orders, tile) =>
      orders.claims[tile] === Claim.None && !underCamp(map, orders.camp, tile) && openGround(map, tile),
  },
  field: {
    claim: Claim.Field,
    refusal: 'no-grass',
    changes: (map, orders, tile) =>
      orders.claims[tile] === Claim.None && map.kinds[tile] === TileKind.Grass && map.stackSize[tile] === 0 && !underCamp(map, orders.camp, tile),
  },
  cancel: {
    claim: Claim.None,
    refusal: 'nothing-to-cancel',
    changes: (_map, orders, tile) => {
      const claim = orders.claims[tile];
      return claim === Claim.Chop || claim === Claim.Quarry || claim === Claim.Stockpile || claim === Claim.Field;
    },
  },
};

/**
 * Calls visit for each tile the area order would change, and returns the count. applyOrder uses it, and the
 * interface uses it for the drag preview. Cancel visits marked, stockpile, and field tiles in the area and every tile
 * of each unfinished site that touches the area (never a finished building).
 */
export function areaEffect(
  map: TileMap,
  orders: Orders,
  order: AreaOrder,
  area: TileArea,
  visit?: (tile: number) => void,
): number {
  const { size } = map;
  const { changes } = AREA_RULES[order];
  const bounds = clip(map, area);
  let count = 0;
  for (let y = bounds.y0; y <= bounds.y1; y++) {
    for (let x = bounds.x0; x <= bounds.x1; x++) {
      const tile = y * size + x;
      if (!changes(map, orders, tile)) continue;
      visit?.(tile);
      count += 1;
    }
  }
  if (order !== 'cancel') return count;

  const { sites } = orders;
  for (let slot = 0; slot < sites.used; slot++) {
    if (sites.state[slot] !== SiteState.Site || !siteTouches(sites, slot, bounds)) continue;
    const { side } = kindOf(sites, slot);
    const x0 = siteX0(sites, slot);
    const y0 = siteY0(sites, slot);
    for (let y = y0; y < y0 + side; y++) {
      for (let x = x0; x < x0 + side; x++) visit?.(y * size + x);
    }
    count += side * side;
  }
  return count;
}

/**
 * What stops this one tile from taking part in a site, or null. Order: water, rock, trees, camp,
 * site (incl. a finished building), stockpile, field, goods.
 */
export function siteTileProblem(map: TileMap, orders: Orders, tile: number): Refusal | null {
  const kind = map.kinds[tile];
  if (kind === TileKind.Water) return 'water';
  if (kind === TileKind.Rock) return 'rock';
  if (map.trees[tile] === 1) return 'trees';
  if (underCamp(map, orders.camp, tile)) return 'camp';
  const claim = orders.claims[tile];
  if (claim === Claim.Site) return 'site';
  if (claim === Claim.Stockpile) return 'stockpile';
  if (claim === Claim.Field) return 'field';
  if (map.stackSize[tile]! > 0) return 'goods';
  return null;
}

function freeSlot(orders: Orders): number {
  return orders.sites.state.indexOf(SiteState.Free);
}

const BEFORE = 1;
const AFTER = 2;

/**
 * Whether the divide test's walks go through a tile: walkable land with no site or building, or a finished gate the
 * player wants open. A gate that is closing counts as shut, as it will be, and a segment held earlier in the line
 * being checked as a site.
 */
function letsThrough(map: TileMap, orders: Orders, tile: number): boolean {
  if (!walkable(map, tile) || orders.held[tile] === 1) return false;
  if (orders.claims[tile] !== Claim.Site) return true;
  const slot = orders.siteOf[tile]!;
  return orders.sites.kind[slot] === Building.Palisade && orders.sites.state[slot] === SiteState.Built && wantsOpen(orders, slot);
}

/**
 * Marks with `bit` every tile that a walk from the camp reaches, where sites, buildings but a gate the player wants
 * open, the segments held earlier in a palisade's line, and tiles that already hold `bit` block the walk. Walks cut a
 * corner only past two walkable tiles, so side steps reach exactly what walks reach.
 */
function markReach(map: TileMap, orders: Orders, bit: number): void {
  const { size } = map;
  const { reached, queue } = orders;
  let head = 0;
  let tail = 0;
  const enqueue = (tile: number) => {
    if ((reached[tile]! & bit) !== 0 || !letsThrough(map, orders, tile)) return;
    reached[tile] = reached[tile]! | bit;
    queue[tail++] = tile;
  };
  enqueue(orders.camp);
  while (head < tail) {
    const tile = queue[head++]!;
    const x = tile % size;
    if (x > 0) enqueue(tile - 1);
    if (x < size - 1) enqueue(tile + 1);
    if (tile >= size) enqueue(tile - size);
    if (tile < size * (size - 1)) enqueue(tile + size);
  }
}

/** The eight tiles around a tile, in order round it, so that each shares a side with the next: the four sides at even places. */
const RING_X = Int8Array.of(0, 1, 1, 1, 0, -1, -1, -1);
const RING_Y = Int8Array.of(-1, -1, 0, 1, 1, 1, 0, -1);

/**
 * Whether closing one tile could cut land off, by the tiles around it alone. A walk through the tile goes in from one
 * of its open sides and out by another, and it can go round instead when the two lie in one run of open tiles of the
 * ring around it. So when every open side lies in one run, nothing is cut off, and only otherwise does `divides` need
 * its two walks over the whole map.
 */
function mayDivide(map: TileMap, orders: Orders, x: number, y: number): boolean {
  const { size } = map;
  let open = 0;
  for (let at = 0; at < 8; at++) {
    const rx = x + RING_X[at]!;
    const ry = y + RING_Y[at]!;
    const tile = ry * size + rx;
    if (rx < 0 || ry < 0 || rx >= size || ry >= size || !letsThrough(map, orders, tile)) continue;
    open |= 1 << at;
  }
  if (open === 0xff) return false;
  // Starting after a closed tile, no run of open tiles wraps past the start.
  let start = 0;
  while ((open & (1 << start)) !== 0) start++;
  let run = 0;
  let sideRun = 0;
  for (let step = 1; step <= 8; step++) {
    const at = (start + step) & 7;
    if ((open & (1 << at)) === 0) continue;
    if ((open & (1 << ((at + 7) & 7))) === 0) run++;
    if ((at & 1) !== 0) continue;
    if (sideRun === 0) sideRun = run;
    else if (sideRun !== run) return true;
  }
  return false;
}

function divides(map: TileMap, orders: Orders, x0: number, y0: number, side: number): boolean {
  const { size } = map;
  const { reached } = orders;
  if (side === 1 && !mayDivide(map, orders, x0, y0)) return false;
  reached.fill(0);
  markReach(map, orders, BEFORE);
  // Holding only AFTER, the footprint blocks the second walk and drops out of the check below.
  for (let ty = y0; ty < y0 + side; ty++) reached.fill(AFTER, ty * size + x0, ty * size + x0 + side);
  markReach(map, orders, AFTER);
  return reached.includes(BEFORE);
}

/** Whether a tile holds an unfinished palisade segment, or one that fits earlier in the line being checked. */
function segmentSite(orders: Orders, tile: number): boolean {
  if (orders.held[tile] === 1) return true;
  const slot = orders.siteOf[tile]!;
  return slot >= 0 && orders.sites.kind[slot] === Building.Palisade && orders.sites.state[slot] === SiteState.Site;
}

/**
 * Whether a footprint would take the last free side of a palisade segment that is not finished beside it, so
 * that no builder could stand beside it, or is itself a segment with no free side. A free side is walkable, holds no site, and lies outside the footprint.
 */
function walls(map: TileMap, orders: Orders, x0: number, y0: number, side: number): boolean {
  const { size } = map;
  const inside = (x: number, y: number) => x >= x0 && x < x0 + side && y >= y0 && y < y0 + side;
  const free = (x: number, y: number) => {
    const tile = y * size + x;
    return x >= 0 && y >= 0 && x < size && y < size && !inside(x, y) && walkable(map, tile) && orders.claims[tile] !== Claim.Site && orders.held[tile] !== 1;
  };
  if (side === 1 && !free(x0 + 1, y0) && !free(x0 - 1, y0) && !free(x0, y0 + 1) && !free(x0, y0 - 1)) return true;
  for (let dy = -1; dy <= side; dy++) {
    for (let dx = -1; dx <= side; dx++) {
      if ((dx === -1 || dx === side) === (dy === -1 || dy === side)) continue;
      const x = x0 + dx;
      const y = y0 + dy;
      if (x < 0 || y < 0 || x >= size || y >= size || !segmentSite(orders, y * size + x)) continue;
      if (!free(x + 1, y) && !free(x - 1, y) && !free(x, y + 1) && !free(x, y - 1)) return true;
    }
  }
  return false;
}

/**
 * Why a building of kind `building` anchored on (x, y) is refused, or null if it fits. Checks in order:
 * off-map (any tile of the footprint outside), each tile's problem, uneven (> MAX_SITE_RISE), full (no
 * free slot), divides, walled (it takes the last free side of a palisade segment that is not finished, or is a
 * segment with none of its own).
 */
export function siteRefusal(map: TileMap, orders: Orders, building: Building, x: number, y: number): Refusal | null {
  const { size, heights } = map;
  const { side } = BUILDINGS[building];
  const x0 = footprintStart(x, side);
  const y0 = footprintStart(y, side);
  if (x0 < 0 || y0 < 0 || x0 + side > size || y0 + side > size) return 'off-map';
  let lowest = Infinity;
  let highest = -Infinity;
  for (let ty = y0; ty < y0 + side; ty++) {
    for (let tx = x0; tx < x0 + side; tx++) {
      const tile = ty * size + tx;
      const problem = siteTileProblem(map, orders, tile);
      if (problem) return problem;
      lowest = Math.min(lowest, heights[tile]!);
      highest = Math.max(highest, heights[tile]!);
    }
  }
  if (highest - lowest > MAX_SITE_RISE) return 'uneven';
  if (freeSlot(orders) < 0) return 'full';
  if (divides(map, orders, x0, y0, side)) return 'divides';
  if (walls(map, orders, x0, y0, side)) return 'walled';
  return null;
}

function freeSlots(orders: Orders): number {
  let free = 0;
  for (let slot = 0; slot < MAX_SITES; slot++) if (orders.sites.state[slot] === SiteState.Free) free++;
  return free;
}

/**
 * Calls visit for each tile of a palisade's line on the map, in line order from its first tile, with null where a
 * segment fits and the reason where none does, and returns how many fit, whose tiles it leaves in line order in
 * `lineTiles`. Each tile is checked as `siteRefusal` checks a segment, against the orders and the segments that fit
 * earlier in the line, so that the last tile that would close the way to the camp is refused. applyOrder uses it,
 * and the interface uses it for the drag preview, so the two agree.
 */
export function lineEffect(map: TileMap, orders: Orders, line: Line, visit?: (tile: number, refusal: Refusal | null) => void): number {
  const { size } = map;
  const { held, lineTiles } = orders;
  const free = freeSlots(orders);
  let count = 0;
  for (let index = 0; index < line.tiles; index++) {
    const x = lineX(line, index);
    const y = lineY(line, index);
    if (x < 0 || y < 0 || x >= size || y >= size) continue;
    const tile = y * size + x;
    let refusal = siteRefusal(map, orders, Building.Palisade, x, y);
    if ((refusal === null || refusal === 'divides' || refusal === 'walled') && count >= free) refusal = 'full';
    visit?.(tile, refusal);
    if (refusal !== null) continue;
    held[tile] = 1;
    lineTiles[count++] = tile;
  }
  for (let index = 0; index < count; index++) held[lineTiles[index]!] = 0;
  return count;
}

function placeSite(orders: Orders, building: Building, x: number, y: number): void {
  const { side } = BUILDINGS[building];
  setSite(orders, freeSlot(orders), building, x, y, SiteState.Site);
  const x0 = footprintStart(x, side);
  const y0 = footprintStart(y, side);
  for (let ty = y0; ty < y0 + side; ty++) {
    for (let tx = x0; tx < x0 + side; tx++) setClaim(orders, ty * orders.size + tx, Claim.Site);
  }
}

/**
 * Turns a finished palisade segment that fell back into its site, in the same
 * slot, with no work done and no health, its claim and its switches kept. The
 * tile itself is the simulation's to open.
 */
export function reopenSite(orders: Orders, slot: number): void {
  orders.sites.state[slot] = SiteState.Site;
  orders.sites.work[slot] = 0;
  orders.sites.health[slot] = 0;
  orders.changes.slots[slot] = 1;
}

/** Frees the slot of a finished palisade segment and its tile's claim. The tile itself is the simulation's to open. */
export function removeSegment(orders: Orders, slot: number): void {
  const { sites, size } = orders;
  const tile = sites.y[slot]! * size + sites.x[slot]!;
  setSite(orders, slot, Building.Palisade, sites.x[slot]!, sites.y[slot]!, SiteState.Free);
  setClaim(orders, tile, Claim.None);
}

export function applyOrder(map: TileMap, orders: Orders, command: OrderCommand): OrderOutcome {
  if (command.kind === 'place') {
    const { building, x, y } = command;
    const { name, side } = BUILDINGS[building];
    const refusal = siteRefusal(map, orders, building, x, y);
    if (refusal) return { ok: false, order: name, refusal };
    placeSite(orders, building, x, y);
    return { ok: true, order: name as Exclude<BuildingName, 'palisade'>, tiles: side * side };
  }
  if (command.kind === 'palisade') {
    const line = snapLine(command.x0, command.y0, command.x1, command.y1);
    let first: Refusal = 'off-map';
    let refused = 0;
    const tiles = lineEffect(map, orders, line, (_tile, refusal) => {
      if (refusal === null) return;
      if (refused === 0) first = refusal;
      refused++;
    });
    if (tiles === 0) return { ok: false, order: 'palisade', refusal: first };
    for (let index = 0; index < tiles; index++) {
      const tile = orders.lineTiles[index]!;
      placeSite(orders, Building.Palisade, tile % map.size, Math.floor(tile / map.size));
    }
    return { ok: true, order: 'palisade', tiles, refused };
  }

  const { order, area } = command;
  const rule = AREA_RULES[order];
  const tiles = areaEffect(map, orders, order, area, (tile) => setClaim(orders, tile, rule.claim));
  if (tiles === 0) return { ok: false, order, refusal: rule.refusal };
  if (order === 'cancel') {
    const bounds = clip(map, area);
    for (let slot = 0; slot < orders.sites.used; slot++) {
      if (orders.sites.state[slot] === SiteState.Site && siteTouches(orders.sites, slot, bounds)) {
        setSite(orders, slot, orders.sites.kind[slot] as Building, orders.sites.x[slot]!, orders.sites.y[slot]!, SiteState.Free);
      }
    }
  }
  return { ok: true, order, tiles };
}

/** The claims and sites changed since the last call, and forgets them. */
export function takeOrderChanges(orders: Orders): OrderChanges {
  const { changes, claims: claimed, sites } = orders;
  const claims = new Int32Array(changes.tileCount * 2);
  for (let i = 0; i < changes.tileCount; i++) {
    const tile = changes.tiles[i]!;
    claims[i * 2] = tile;
    claims[i * 2 + 1] = claimed[tile]!;
    changes.listed[tile] = 0;
  }
  changes.tileCount = 0;
  let slots = 0;
  for (let slot = 0; slot < sites.used; slot++) slots += changes.slots[slot]!;
  const changed = new Int32Array(slots * SITE_CHANGE_STRIDE);
  for (let slot = 0, at = 0; slot < sites.used; slot++) {
    if (!changes.slots[slot]) continue;
    changed[at] = slot;
    changed[at + 1] = sites.x[slot]!;
    changed[at + 2] = sites.y[slot]!;
    changed[at + 3] = sites.state[slot]!;
    changed[at + 4] = sites.work[slot]!;
    changed[at + 5] = sites.kind[slot]!;
    changed[at + 6] = sites.places[slot]!;
    changed[at + 7] = sites.switches[slot]!;
    changed[at + 8] = sites.health[slot]!;
    at += SITE_CHANGE_STRIDE;
    changes.slots[slot] = 0;
  }
  return { claims, sites: changed };
}

/**
 * Applies changes taken from another copy of the orders, as the main thread's
 * copy does. Every changed site leaves its old tiles before any takes its new
 * ones, because a site freed and another placed on its tiles arrive together.
 */
export function applyOrderChanges(orders: Orders, { claims, sites }: OrderChanges): void {
  for (let i = 0; i < claims.length; i += 2) orders.claims[claims[i]!] = claims[i + 1]!;
  for (let i = 0; i < sites.length; i += SITE_CHANGE_STRIDE) {
    const slot = sites[i]!;
    const { x, y, kind, state } = orders.sites;
    if (state[slot] !== SiteState.Free) pointFootprint(orders, kind[slot] as Building, x[slot]!, y[slot]!, -1);
  }
  for (let i = 0; i < sites.length; i += SITE_CHANGE_STRIDE) {
    const slot = sites[i]!;
    orders.sites.x[slot] = sites[i + 1]!;
    orders.sites.y[slot] = sites[i + 2]!;
    orders.sites.state[slot] = sites[i + 3]!;
    orders.sites.work[slot] = sites[i + 4]!;
    orders.sites.kind[slot] = sites[i + 5]!;
    orders.sites.places[slot] = sites[i + 6]!;
    orders.sites.switches[slot] = sites[i + 7]!;
    orders.sites.health[slot] = sites[i + 8]!;
    orders.sites.used = Math.max(orders.sites.used, slot + 1);
    if (sites[i + 3] !== SiteState.Free) pointFootprint(orders, sites[i + 5] as Building, sites[i + 1]!, sites[i + 2]!, slot);
  }
}
