import { TileKind, tileAt } from './map';
import { MAX_SITES, type Orders, SiteSwitch, setSiteSwitch, switchedOn, wantsOpen } from './orders';
import type { Sim } from './sim';
import { openGateTile, shutGateTiles } from './tileChanges';
import { VillagerState } from './villagerState';

/**
 * The palisade's gates. A gate is a finished palisade segment whose Gate
 * switch is on. Its tile follows what the player wants, open when the Gate
 * switch is on and the Closed switch off: an open gate's tile is
 * `TileKind.Gate`, which settlers walk and monsters strike as a segment. A
 * change that stops settlers waits until no villager stands on the tile, and
 * until then the gate is closing: its tile is still `TileKind.Gate`.
 */
export interface Gates {
  /** The first `closingCount` are the slots of the closing gates. */
  readonly closing: Int32Array;
  closingCount: number;
  /** Gate tiles that settlers walk, closing ones among them. */
  open: number;
  /** Scratch for `closeGates`: the tiles of the gates it shuts. Not part of the simulation's state. */
  readonly shut: Int32Array;
}

export function createGates(): Gates {
  return { closing: new Int32Array(MAX_SITES), closingCount: 0, open: 0, shut: new Int32Array(MAX_SITES) };
}

/** A segment's tile, its only one. */
const tileOf = (orders: Orders, slot: number) => orders.sites.y[slot]! * orders.size + orders.sites.x[slot]!;

function closingAt(gates: Gates, slot: number): number {
  for (let at = 0; at < gates.closingCount; at++) if (gates.closing[at] === slot) return at;
  return -1;
}

/** Takes a gate off the closing list. A slot not on it is left as it is. */
export function unlistClosing(gates: Gates, slot: number): void {
  const at = closingAt(gates, slot);
  if (at >= 0) gates.closing[at] = gates.closing[--gates.closingCount]!;
}

/**
 * Brings a finished segment's tile toward what the player wants: a gate the
 * player wants open opens at once, and a gate tile the player wants shut is
 * closing until `closeGates` finds it empty.
 */
function followWish(sim: Sim, slot: number): void {
  const { gates, map, orders } = sim;
  const tile = tileOf(orders, slot);
  if (wantsOpen(orders, slot)) {
    unlistClosing(gates, slot);
    if (map.kinds[tile] === TileKind.Gate) return;
    openGateTile(sim, tile);
    gates.open += 1;
  } else if (map.kinds[tile] === TileKind.Gate && closingAt(gates, slot) < 0) gates.closing[gates.closingCount++] = slot;
}

/**
 * Turns a switch of a finished palisade segment on or off. The Gate switch
 * makes it a gate, open when it is made, and turned off it clears the Closed
 * switch, so the next gate made there is open too. The Closed switch is a
 * gate's alone, and a segment that is no gate refuses it. A change that stops
 * settlers is never refused: it waits as the gate closes.
 */
export function setGateSwitch(sim: Sim, slot: number, which: SiteSwitch, on: boolean): void {
  const { orders } = sim;
  if (which === SiteSwitch.Gate) {
    setSiteSwitch(orders, slot, SiteSwitch.Gate, on);
    if (!on) setSiteSwitch(orders, slot, SiteSwitch.Closed, false);
  } else if (which === SiteSwitch.Closed && switchedOn(orders, slot, SiteSwitch.Gate)) setSiteSwitch(orders, slot, SiteSwitch.Closed, on);
  else return;
  followWish(sim, slot);
}

/** Whether a living villager stands on a tile. */
function standsOn(sim: Sim, tile: number): boolean {
  const { map, villagers } = sim;
  for (let id = 0; id < villagers.count; id++) {
    if (villagers.state[id] !== VillagerState.Dead && tileAt(map, villagers.x[id]!, villagers.y[id]!) === tile) return true;
  }
  return false;
}

/**
 * Shuts every closing gate whose tile no living villager stands on, in one
 * change of the settlers' field, and returns whether any shut, so that the
 * villagers settle. It runs once the villagers moved, so a gate shuts in the
 * tick its last walker steps off it, and the routes are planned again before
 * anyone moves on.
 */
export function closeGates(sim: Sim): boolean {
  const { gates, orders } = sim;
  let shut = 0;
  for (let at = 0; at < gates.closingCount; ) {
    const tile = tileOf(orders, gates.closing[at]!);
    if (standsOn(sim, tile)) {
      at++;
      continue;
    }
    gates.closing[at] = gates.closing[--gates.closingCount]!;
    gates.shut[shut++] = tile;
  }
  if (shut === 0) return false;
  shutGateTiles(sim, gates.shut, shut);
  gates.open -= shut;
  return true;
}
