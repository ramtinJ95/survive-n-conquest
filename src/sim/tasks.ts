import { ARMING } from './arming';
import { BUILDING } from './building';
import { ANYONE, EVERYONE, type Job } from './buildings';
import { CARRYING } from './carrying';
import { EATING } from './eating';
import { SOWING } from './fields';
import { FORAGING } from './foraging';
import { GATHERING } from './gathering';
import { CUTTING, FETCHING_CROP } from './harvest';
import { FETCHING_KILL, HUNTING } from './hunting';
import { jobOf, works } from './jobs';
import { sideOf } from './map';
import { type TileArea, clip } from './orders';
import { REPAIRING } from './repairing';
import type { Sim } from './sim';
import { STOCKING } from './stocking';
import { SUPPLYING } from './supplying';
import { NO_TASK } from './villagerState';
import { WEARING } from './wearing';
import { WORKSHOP } from './workshops';


/**
 * One kind of task, such as gathering. A task belongs to one villager from
 * `take` until `release`. Each kind keeps its own state in the simulation and
 * points the villager at its work with the villager's `taskTile`, `workTile`,
 * and route.
 */
export interface TaskKind {
  /** The job a villager must hold to take a task of this kind, `ANYONE` for any villager who works, or `EVERYONE` for a child too. */
  readonly job: Job | typeof ANYONE | typeof EVERYONE;
  /**
   * Finds the open task of this kind nearest the villager in a straight line,
   * reserves it for the villager, and plans the villager's route to its work
   * tile. Returns false when none is open.
   */
  take(sim: Sim, id: number): boolean;
  /** Whether the villager's task still stands, as an order cancelled under it does not. */
  holds(sim: Sim, id: number): boolean;
  /**
   * Brings the villager's route up to date with a work tile that moves, as a
   * stalked deer does, each tick before it walks. Returns false when the task
   * can no longer be done, which ends it. A kind whose work stays put has none.
   */
  follow?(sim: Sim, id: number): boolean;
  /** One tick of work by the villager standing on its work tile. Returns true when the task is over, done or not. */
  work(sim: Sim, id: number): boolean;
  /** Ends the villager's hold on its task and frees what the task reserved. */
  release(sim: Sim, id: number): void;
  /** Brings the tasks on a tile up to date after its order, or the walks to it or beside it, changed. A kind whose tasks belong to no tile has none. */
  refresh?(sim: Sim, tile: number): void;
  /** Opens again every task set aside as out of reach. */
  reopen(sim: Sim): void;
}

/**
 * Every kind of task, most urgent first. An idle villager takes a task of the
 * first kind its job allows that has one open. A kind goes where its urgency
 * puts it, since every reader finds a kind's column value by its place here.
 */
export const TASK_KINDS: readonly TaskKind[] = [EATING, STOCKING, WEARING, BUILDING, REPAIRING, SUPPLYING, CARRYING, GATHERING, FORAGING, FETCHING_KILL, HUNTING, WORKSHOP, SOWING, FETCHING_CROP, CUTTING, ARMING];

/** Scratch for `refreshAroundAll`: the batch in which each tile was last brought up to date, counted in `batches`. Not part of the simulation's state. */
export interface RefreshMarks {
  readonly batch: Uint32Array;
  batches: number;
}

export function createRefreshMarks(tiles: number): RefreshMarks {
  return { batch: new Uint32Array(tiles), batches: 0 };
}

/** The task column value of a levied man's walk to fetch a spear, which the bell gives and no idle villager takes. */
export const ARMING_TASK = TASK_KINDS.indexOf(ARMING) + 1;

/** Whether the villager may hold a task of this kind: anyone may eat, and only a villager who works does anything else, of its job or of any. */
export function allows(sim: Sim, kind: TaskKind, id: number): boolean {
  if (kind.job === EVERYONE) return true;
  return works(sim.villagers, id) && (kind.job === ANYONE || kind.job === jobOf(sim, id));
}

/** Gives the villager a task of the most urgent kind its job allows that has one open. Returns false when no kind has one. */
export function takeTask(sim: Sim, id: number): boolean {
  for (let kind = 0; kind < TASK_KINDS.length; kind++) {
    const taskKind = TASK_KINDS[kind]!;
    if (!allows(sim, taskKind, id) || !taskKind.take(sim, id)) continue;
    sim.villagers.task[id] = kind + 1;
    return true;
  }
  return false;
}

/** Whether the villager's task still stands: its job allows the kind, and the kind holds it, as an order cancelled under it does not. */
export function stands(sim: Sim, id: number): boolean {
  const kind = taskKind(sim, id);
  return allows(sim, kind, id) && kind.holds(sim, id);
}

/** The kind of the villager's task. The villager must hold one. */
export function taskKind(sim: Sim, id: number): TaskKind {
  return TASK_KINDS[sim.villagers.task[id]! - 1]!;
}

/** Releases the villager's task and forgets it, with its route. */
export function endTask(sim: Sim, id: number): void {
  const { villagers } = sim;
  if (villagers.task[id] === NO_TASK) return;
  taskKind(sim, id).release(sim, id);
  villagers.task[id] = NO_TASK;
  villagers.taskTile[id] = -1;
  villagers.workTile[id] = -1;
  villagers.destination[id] = -1;
  villagers.fromStore[id] = -1;
  villagers.toStore[id] = -1;
  villagers.pathLength[id] = 0;
  villagers.pathCursor[id] = 0;
}

/** Brings every kind's tasks up to date on the tiles of an area order, and on `margin` tiles around it. */
export function refreshTasks(sim: Sim, area: TileArea, margin = 0): void {
  const { size } = sim.map;
  const { x0, y0, x1, y1 } = clip(sim.map, area);
  readRefreshes();
  for (let y = Math.max(y0 - margin, 0); y <= Math.min(y1 + margin, size - 1); y++) {
    for (let x = Math.max(x0 - margin, 0); x <= Math.min(x1 + margin, size - 1); x++) {
      refreshTile(sim, y * size + x);
    }
  }
}

/** Opens again every task of every kind that was set aside as out of reach. */
export function reopenTasks(sim: Sim): void {
  for (let kind = 0; kind < TASK_KINDS.length; kind++) TASK_KINDS[kind]!.reopen(sim);
}

/**
 * The refreshes a batch of tiles runs on each tile, read from the kinds as the
 * batch starts: each kind's in kind order, and once where a kind shares the
 * refresh of the kind before it, as carrying shares supplying's, since a
 * refresh reads the tile's state and sets the tile's place in its tasks.
 * Reading them once a batch keeps the call per tile off the kinds' objects.
 */
const refreshes: ((sim: Sim, tile: number) => void)[] = [];
let refreshCount = 0;

function readRefreshes(): void {
  let last: TaskKind['refresh'];
  refreshCount = 0;
  for (let kind = 0; kind < TASK_KINDS.length; kind++) {
    const refresh = TASK_KINDS[kind]!.refresh;
    if (refresh === undefined || refresh === last) continue;
    last = refresh;
    refreshes[refreshCount++] = refresh;
  }
}

/** Brings every kind's tasks on a tile up to date, by the refreshes `readRefreshes` read. */
function refreshTile(sim: Sim, tile: number): void {
  for (let at = 0; at < refreshCount; at++) refreshes[at]!(sim, tile);
}

/**
 * Brings the tasks up to date on `count` tiles of `tiles` and on the tiles
 * beside each, since a villager works a task from its tile or from a tile
 * beside it. Each tile is brought up to date once, however many of the tiles
 * lie beside it, so a closed gate that cuts off the land outside a ring costs
 * one pass over that land.
 */
function refreshAroundAll(sim: Sim, tiles: Int32Array, count: number): void {
  const { size } = sim.map;
  const marks = sim.refreshMarks;
  const batch = ++marks.batches;
  readRefreshes();
  for (let i = 0; i < count; i++) {
    const tile = tiles[i]!;
    const x = tile % size;
    const y = (tile - x) / size;
    for (let side = -1; side < 4; side++) {
      const near = side < 0 ? tile : sideOf(size, x, y, side);
      if (near < 0 || marks.batch[near] === batch) continue;
      marks.batch[near] = batch;
      refreshTile(sim, near);
    }
  }
}

/**
 * Brings the tasks up to date after tiles gained a walk to the camp, as when a
 * rock tile is spent, and opens again every task set aside as out of reach.
 */
export function reachTasks(sim: Sim): void {
  const { flow } = sim;
  refreshAroundAll(sim, flow.gained, flow.gainedCount);
  flow.gainedCount = 0;
  reopenTasks(sim);
}

/** Brings the tasks up to date after tiles lost their walk to the camp, as under a finished house and on the land it cut off. */
export function loseTasks(sim: Sim): void {
  const { flow } = sim;
  refreshAroundAll(sim, flow.lost, flow.lostCount);
  flow.lostCount = 0;
}
