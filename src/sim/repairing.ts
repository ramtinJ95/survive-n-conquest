import { besideTile, siteAnchor } from './building';
import { Building, Job, REPAIR_TICKS, SEGMENT_HEALTH } from './buildings';
import { Good, pickUp, putDownHeld, refreshStack, setAsideGoods } from './goods';
import { MAX_SITES, SiteState, setSiteHealth } from './orders';
import { planPath } from './paths';
import type { Sim } from './sim';
import type { TaskKind } from './tasks';
import { type TileSet, createTileSet, nearestOpen, setOpen } from './tileSet';

/** The repair work on the palisade's segments and gates, by slot. */
export interface Repairs {
  /**
   * The tiles of the standing segments and gates open to repair: damaged,
   * repaired by nobody, and with a tile beside them that has a walk to the camp.
   * A game with no damage keeps it empty, so looking for repair work costs nothing.
   */
  readonly open: TileSet;
  /** 1 while a settler holds a segment's repair. */
  readonly taken: Uint8Array;
  /** Ticks of repair work done on each segment by its settler, which start over when he leaves it early. */
  readonly work: Uint8Array;
}

export function createRepairs(size: number): Repairs {
  return { open: createTileSet(size), taken: new Uint8Array(MAX_SITES), work: new Uint8Array(MAX_SITES) };
}

/** Brings a slot's place among the open repairs up to date, after its health, its repairer, or the walks beside it changed. */
export function refreshRepair(sim: Sim, slot: number): void {
  const { orders, repairs } = sim;
  const { sites } = orders;
  const open =
    sites.kind[slot] === Building.Palisade &&
    sites.state[slot] === SiteState.Built &&
    sites.health[slot]! < SEGMENT_HEALTH &&
    repairs.taken[slot] === 0 &&
    besideTile(sim, slot, 0, 0) >= 0;
  setOpen(repairs.open, orders.size, siteAnchor(orders, slot), open);
}

/** The unreserved log nearest a point in a straight line, on the ground or in a stockpile, that a walk from the camp reaches, or -1. Equally near logs go to the lowest tile. */
function nearestLog(sim: Sim, px: number, py: number): number {
  const { goods } = sim;
  const { size } = sim.orders;
  let best = -1;
  let bestDistance = Infinity;
  for (let kept = 0; kept < 2; kept++) {
    const tile = nearestOpen(kept === 0 ? goods.loose[Good.Log - 1]! : goods.stocked[Good.Log - 1]!, size, px, py);
    if (tile < 0) continue;
    const distance = ((tile % size) + 0.5 - px) ** 2 + ((tile - (tile % size)) / size + 0.5 - py) ** 2;
    if (distance < bestDistance || (distance === bestDistance && tile < best)) {
      best = tile;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Takes the repair of the damaged segment or gate nearest the villager, and
 * reserves the log nearest that segment and sends the villager to it. A log no
 * route reaches is set aside, as supplying sets one aside. Hands must be empty.
 */
function take(sim: Sim, id: number): boolean {
  const { villagers, orders, goods, repairs } = sim;
  if (villagers.carried[id] !== Good.None) return false;
  const anchor = nearestOpen(repairs.open, orders.size, villagers.x[id]!, villagers.y[id]!);
  if (anchor < 0) return false;
  const slot = orders.siteOf[anchor]!;
  const x = (anchor % orders.size) + 0.5;
  const y = (anchor - (anchor % orders.size)) / orders.size + 0.5;
  for (;;) {
    const source = nearestLog(sim, x, y);
    if (source < 0) return false;
    if (!planPath(sim, id, source)) {
      setAsideGoods(sim, source);
      continue;
    }
    goods.outbound[source]! += 1;
    refreshStack(sim, source);
    repairs.taken[slot] = 1;
    refreshRepair(sim, slot);
    villagers.taskTile[id] = source;
    villagers.destination[id] = anchor;
    villagers.workTile[id] = source;
    return true;
  }
}

/** The segment still stands: not fallen and not taken down. */
function holds(sim: Sim, id: number): boolean {
  const { sites, siteOf } = sim.orders;
  const anchor = sim.villagers.destination[id]!;
  const slot = anchor < 0 ? -1 : siteOf[anchor]!;
  return slot >= 0 && sites.kind[slot] === Building.Palisade && sites.state[slot] === SiteState.Built;
}

/**
 * Picks the log up and turns the villager toward the tile beside the segment
 * nearest him, or works one tick there. The `REPAIR_TICKS`th brings the
 * segment back to full health and uses the log up.
 */
function work(sim: Sim, id: number): boolean {
  const { villagers, goods, orders, repairs } = sim;
  const slot = orders.siteOf[villagers.destination[id]!]!;
  if (villagers.carried[id] === Good.None) {
    const source = villagers.taskTile[id]!;
    goods.outbound[source]! -= 1;
    villagers.carried[id] = pickUp(sim, source);
    const beside = besideTile(sim, slot, villagers.x[id]!, villagers.y[id]!);
    villagers.workTile[id] = beside;
    return beside < 0 || !planPath(sim, id, beside);
  }
  const done = repairs.work[slot]! + 1;
  if (done < REPAIR_TICKS) {
    repairs.work[slot] = done;
    return false;
  }
  repairs.work[slot] = 0;
  repairs.taken[slot] = 0;
  villagers.carried[id] = Good.None;
  villagers.destination[id] = -1;
  setSiteHealth(orders, slot, SEGMENT_HEALTH);
  refreshRepair(sim, slot);
  sim.tally.segmentsRepaired += 1;
  return true;
}

/**
 * Gives back what the task still holds: the log until it is picked up, or the
 * log in the villager's hands, put down where he stands, and the segment's
 * repair while it stands, whose work starts over.
 */
function release(sim: Sim, id: number): void {
  const { villagers, goods, orders, repairs } = sim;
  if (villagers.destination[id]! < 0) return;
  if (villagers.carried[id] !== Good.None) putDownHeld(sim, id);
  else {
    const source = villagers.taskTile[id]!;
    goods.outbound[source]! -= 1;
    refreshStack(sim, source);
  }
  if (!holds(sim, id)) return;
  const slot = orders.siteOf[villagers.destination[id]!]!;
  repairs.taken[slot] = 0;
  repairs.work[slot] = 0;
  refreshRepair(sim, slot);
}

/** Brings the repair of the segment on a tile up to date, after the walks beside it changed. */
function refresh(sim: Sim, tile: number): void {
  const slot = sim.orders.siteOf[tile]!;
  if (slot >= 0) refreshRepair(sim, slot);
  else setOpen(sim.repairs.open, sim.orders.size, tile, false);
}

const nothing = () => {};

/**
 * Repair of a damaged palisade segment or gate that still stands, by a
 * settler without a job, by day: he fetches a log, works `REPAIR_TICKS` ticks
 * from a tile beside it, and its health is full again. The logs it sets aside
 * open again with supplying's.
 */
export const REPAIRING: TaskKind = { job: Job.None, take, holds, work, release, refresh, reopen: nothing };
