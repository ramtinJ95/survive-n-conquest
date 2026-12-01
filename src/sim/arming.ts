import { ANYONE } from './buildings';
import { Good } from './goods';
import { tileAt } from './map';
import { planPath } from './paths';
import type { Sim } from './sim';
import { nearestWorkshopWith, storeDoor } from './stores';
import type { TaskKind } from './tasks';
import { Leave } from './villagerState';

const SPEAR = Good.Spear - 1;

/**
 * Sends a levied man who holds no spear to the door of the spearmaker's hut
 * nearest him in a straight line that holds a spear no other villager has
 * spoken for, and speaks for the spear. Anyone else takes no such task, so the
 * kind is never one an idle villager finds: only the bell gives it.
 */
function take(sim: Sim, id: number): boolean {
  const { villagers, stores, flow, map } = sim;
  if (villagers.leave[id] !== Leave.Levy || villagers.weapon[id] !== Good.None) return false;
  const x = villagers.x[id]!;
  const y = villagers.y[id]!;
  if (flow.walk[tileAt(map, x, y)] === Infinity) return false;
  const hut = nearestWorkshopWith(sim, x, y, Good.Spear);
  if (hut < 0) return false;
  const door = storeDoor(sim, hut, x, y);
  if (door < 0 || !planPath(sim, id, door)) return false;
  stores.outbound[SPEAR]![hut]! += 1;
  villagers.fromStore[id] = hut;
  villagers.taskTile[id] = door;
  villagers.workTile[id] = door;
  return true;
}

/** The fetch stands while the man is levied and the hut still holds the spear spoken for. */
function holds(sim: Sim, id: number): boolean {
  return sim.villagers.leave[id] === Leave.Levy && sim.stores.held[SPEAR]![sim.villagers.fromStore[id]!]! > 0;
}

/** Takes the spear out of the hut at the door. It takes no work ticks, and the man holds it from then until he dies. */
function work(sim: Sim, id: number): boolean {
  const { villagers, stores } = sim;
  const hut = villagers.fromStore[id]!;
  stores.outbound[SPEAR]![hut]! -= 1;
  stores.held[SPEAR]![hut]! -= 1;
  villagers.fromStore[id] = -1;
  villagers.weapon[id] = Good.Spear;
  return true;
}

/** Gives back the spear when the man did not take it. */
function release(sim: Sim, id: number): void {
  const { villagers, stores } = sim;
  const hut = villagers.fromStore[id]!;
  if (hut < 0) return;
  stores.outbound[SPEAR]![hut]! -= 1;
  villagers.fromStore[id] = -1;
}

const nothing = () => {};

/** A levied man walking to a spearmaker's hut to take a spear, the last kind, which no idle villager is offered. */
export const ARMING: TaskKind = { job: ANYONE, take, holds, work, release, refresh: nothing, reopen: nothing };

