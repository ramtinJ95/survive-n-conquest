import { ageOf } from './sim/aging';
import { kindOf } from './sim/buildings';
import { Good } from './sim/goods';
import { type Readiness, readinessOf } from './sim/readiness';
import type { Side } from './sim/monsters';
import { MAX_SITES, type OrderChanges, type OrderOutcome, takeOrderChanges } from './sim/orders';
import type { Sim, Speed } from './sim/sim';
import { SQUAD_MEN, SquadKind, type Squads } from './sim/squads';
import { takeTileChanges } from './sim/tileChanges';
import type { Villagers } from './sim/villagers';

export interface ClockSnapshot {
  readonly tick: number;
  readonly speed: Speed;
  readonly paused: boolean;
  /** True once the settlement has died out. The clock never moves again. */
  readonly over: boolean;
  /** True from the bell that called the levy to the bell that dismissed it. */
  readonly levyStands: boolean;
}

/**
 * What the worker posts after the clock moves. Positions are pairs of map x and
 * y in tiles, one pair per unit in id order. Every villager column holds the
 * rows of the villagers table in use and no other, so it has one entry for
 * each villager that ever lived on the map.
 */
export interface SimFrame extends ClockSnapshot {
  readonly villagers: Float32Array;
  /** One position pair for every row of the monster table up to the highest that ever held a monster, living or not. */
  readonly monsters: Float32Array;
  /** One `MonsterState` per monster row of `monsters`. A row that is `MonsterState.Gone` holds no monster. */
  readonly monsterStates: Uint8Array;
  /** The health of each monster row of `monsters`. */
  readonly monsterHealth: Uint8Array;
  /** The tick of the latest alarm, or -1, and the `Side` of the camp it named. */
  readonly alarmAt: number;
  readonly alarmSide: Side;
  /** One position pair for every row of the animal table, living or not. */
  readonly animals: Float32Array;
  /** One `AnimalKind` per animal row. */
  readonly animalKinds: Uint8Array;
  /** One `AnimalState` per animal row. A row that is `AnimalState.Gone` holds no animal. */
  readonly animalStates: Uint8Array;
  /** One `Good` per villager in id order: what each one carries. */
  readonly carried: Uint8Array;
  /** One `VillagerState` per villager in id order. A villager in its house at night is `VillagerState.Inside`, on the tile it went in on. */
  readonly states: Uint8Array;
  /** One task column value per villager in id order: `NO_TASK`, or one more than its kind's index in `TASK_KINDS`. */
  readonly tasks: Uint8Array;
  /** The tile of each villager's task in id order, or -1. */
  readonly taskTiles: Int32Array;
  /** The tile each villager carries its unit to in id order, such as the anchor of the site it supplies, or -1. */
  readonly destinations: Int32Array;
  /** One index into `NAMES[sex]` per villager in id order. */
  readonly names: Uint16Array;
  /** One `Sex` per villager in id order. */
  readonly sexes: Uint8Array;
  /** The household of each villager in id order. */
  readonly households: Int16Array;
  /** The site slot of the house each villager lodges in while its household has none, in id order, or `NO_HOME`. */
  readonly lodgings: Int16Array;
  /** 1 for each villager in id order while it is a child, who does no work. */
  readonly children: Uint8Array;
  /** The ids of each villager's mother and of its father in id order, or -1 for a settler the map started with. */
  readonly mothers: Int32Array;
  readonly fathers: Int32Array;
  /** Per household that formed: the site slot of its house, or `NO_HOME`. */
  readonly homes: Int16Array;
  /** Per household that formed, two ids: its couple's man and woman, or `NO_VILLAGER`. */
  readonly couples: Int32Array;
  /** The site slot of the workplace where each villager holds a place in id order, or -1. */
  readonly workplaces: Int16Array;
  /** When each villager took its place, in id order: a higher number came later. 0 for a villager with no place. */
  readonly hired: Uint32Array;
  /** The meals each villager missed in a row, in id order. */
  readonly missedMeals: Uint8Array;
  /** The cold nights each villager had in a row, in id order. */
  readonly coldNights: Uint8Array;
  /** Each villager's health in id order: `VILLAGER_HEALTH` when unhurt, 0 once a shambler killed it. */
  readonly health: Uint8Array;
  /** The `Good` each villager's stocking task carries in id order, or `Good.None`. */
  readonly stockGoods: Uint8Array;
  /** The `Good` each villager wears in id order, `Good.Clothing` or `Good.None`. */
  readonly worn: Uint8Array;
  /** One `Leave` per villager in id order: `Leave.Levy` while it is levied, or `Leave.None`. */
  readonly leaves: Uint8Array;
  /** The `Good` each villager fights with in id order, `Good.Spear` or `Good.None`. */
  readonly weapons: Uint8Array;
  /** The row of the squad each villager serves in, in id order, or -1. */
  readonly squads: Int16Array;
  /** One `SquadKind` per row of the squad table up to the highest that holds a squad. */
  readonly squadKinds: Uint8Array;
  /** The number of each squad row among the levy's squads of this bell, from 1. */
  readonly squadNumbers: Uint16Array;
  /** One `PostKind` per squad row. */
  readonly squadPosts: Uint8Array;
  /** `SQUAD_MEN` entries per squad row, one per place: the villager in it, or -1, and the tile of the line it holds, or -1. */
  readonly squadMen: Int32Array;
  readonly squadTiles: Int32Array;
  /** The levied men, and those of them who hold a spear, while the levy stands, or 0. */
  readonly levyMen: number;
  readonly levyArmed: number;
  /** One `Cause` per villager in id order: what it died of, or `Cause.None` while it lives. */
  readonly causes: Uint8Array;
  /** Each villager's age in whole years in id order: at the frame's tick, or at its death once it died. */
  readonly ages: Uint8Array;
  /** The births, and the deaths of every cause, since the first tick of the calendar year the frame's tick is in. */
  readonly bornThisYear: number;
  readonly diedThisYear: number;
  /** The field tiles that turned ripe at the dawns of the calendar year the frame's tick is in. */
  readonly ripeThisYear: number;
  /** The tick of the frost of the year of the latest dawn, as `FieldTiles.frostAt` holds it. */
  readonly frostAt: number;
  /** The tiles under a field claim. */
  readonly fieldTiles: number;
  /** The field tiles whose crop the frost killed in the calendar year the frame's tick is in. */
  readonly frostLostThisYear: number;
  /** The palisade segments that shamblers' blows felled since the game began. */
  readonly segmentsFallen: number;
  /** Units of food each workplace's workers cut in the calendar year the frame's tick is in, by site slot. */
  readonly workplaceBroughtIn: Uint16Array;
  /** Field tiles whose crop, sown by each farm's farmers, the frost killed in the calendar year the frame's tick is in, by site slot. */
  readonly workplaceLost: Uint16Array;
  /** `workplaceBroughtIn` of the calendar year before, by site slot. */
  readonly workplaceBroughtInLastYear: Uint16Array;
  /** `workplaceLost` of the calendar year before, by site slot. */
  readonly workplaceLostLastYear: Uint16Array;
  /** The food in each store, by store id: a site slot, or `CAMP_STORE`. */
  readonly storeFood: Uint16Array;
  /** The most food the camp holds. */
  readonly campFoodLimit: number;
  /** Units of food on their way into each store, by store id, which count against its room. */
  readonly storeInbound: Uint16Array;
  /** The firewood in each store, by store id. */
  readonly storeFirewood: Uint16Array;
  /** The units of its recipe's output in each finished workshop's store, by site slot, and 0 in every other slot. */
  readonly workshopHeld: Uint16Array;
  /** 1 for each store whose fire burns tonight, by store id. */
  readonly fires: Uint8Array;
  /** 1 for each store whose fire burned in the night that ended at the last dawn, by store id. */
  readonly firesLastNight: Uint8Array;
  /** How ready the settlement is for the cold nights still to come, or null while none is. */
  readonly readiness: Readiness | null;
  /** One `Stop` per site slot: what the worker of the workshop there does, or why it stopped, as its last look for work found. */
  readonly workshopStops: Uint8Array;
  /** 1 per site slot for a workshop whose worker has taken any of its work since the last dawn. */
  readonly workshopWorked: Uint8Array;
  /** The tiles changed since the last frame, as `takeTileChanges` groups them. */
  readonly tiles: Int32Array;
  /** The claims and sites changed since the last frame. */
  readonly orders: OrderChanges;
  /** What became of the order command applied just before this frame. */
  readonly outcome?: OrderOutcome;
}

function positions({ x, y }: { readonly x: Float32Array; readonly y: Float32Array }, count = x.length): Float32Array {
  const pairs = new Float32Array(count * 2);
  for (let id = 0; id < count; id++) {
    pairs[id * 2] = x[id]!;
    pairs[id * 2 + 1] = y[id]!;
  }
  return pairs;
}

function agesOf(villagers: Villagers, tick: number): Uint8Array {
  const ages = new Uint8Array(villagers.count);
  for (let id = 0; id < villagers.count; id++) ages[id] = ageOf(villagers, id, tick);
  return ages;
}

function couplesOf({ households }: Sim): Int32Array {
  const couples = new Int32Array(households.count * 2);
  for (let h = 0; h < households.count; h++) {
    couples[h * 2] = households.man[h]!;
    couples[h * 2 + 1] = households.woman[h]!;
  }
  return couples;
}

/** The rows of the squad table up to the highest that holds a squad. */
function squadRows({ kind }: Squads): number {
  let rows = kind.length;
  while (rows > 0 && kind[rows - 1] === SquadKind.Free) rows--;
  return rows;
}

function workshopHeldOf({ orders, stores }: Sim): Uint16Array {
  const held = new Uint16Array(MAX_SITES);
  for (let i = 0; i < stores.workshopCount; i++) {
    const slot = stores.workshops[i]!;
    held[slot] = stores.held[kindOf(orders.sites, slot).recipe!.output - 1]![slot]!;
  }
  return held;
}

/**
 * The frame the worker posts, copied out of the simulation, and the buffers
 * the post transfers. It takes the tile and order changes, so each change is
 * in exactly one frame.
 */
export function frameOf(sim: Sim, outcome?: OrderOutcome): { readonly frame: SimFrame; readonly transfer: Transferable[] } {
  const { villagers } = sim;
  const { count } = villagers;
  const { squads } = sim;
  const rows = squadRows(squads);
  const frame = {
    tick: sim.tick,
    speed: sim.speed,
    paused: sim.paused,
    over: sim.over,
    levyStands: sim.levy.stands,
    levyMen: sim.levy.men,
    levyArmed: sim.levy.armed,
    villagers: positions(villagers, count),
    monsters: positions(sim.monsters, sim.monsters.used),
    monsterStates: sim.monsters.state.slice(0, sim.monsters.used),
    monsterHealth: sim.monsters.health.slice(0, sim.monsters.used),
    alarmAt: sim.monsters.alarmAt,
    alarmSide: sim.monsters.alarmSide,
    animals: positions(sim.animals),
    animalKinds: sim.animals.kind.slice(),
    animalStates: sim.animals.state.slice(),
    carried: villagers.carried.slice(0, count),
    states: villagers.state.slice(0, count),
    tasks: villagers.task.slice(0, count),
    taskTiles: villagers.taskTile.slice(0, count),
    destinations: villagers.destination.slice(0, count),
    names: villagers.name.slice(0, count),
    sexes: villagers.sex.slice(0, count),
    households: villagers.household.slice(0, count),
    lodgings: villagers.lodging.slice(0, count),
    children: villagers.child.slice(0, count),
    mothers: villagers.mother.slice(0, count),
    fathers: villagers.father.slice(0, count),
    homes: sim.households.home.slice(0, sim.households.count),
    couples: couplesOf(sim),
    workplaces: villagers.workplace.slice(0, count),
    hired: villagers.hired.slice(0, count),
    missedMeals: villagers.missedMeals.slice(0, count),
    coldNights: villagers.coldNights.slice(0, count),
    health: villagers.health.slice(0, count),
    stockGoods: villagers.stockGood.slice(0, count),
    worn: villagers.worn.slice(0, count),
    leaves: villagers.leave.slice(0, count),
    weapons: villagers.weapon.slice(0, count),
    squads: villagers.squad.slice(0, count),
    squadKinds: squads.kind.slice(0, rows),
    squadNumbers: squads.number.slice(0, rows),
    squadPosts: squads.post.slice(0, rows),
    squadMen: squads.men.slice(0, rows * SQUAD_MEN),
    squadTiles: squads.tiles.slice(0, rows * SQUAD_MEN),
    causes: villagers.cause.slice(0, count),
    ages: agesOf(villagers, sim.tick),
    bornThisYear: sim.thisYear.born,
    diedThisYear: sim.thisYear.died,
    ripeThisYear: sim.fields.ripeThisYear,
    frostAt: sim.fields.frostAt,
    fieldTiles: sim.fields.count,
    frostLostThisYear: sim.fields.lostThisYear,
    segmentsFallen: sim.tally.segmentsFallen,
    workplaceBroughtIn: sim.workplaceYears.broughtIn.slice(),
    workplaceLost: sim.workplaceYears.lost.slice(),
    workplaceBroughtInLastYear: sim.workplaceYears.broughtInLastYear.slice(),
    workplaceLostLastYear: sim.workplaceYears.lostLastYear.slice(),
    storeFood: sim.stores.held[Good.Food - 1]!.slice(),
    campFoodLimit: sim.stores.campLimit,
    storeInbound: sim.stores.inbound[Good.Food - 1]!.slice(),
    storeFirewood: sim.stores.held[Good.Firewood - 1]!.slice(),
    workshopHeld: workshopHeldOf(sim),
    fires: sim.stores.burning.slice(),
    firesLastNight: sim.stores.burnedLastNight.slice(),
    readiness: readinessOf(sim),
    workshopStops: sim.workshops.stopped.slice(),
    workshopWorked: sim.workshops.worked.slice(),
    tiles: takeTileChanges(sim),
    orders: takeOrderChanges(sim.orders),
    outcome,
  } satisfies SimFrame;
  const transfer = [
    frame.villagers,
    frame.monsters,
    frame.monsterStates,
    frame.monsterHealth,
    frame.animals,
    frame.animalKinds,
    frame.animalStates,
    frame.carried,
    frame.states,
    frame.tasks,
    frame.taskTiles,
    frame.destinations,
    frame.names,
    frame.sexes,
    frame.households,
    frame.lodgings,
    frame.children,
    frame.mothers,
    frame.fathers,
    frame.homes,
    frame.couples,
    frame.workplaces,
    frame.hired,
    frame.missedMeals,
    frame.coldNights,
    frame.health,
    frame.stockGoods,
    frame.worn,
    frame.leaves,
    frame.weapons,
    frame.squads,
    frame.squadKinds,
    frame.squadNumbers,
    frame.squadPosts,
    frame.squadMen,
    frame.squadTiles,
    frame.causes,
    frame.ages,
    frame.workplaceBroughtIn,
    frame.workplaceLost,
    frame.workplaceBroughtInLastYear,
    frame.workplaceLostLastYear,
    frame.storeFood,
    frame.storeInbound,
    frame.storeFirewood,
    frame.workshopHeld,
    frame.fires,
    frame.firesLastNight,
    frame.workshopStops,
    frame.workshopWorked,
    frame.tiles,
    frame.orders.claims,
    frame.orders.sites,
  ].map((column) => column.buffer as ArrayBuffer);
  return { frame, transfer };
}
