import { GROWN_AGE, ageAt } from './aging';
import { ARMING } from './arming';
import { isDawn, isNight } from './daylight';
import { Good, putDownHeld } from './goods';
import { NO_HOME, houseOf } from './households';
import { fillPlaces } from './jobs';
import { Sex } from './names';
import { SiteSwitch, switchedOn } from './orders';
import type { Sim } from './sim';
import { endLevySquads, joinSquad, leaveSquad } from './squads';
import { ARMING_TASK, endTask } from './tasks';
import { Leave, VillagerState } from './villagerState';
import { nightfall } from './villagers';

/**
 * The levy: whether it stands, from the bell that called it to the bell that
 * dismisses it, and its counts as `muster` last took them. The men themselves
 * are the villagers whose `leave` is `Leave.Levy`.
 */
export interface Levy {
  stands: boolean;
  /** The levied men, those of them who hold a spear, and those who live in a house, so the camp is stocked for them too. */
  men: number;
  armed: number;
  housed: number;
}

export function createLevy(): Levy {
  return { stands: false, men: 0, armed: 0, housed: 0 };
}

/** Whether the bell calls the villager: a living man aged `GROWN_AGE` or more whose workplace is not exempt, or who has none. */
export function eligible(sim: Sim, id: number): boolean {
  const { villagers } = sim;
  if (villagers.state[id] === VillagerState.Dead || villagers.sex[id] !== Sex.Man || ageAt(villagers, id, sim.tick) < GROWN_AGE) return false;
  const workplace = villagers.workplace[id]!;
  return workplace < 0 || !switchedOn(sim.orders, workplace, SiteSwitch.Exempt);
}

/**
 * Calls a man to the levy. He ends his task, puts down what he carries, and
 * walks to the nearest spearmaker's hut that holds a spear when he holds none,
 * or to the camp when he holds one or none is left. His place stays his. He
 * joins a squad of the levy, by `joinSquad`.
 */
function call(sim: Sim, id: number): void {
  const { villagers } = sim;
  endTask(sim, id);
  if (villagers.carried[id] !== Good.None) putDownHeld(sim, id);
  villagers.leave[id] = Leave.Levy;
  villagers.foe[id] = -1;
  villagers.state[id] = VillagerState.Marching;
  villagers.targetX[id] = villagers.x[id]!;
  villagers.targetY[id] = villagers.y[id]!;
  villagers.workTile[id] = -1;
  villagers.pathLength[id] = 0;
  villagers.pathCursor[id] = 0;
  joinSquad(sim, id);
  if (ARMING.take(sim, id)) {
    villagers.task[id] = ARMING_TASK;
    villagers.state[id] = VillagerState.Walking;
  }
}

/**
 * Ends a man's leave where he stands. He goes back to the place he kept, or
 * comes back with no job if he lost it, and keeps his spear. His place in his
 * squad empties. By day he is idle until his next look for work. By night he goes home, or to the camp, as at a
 * dusk, so a dawn that finds him on the way judges him as one who never came
 * home, and a man whose night was judged at the camp keeps that judgement.
 */
function release(sim: Sim, id: number): void {
  const { villagers } = sim;
  endTask(sim, id);
  leaveSquad(sim, id);
  villagers.leave[id] = Leave.None;
  villagers.foe[id] = -1;
  villagers.state[id] = VillagerState.Idle;
  villagers.targetX[id] = villagers.x[id]!;
  villagers.targetY[id] = villagers.y[id]!;
  villagers.workTile[id] = -1;
  villagers.pathLength[id] = 0;
  villagers.pathCursor[id] = 0;
  // The dawn's own step judges the night just ended, so a man released before it is still out in that night.
  if (isNight(sim.tick) || isDawn(sim.tick)) nightfall(sim, id);
}

/**
 * Keeps the levy to the rule while it stands, before any villager moves in a
 * tick: it calls every man who is eligible and not yet levied, as one who just
 * turned `GROWN_AGE` or whose building is no longer exempt, sends home every
 * levied man who no longer is, as one whose building the player exempted, and
 * counts the levy.
 */
export function muster(sim: Sim): void {
  const { villagers, levy } = sim;
  let men = 0;
  let armed = 0;
  let housed = 0;
  for (let id = 0; id < villagers.count; id++) {
    if (villagers.state[id] === VillagerState.Dead) continue;
    const levied = villagers.leave[id] === Leave.Levy;
    const called = eligible(sim, id);
    if (called && !levied) call(sim, id);
    else if (levied && !called) release(sim, id);
    if (!called) continue;
    men++;
    if (villagers.weapon[id] === Good.Spear) armed++;
    if (houseOf(sim.households, villagers, id) !== NO_HOME) housed++;
  }
  levy.men = men;
  levy.armed = armed;
  levy.housed = housed;
}

/** Ends the levy and its squads: every levied man goes back as `release` says, and a man who had no job is free for an open place again. */
function dismiss(sim: Sim): void {
  const { villagers, levy } = sim;
  for (let id = 0; id < villagers.count; id++) if (villagers.leave[id] === Leave.Levy) release(sim, id);
  endLevySquads(sim);
  levy.stands = false;
  levy.men = 0;
  levy.armed = 0;
  levy.housed = 0;
  fillPlaces(sim);
}

/** The bell: it calls the levy, or dismisses it while it stands. */
export function ringBell(sim: Sim): void {
  if (sim.levy.stands) {
    dismiss(sim);
    return;
  }
  sim.levy.stands = true;
  muster(sim);
}
