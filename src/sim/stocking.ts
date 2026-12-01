import { ANYONE, Job, nearestDoor, siteMidX, siteMidY } from './buildings';
import { Good, type Unit, putDownHeld } from './goods';
import { NO_HOME, houseOf, isUnattended, peopleIn } from './households';
import { jobOf } from './jobs';
import { planPath } from './paths';
import type { Sim } from './sim';
import {
  CAMP_STORE,
  DAYS_KEPT_AT_CAMP,
  DAYS_KEPT_AT_HOME,
  MEALS_PER_DAY,
  Wants,
  free,
  limitOf,
  nearestCommonStore,
  nearestWorkshopWith,
  storeDoor,
} from './stores';
import type { TaskKind } from './tasks';

/**
 * The units of food a household's home lacks to hold the meals of the people
 * who live in it for `DAYS_KEPT_AT_HOME`, up to what the house holds, counting
 * the units on their way in. A household must have a home.
 */
export function lacks(sim: Sim, household: number): number {
  const { households, stores } = sim;
  const home = households.home[household]!;
  const wanted = Math.min(DAYS_KEPT_AT_HOME * MEALS_PER_DAY * peopleIn(households, home), limitOf(sim.orders, stores.campLimit, home, Good.Food));
  return wanted - stores.held[Good.Food - 1]![home]! - stores.inbound[Good.Food - 1]![home]!;
}

/**
 * The settlers who eat at the camp: the living members of the households with
 * no home, and while the levy stands the levied men who live in a house.
 */
export const campEaters = (sim: Sim) => sim.households.atCamp + sim.levy.housed;

/**
 * The units of food the camp lacks to hold `DAYS_KEPT_AT_CAMP` of meals for the
 * settlers who eat there, up to what the camp holds, counting the units on
 * their way in.
 */
export function campLacks(sim: Sim): number {
  const { stores } = sim;
  const wanted = Math.min(DAYS_KEPT_AT_CAMP * MEALS_PER_DAY * campEaters(sim), stores.campLimit);
  return wanted - stores.held[Good.Food - 1]![CAMP_STORE]! - stores.inbound[Good.Food - 1]![CAMP_STORE]!;
}

/** The units of firewood a store lacks to be full, counting the units on their way in. */
export function firewoodLacks(sim: Sim, store: number): number {
  const { stores } = sim;
  const index = Good.Firewood - 1;
  return limitOf(sim.orders, stores.campLimit, store, Good.Firewood) - stores.held[index]![store]! - stores.inbound[index]![store]!;
}

const homeOf = (sim: Sim, id: number) => houseOf(sim.households, sim.villagers, id);

/** The square of the straight line from a point to the camp center, or to the middle of the building in a site slot. */
function distanceTo(sim: Sim, store: number, px: number, py: number): number {
  if (store !== CAMP_STORE) return (siteMidX(sim.orders.sites, store) - px) ** 2 + (siteMidY(sim.orders.sites, store) - py) ** 2;
  const { size } = sim.map;
  const camp = sim.flow.goal;
  return ((camp % size) + 0.5 - px) ** 2 + (Math.floor(camp / size) + 0.5 - py) ** 2;
}

/**
 * The store of firewood for store `to` nearest the point: a workshop. A home
 * also takes firewood from the camp while nobody eats and sleeps there, as
 * nothing else would burn it: the nearer of the camp and the workshop, and the
 * workshop when they are equally near.
 */
function firewoodStore(sim: Sim, to: number, px: number, py: number): number {
  const workshop = nearestWorkshopWith(sim, px, py, Good.Firewood);
  if (to === CAMP_STORE || campEaters(sim) > 0 || free(sim.stores, CAMP_STORE, Good.Firewood) <= 0) return workshop;
  if (workshop < 0) return CAMP_STORE;
  return distanceTo(sim, CAMP_STORE, px, py) < distanceTo(sim, workshop, px, py) ? CAMP_STORE : workshop;
}

/**
 * The store a unit of `good` for store `to` comes from, nearest the point
 * (`px`, `py`), measured to the camp center and to a building's middle: a
 * common store for food, which for the camp is a barn, or a workshop for
 * firewood, as `firewoodStore` says, or a house no household lives in, which
 * keeps what its last household left. A house is passed over when no walk
 * reaches its door, and an equally near store comes before it. Returns -1
 * when none has a unit no carrier spoke for.
 */
function sourceOf(sim: Sim, good: Unit, to: number, px: number, py: number): number {
  const store = good === Good.Firewood ? firewoodStore(sim, to, px, py) : nearestCommonStore(sim, px, py, Wants.Unit, Good.Food, to === CAMP_STORE);
  const { vacant, vacantCount } = sim.households;
  if (vacantCount === 0) return store;
  const { sites } = sim.orders;
  let best = store;
  let bestDistance = store < 0 ? Infinity : distanceTo(sim, store, px, py);
  for (let i = 0; i < vacantCount; i++) {
    const slot = vacant[i]!;
    const distance = distanceTo(sim, slot, px, py);
    if (distance < bestDistance && free(sim.stores, slot, good) > 0 && nearestDoor(sim, slot, siteMidX(sites, slot), siteMidY(sites, slot)) >= 0) {
      best = slot;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Sends the villager with empty hands to fetch 1 unit of `good` from the
 * store nearest the point (`px`, `py`) that has one no carrier spoke for, for
 * store `to`, and reserves the unit and its place in `to`. Returns false when
 * no store has one or no walk reaches it.
 */
function fetchFor(sim: Sim, id: number, good: Unit, to: number, px: number, py: number): boolean {
  const { villagers, stores, flow } = sim;
  const from = sourceOf(sim, good, to, px, py);
  if (from < 0) return false;
  const { size } = sim.map;
  const pickup = storeDoor(sim, from, villagers.x[id]!, villagers.y[id]!);
  if (pickup < 0) return false;
  const door = to === CAMP_STORE ? flow.goal : nearestDoor(sim, to, (pickup % size) + 0.5, Math.floor(pickup / size) + 0.5);
  if (door < 0 || !planPath(sim, id, pickup)) return false;
  stores.outbound[good - 1]![from]! += 1;
  stores.inbound[good - 1]![to]! += 1;
  villagers.stockGood[id] = good;
  villagers.fromStore[id] = from;
  villagers.toStore[id] = to;
  villagers.taskTile[id] = pickup;
  villagers.workTile[id] = pickup;
  villagers.destination[id] = door;
  return true;
}

/** The home of household `h` when nobody in it can carry, so the settlers without a job stock it, or NO_HOME. */
function unattendedHome(sim: Sim, h: number): number {
  return isUnattended(sim.households, h) ? sim.households.home[h]! : NO_HOME;
}

/**
 * Sends a villager with empty hands to stock the first store that lacks a
 * unit it can fetch, most urgent first. Food for its household's home comes
 * from the common store or the empty house nearest the home, then firewood for
 * the home from the woodshed or the empty house nearest it, or from the camp
 * while nobody sleeps there and it is nearer. A villager without a job then stocks the homes in which nobody can
 * carry: food for each, the household with the lowest number first, then
 * firewood for each in the same order. Then it keeps the camp stocked for the
 * settlers who sleep there, the levy among them: food from the barn or the empty house nearest
 * the camp, then firewood from the woodshed or the empty house nearest it. The
 * house is the one the villager lives in, its household's or the one it lodges
 * in.
 */
function take(sim: Sim, id: number): boolean {
  const { villagers, households, flow } = sim;
  if (villagers.carried[id] !== Good.None) return false;
  const home = homeOf(sim, id);
  const { sites } = sim.orders;
  if (home !== NO_HOME) {
    const hx = siteMidX(sites, home);
    const hy = siteMidY(sites, home);
    if (lacks(sim, households.householdIn[home]!) > 0 && fetchFor(sim, id, Good.Food, home, hx, hy)) return true;
    if (firewoodLacks(sim, home) > 0 && fetchFor(sim, id, Good.Firewood, home, hx, hy)) return true;
  }
  if (jobOf(sim, id) !== Job.None) return false;
  if (households.unattended > 0) {
    for (let h = 0; h < households.count; h++) {
      const to = unattendedHome(sim, h);
      if (to !== NO_HOME && lacks(sim, h) > 0 && fetchFor(sim, id, Good.Food, to, siteMidX(sites, to), siteMidY(sites, to))) return true;
    }
    for (let h = 0; h < households.count; h++) {
      const to = unattendedHome(sim, h);
      if (to !== NO_HOME && firewoodLacks(sim, to) > 0 && fetchFor(sim, id, Good.Firewood, to, siteMidX(sites, to), siteMidY(sites, to))) return true;
    }
  }
  const { size } = sim.map;
  const cx = (flow.goal % size) + 0.5;
  const cy = Math.floor(flow.goal / size) + 0.5;
  if (campLacks(sim) > 0 && fetchFor(sim, id, Good.Food, CAMP_STORE, cx, cy)) return true;
  return campEaters(sim) > 0 && firewoodLacks(sim, CAMP_STORE) > 0 && fetchFor(sim, id, Good.Firewood, CAMP_STORE, cx, cy);
}

/**
 * The unit still goes to the house the villager lives in, or, while the
 * villager has no job, to the camp or to a home in which nobody can carry. One
 * hired on its way, or bound for a home whose household can carry again or
 * left it, gives the unit up. So does one on its way to take a unit out of an
 * empty house that a household has taken since, which keeps the unit as its
 * own.
 */
function holds(sim: Sim, id: number): boolean {
  const { villagers, households } = sim;
  const from = villagers.fromStore[id]!;
  if (villagers.carried[id] === Good.None && from !== CAMP_STORE && households.householdIn[from] !== -1) return false;
  const to = villagers.toStore[id]!;
  if (to === homeOf(sim, id)) return true;
  if (jobOf(sim, id) !== Job.None) return false;
  if (to === CAMP_STORE) return true;
  const h = households.householdIn[to]!;
  return h >= 0 && unattendedHome(sim, h) === to;
}

/**
 * Takes the unit out of its store and turns the villager toward the door, or
 * puts the unit in the store it goes to there. Neither takes work ticks. A
 * unit with no walk to the door stays in its store.
 */
function work(sim: Sim, id: number): boolean {
  const { villagers, stores, tally } = sim;
  const from = villagers.fromStore[id]!;
  const to = villagers.toStore[id]!;
  const good = villagers.stockGood[id]! as Unit;
  const index = good - 1;
  if (villagers.carried[id] === Good.None) {
    stores.outbound[index]![from]! -= 1;
    villagers.workTile[id] = villagers.destination[id]!;
    if (planPath(sim, id, villagers.workTile[id]!)) {
      stores.held[index]![from]! -= 1;
      villagers.carried[id] = good;
      return false;
    }
    stores.inbound[index]![to]! -= 1;
    villagers.toStore[id] = -1;
    villagers.stockGood[id] = Good.None;
    return true;
  }
  stores.inbound[index]![to]! -= 1;
  stores.held[index]![to]! += 1;
  villagers.carried[id] = Good.None;
  villagers.toStore[id] = -1;
  villagers.stockGood[id] = Good.None;
  const toCamp = to === CAMP_STORE;
  if (good === Good.Firewood) {
    if (toCamp) tally.firewoodToCamp += 1;
    else tally.firewoodHome += 1;
  } else if (toCamp) tally.toCamp += 1;
  else tally.carriedHome += 1;
  return true;
}

/**
 * Gives back what the task still holds: the unit and its place in the store
 * it goes to until it is picked up, and the place after. A unit in the
 * villager's hands is put down where it stands, where it lies on open ground
 * until a settler without a job carries it to a common store with room. Food
 * left there is gone at its second dawn.
 */
function release(sim: Sim, id: number): void {
  const { villagers, stores } = sim;
  const to = villagers.toStore[id]!;
  if (to < 0) return;
  const index = villagers.stockGood[id]! - 1;
  stores.inbound[index]![to]! -= 1;
  villagers.toStore[id] = -1;
  villagers.stockGood[id] = Good.None;
  if (villagers.carried[id] === Good.None) {
    stores.outbound[index]![villagers.fromStore[id]!]! -= 1;
    return;
  }
  putDownHeld(sim, id);
}

const nothing = () => {};

/** Carrying one unit of food or firewood into the villager's home, or into the camp, the most urgent kind of task. */
export const STOCKING: TaskKind = { job: ANYONE, take, holds, work, release, refresh: nothing, reopen: nothing };
