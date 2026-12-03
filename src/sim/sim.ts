import { WORK_AGE, bornAt, lifeSpan, startingAge } from './aging';
import { type Animals, createAnimals, moveAnimals } from './animals';
import { type SiteTasks, createSiteTasks, resetSite, takeDownSegment } from './building';
import { TICKS_PER_SECOND, startsYear } from './calendar';
import { campTile } from './camp';
import { type Regions, createRegions, strike } from './combat';
import { isDawn, isNight } from './daylight';
import { DAWN } from './dawn';
import { VILLAGER_ROWS } from './villagerState';
import { type FlowField, createFlowField } from './flowField';
import { type Fields, createFields } from './fields';
import { type Foraging, createForaging } from './foraging';
import { frost, frostTick } from './frost';
import { type Gates, closeGates, createGates } from './gates';
import { type Gathering, createGathering } from './gathering';
import { type GoodsState, type PutDownSearch, createGoodsState, createPutDownSearch, refreshStack, spoilGoods } from './goods';
import { type Households, MAX_HOUSEHOLDS, NO_HOME, NO_VILLAGER, addMember, createHouseholds, formHousehold } from './households';
import { type Grid, createGrid, gridVillagers } from './grid';
import { type Hunting, createHunting } from './hunting';
import { setPlaces, setSwitch } from './jobs';
import { type Levy, createLevy, ringBell } from './levy';
import { type TileMap, copyMap } from './map';
import { MAX_MONSTERS, type Monsters, createMonsters, moveMonsters } from './monsters';
import { MAX_SITES, type OrderCommand, type OrderOutcome, type Orders, type SiteSwitch, applyOrder, createOrders } from './orders';
import { type PathSearch, createPathSearch } from './paths';
import { type Repairs, createRepairs } from './repairing';
import { CAMP_FOOD, type Stores, createStores } from './stores';
import { type Squads, createSquads, postSquad, unpostSquad } from './squads';
import { type RefreshMarks, createRefreshMarks, reachTasks, refreshTasks, reopenTasks } from './tasks';
import { Sex, freeName } from './names';
import { type LostLand, type TileChanges, createLostLand, createTileChanges } from './tileChanges';
import { type Villagers, addVillager, createVillagers, moveVillagers, settleShutGates, startingNames, stopFallenTasks } from './villagers';
import { type WorkplaceYears, createWorkplaceYears, turnWorkplaceYears } from './workplaceYears';
import { type Workshops, createWorkshops } from './workshops';

export const SPEEDS = [1, 2, 4, 8] as const;
export type Speed = (typeof SPEEDS)[number];

export type Command =
  | { readonly kind: 'togglePause' }
  | { readonly kind: 'setSpeed'; readonly speed: Speed }
  // The places of the finished workplace in `slot` that the player wants filled.
  | { readonly kind: 'setPlaces'; readonly slot: number; readonly places: number }
  // A switch of the finished workplace in `slot`, on or off.
  | { readonly kind: 'setSwitch'; readonly slot: number; readonly switch: SiteSwitch; readonly on: boolean }
  // The bell: it calls the levy, or dismisses it while it stands.
  | { readonly kind: 'ringBell' }
  // Takes down the finished palisade segment in `slot`.
  | { readonly kind: 'removeSegment'; readonly slot: number }
  // Posts the squad in row `squad` at the gate, gap or section of the palisade beside tile (x, y), or on open ground there.
  | { readonly kind: 'postSquad'; readonly squad: number; readonly x: number; readonly y: number }
  // Takes the squad in row `squad` off its post.
  | { readonly kind: 'unpostSquad'; readonly squad: number }
  | OrderCommand;

/** A settler of a stated age in whole years on day 1, with a stated life span or, without one, the seed's. */
export interface StartingSettler {
  readonly sex: Sex;
  readonly age: number;
  readonly span?: number;
}

/**
 * A starting household: its couple, a man and then a woman, and then the
 * couple's children, in id order. `dawnsSeen` is how many dawns it has seen
 * before the map's first tick, 0 when left out.
 */
export interface StartingHousehold {
  readonly members: readonly StartingSettler[];
  readonly dawnsSeen?: number;
}

/** The design's cap on the settlers alive at once. */
export const MOST_LIVING = 1500;

/** A night of the benchmark: at the dusk of day index `day`, 0 for day 1, `strays` come out by the rules of every stray, and no other night brings any. */
export interface StrayNight {
  readonly day: number;
  readonly strays: number;
}

/** A `strayNight` that brings no stray on any night. */
export const NO_STRAYS: StrayNight = { day: -1, strays: 0 };

export interface Population {
  readonly villagers: number;
  /** Monsters that walk to the camp and come back in at the map's edge without end, the benchmark's load. Strays come out at night in every game. */
  readonly monsters: number;
  /** In place of the strays that the seed draws for each night. Only the benchmark and a verification page set it. */
  readonly strayNight?: StrayNight;
  /** Marks every tree and every rock tile on the map at the start, through the same orders a player gives. */
  readonly markAll?: boolean;
  /** The food the camp starts with, `CAMP_FOOD` when left out. A start above `CAMP_FOOD_LIMIT` raises what the camp holds to it. */
  readonly campFood?: number;
  /** False leaves the map without animals, from the start and at every dawn. A test page uses it to keep a scene still. */
  readonly animals?: boolean;
  /**
   * Starting households of stated settlers in place of the seed's, household
   * `h` taking the next ids in order. `villagers` is their number. Only a
   * verification page and the benchmark set it.
   */
  readonly settlers?: readonly StartingHousehold[];
  /** The most settlers alive at once, `MOST_LIVING` when left out. No child is born while this many live. */
  readonly mostLiving?: number;
}

/**
 * The load the performance budget is set for: a full city at work under a late
 * assault. The camp's food lasts the benchmark's dusks of days 1 to 3 and the
 * stocking of its homes, and runs out at the dusk of day 4, the last one the
 * benchmark measures, so some villagers go hungry there. On seed 7 a camp with
 * plenty had given out 4,785 units on the 256 map and 4,099 on the 512 map
 * before that dusk, and 5,997 and 5,092 by the end of the measured ticks. Its
 * cap on the living stands above the design's, as the stage 5 brief sets it.
 */
export const BENCHMARK_POPULATION: Population = { villagers: 1500, monsters: 3000, markAll: true, campFood: 4900, mostLiving: 1600 };
/** A new game: a few settlers at the camp and nothing else. */
export const SETTLERS: Population = { villagers: 8, monsters: 0 };
export const NOBODY: Population = { villagers: 0, monsters: 0 };

const MEMBER = /^([mw])(\d{1,2})(?::(\d{1,2}))?$/;
const DAWNS_SEEN = /^\d{1,3}$/;

/**
 * The `settlers` URL setting: households separated by `;`, members by `,`. A
 * member is `m` or `w`, its age in whole years, and optionally `:` and its life
 * span, as in `m70:70,w66;m24,w22:75`. Each household is a man and then a
 * woman, its couple, and then the couple's children, as in `m30,w28,w5,m2`. A
 * household may end in `@` and the dawns it has seen before the map's first
 * tick, as in `m30,w28@6`. An age is 0 to 99, a span 1 to 99, and the dawns 0
 * to 999. Anything else returns null, and the setting is ignored.
 */
export function parseSettlers(text: string | null): StartingHousehold[] | null {
  if (!text) return null;
  const households: StartingHousehold[] = [];
  for (const part of text.split(';')) {
    const [list, seen, extra] = part.split('@');
    if (extra !== undefined || (seen !== undefined && !DAWNS_SEEN.test(seen))) return null;
    const members: StartingSettler[] = [];
    for (const member of list!.split(',')) {
      const match = MEMBER.exec(member);
      if (!match) return null;
      const span = match[3] === undefined ? undefined : Number(match[3]);
      if (span === 0) return null;
      const sex = match[1] === 'm' ? Sex.Man : Sex.Woman;
      members.push(span === undefined ? { sex, age: Number(match[2]) } : { sex, age: Number(match[2]), span });
    }
    if (members.length < 2 || members[0]!.sex !== Sex.Man || members[1]!.sex !== Sex.Woman) return null;
    households.push(seen === undefined ? { members } : { members, dawnsSeen: Number(seen) });
  }
  return households.length > MAX_HOUSEHOLDS ? null : households;
}

/**
 * The population for the `swarm` URL setting: `on` for the benchmark load,
 * `off` for none, and the settlers for anything else. The `food` setting, a
 * whole number, sets the camp's starting food. Anything else leaves it at the
 * population's own. Parsed `settlers` replace the seed's starting settlers,
 * for the settlers only. `strays` set to `off` brings no stray on any night.
 */
export function populationFor(
  swarm: string | null,
  food: string | null = null,
  deer: string | null = null,
  settlers: readonly StartingHousehold[] | null = null,
  strays: string | null = null,
): Population {
  const base = swarm === 'on' ? BENCHMARK_POPULATION : swarm === 'off' ? NOBODY : SETTLERS;
  const stated = base === SETTLERS && settlers !== null;
  const population = stated ? { ...base, villagers: settlers.reduce((sum, { members }) => sum + members.length, 0), settlers } : base;
  const campFood = food !== null && /^\d{1,5}$/.test(food) ? Number(food) : NaN;
  const fed = campFood <= 0xffff ? { ...population, campFood } : population;
  const wild = deer === 'off' ? { ...fed, animals: false } : fed;
  return strays === 'off' ? { ...wild, strayNight: NO_STRAYS } : wild;
}

/** Work completed since the simulation started. Nothing in the simulation reads it. The benchmark and the tests do. */
export interface Tally {
  felled: number;
  quarried: number;
  /** Units a villager carried onto a stockpile tile. Stone quarried onto one is not counted. */
  stocked: number;
  delivered: number;
  built: number;
  meals: number;
  /** Meals missed: at dusk with an empty store, or by a villager that did not come home. */
  missed: number;
  /** Units of food carried from a common store into a home. */
  carriedHome: number;
  died: number;
  /** Villagers killed by a shambler, and shamblers killed by villagers. */
  killed: number;
  shamblersKilled: number;
  /** Units of food a forager picked. */
  foraged: number;
  /** Units of food a forager put into a store. */
  foragedIn: number;
  /** Units of food a settler without a job carried from the ground into a store. */
  fromGround: number;
  /** Units of food carried from a barn into the camp for the households that live there. */
  toCamp: number;
  /** Shots hunters took, and those that hit, each a kill. */
  shots: number;
  kills: number;
  /** Units of food the kills left on the ground. */
  hunted: number;
  /** Units of food a hunter carried into a store. A settler without a job who carries a kill's food counts in `fromGround`. */
  huntedIn: number;
  /** Hides the kills left on the ground. */
  hides: number;
  /** Units of food gone from open ground at a dawn. */
  spoiled: number;
  /** Batches workers finished at workshops, such as the logs a woodcutter split. */
  batches: number;
  /** Units of output those batches made, such as firewood. */
  made: number;
  /** Villagers killed by a third missed meal in a row, by a third cold night in a row, and by old age. */
  starved: number;
  froze: number;
  oldAge: number;
  /** Cold nights villagers had. */
  coldNights: number;
  /** Fires lit on cold nights, and the firewood they burnt. */
  fires: number;
  burnt: number;
  /** Units of firewood carried from a woodshed into a home, and into the camp. */
  firewoodHome: number;
  firewoodToCamp: number;
  /** Pieces of clothing villagers took from a tailor's hut and put on. */
  dressed: number;
  /** Children born. */
  births: number;
  /** Households formed at a dawn by two single settlers. */
  paired: number;
  /** Settlers whose partner had died who paired again at a dawn. */
  widowedPaired: number;
  /** Children who started to work. */
  startedWork: number;
  /** Field tiles a farmer sowed. */
  sown: number;
  /** Sown field tiles that turned ripe at a dawn. */
  ripened: number;
  /** Ripe field tiles a farmer cut. */
  cut: number;
  /** Units of food the cut tiles left on the ground. */
  reaped: number;
  /** Units of food a farmer carried into a store. A settler without a job who carries cut food counts in `fromGround` and `fromFields`. */
  reapedIn: number;
  /** Units of food a settler without a job carried from a field tile into a store, also counted in `fromGround`. */
  fromFields: number;
  /** Units of food gone from a field tile at a dawn, also counted in `spoiled`. */
  spoiledOnFields: number;
  /** Field tiles whose crop the frost killed. */
  lost: number;
  /** Palisade segments that shamblers' blows felled. */
  segmentsFallen: number;
  /** Damaged palisade segments settlers repaired, each with 1 log. */
  segmentsRepaired: number;
}

export interface Sim {
  readonly seed: number;
  /** The simulation's own copy of the map. Only the simulation changes it, and `takeTileChanges` reports each change. */
  readonly map: TileMap;
  readonly camp: number;
  /** Routes to the camp, for the villagers and for the benchmark's looping monsters. */
  readonly flow: FlowField;
  /**
   * Routes to the camp for a shambler's walk in, its chase round what blocks
   * it, and a stray's spawn rule. It crosses the palisade's segments at a cost,
   * so it reaches the camp from all the land that reaches it however the
   * palisade is drawn.
   */
  readonly monsterFlow: FlowField;
  /** 1 on each tile where a finished palisade segment or gate stands, shared with `monsterFlow`. */
  readonly segments: Uint8Array;
  readonly gates: Gates;
  /** Scratch for the side rule of a shambler's victim. Not part of the simulation's state. */
  readonly regions: Regions;
  /** The regions of the land settlers walk, open gates included, for a villager that closed gates shut out. */
  readonly landRegions: Regions;
  readonly tileChanges: TileChanges;
  readonly villagers: Villagers;
  readonly households: Households;
  readonly monsters: Monsters;
  readonly strayNight: StrayNight | null;
  readonly animals: Animals;
  /** Every living villager, built each tick once the villagers moved. */
  readonly villagerGrid: Grid;
  /** Every shambler walking or attacking, built at the end of the monsters' move. */
  readonly shamblerGrid: Grid;
  readonly orders: Orders;
  readonly siteTasks: SiteTasks;
  readonly repairs: Repairs;
  readonly gathering: Gathering;
  readonly foraging: Foraging;
  readonly fields: Fields;
  readonly hunting: Hunting;
  readonly workshops: Workshops;
  readonly goods: GoodsState;
  readonly stores: Stores;
  readonly putDownSearch: PutDownSearch;
  readonly pathSearch: PathSearch;
  readonly lostLand: LostLand;
  readonly refreshMarks: RefreshMarks;
  /** Scratch for `fillPlaces`: the workers it counts at each site slot. Not part of the simulation's state. */
  readonly workers: Uint8Array;
  readonly tally: Tally;
  /** The births and the deaths of every cause since the first tick of the calendar year the clock is in. */
  readonly thisYear: { born: number; died: number };
  readonly workplaceYears: WorkplaceYears;
  readonly levy: Levy;
  readonly squads: Squads;
  tick: number;
  /** Dawns passed since the start. */
  dawns: number;
  /** Places at workplaces taken since the start, so each hire has its own number. */
  hires: number;
  /** Villagers alive. */
  living: number;
  /** No child is born while this many villagers live. */
  readonly mostLiving: number;
  /** True once the last villager died. The clock stops for good. A simulation that started with nobody is never over. */
  over: boolean;
  speed: Speed;
  paused: boolean;
}

/**
 * The households a map starts with, as stated or, by default, by the seed:
 * villagers `2h`, a man, and `2h + 1`, a woman, form household `h`, and with
 * an odd count the last household is one man. Each has the age and the life
 * span the seed draws for its id. Stated settlers take their stated ages, and
 * their stated spans or the seed's.
 */
function startingHouseholds(seed: number, population: Population): readonly StartingHousehold[] {
  if (population.settlers) return population.settlers;
  return Array.from({ length: Math.ceil(population.villagers / 2) }, (_, h) => {
    const man = { sex: Sex.Man, age: startingAge(seed, 2 * h) };
    const woman = { sex: Sex.Woman, age: startingAge(seed, 2 * h + 1) };
    return { members: 2 * h + 1 < population.villagers ? [man, woman] : [man] };
  });
}

/**
 * Adds the starting households, each formed with its couple before the map's
 * first tick, with its children after them. The couple of household `h` take
 * the seed's starting names of household `h`. A child takes a name no member
 * before it bears, and the couple as its parents. A member younger than
 * `WORK_AGE` is a child.
 */
function settle(seed: number, population: Population, map: TileMap, flow: FlowField, villagers: Villagers, households: Households): void {
  const names = startingNames(seed);
  startingHouseholds(seed, population).forEach(({ members, dawnsSeen = 0 }, h) => {
    const ids: number[] = [];
    const taken = [0, 0];
    for (const { sex, age, span } of members) {
      const id = villagers.count;
      const couple = ids.length < 2;
      const name = couple ? names[sex][h % names[sex].length]! : freeName(seed, id, sex, taken[sex]!);
      taken[sex] = taken[sex]! | (1 << name);
      const parents = couple ? { mother: -1, father: -1 } : { mother: ids[1]!, father: ids[0]! };
      if (addVillager(villagers, map, flow, { sex, household: h, name, born: bornAt(age), span: span ?? lifeSpan(seed, id), child: age < WORK_AGE, ...parents }) < 0) {
        throw new Error(`more starting settlers than the ${VILLAGER_ROWS} rows of the villagers table`);
      }
      ids.push(id);
    }
    if (formHousehold(households, villagers, ids[0]!, ids[1] ?? NO_VILLAGER, NO_HOME, -dawnsSeen) < 0) throw new Error(`more than ${MAX_HOUSEHOLDS} starting households`);
    for (const id of ids.slice(2)) addMember(households, villagers, h, id);
  });
}

/** Starts a simulation on its own copy of the map, so the caller's map never changes. */
export function createSim(source: TileMap, population: Population): Sim {
  const map = copyMap(source);
  const camp = campTile(map);
  const flow = createFlowField(map, camp);
  const segments = new Uint8Array(map.size * map.size);
  const villagers = createVillagers();
  const households = createHouseholds();
  settle(map.seed, population, map, flow, villagers, households);
  const sim: Sim = {
    seed: map.seed,
    map,
    camp,
    flow,
    monsterFlow: createFlowField(map, camp, segments),
    segments,
    gates: createGates(),
    regions: createRegions(map.size * map.size),
    landRegions: createRegions(map.size * map.size),
    tileChanges: createTileChanges(map.size * map.size),
    villagers,
    households,
    monsters: createMonsters(map, flow, population.monsters),
    strayNight: population.strayNight ?? null,
    animals: createAnimals(map, population.animals ?? true),
    villagerGrid: createGrid(map.size, VILLAGER_ROWS),
    shamblerGrid: createGrid(map.size, MAX_MONSTERS),
    orders: createOrders(map, camp),
    siteTasks: createSiteTasks(map.size),
    repairs: createRepairs(map.size),
    gathering: createGathering(map),
    foraging: createForaging(map.size * map.size),
    fields: createFields(map.size, frostTick(map.seed, 0)),
    hunting: createHunting(),
    workshops: createWorkshops(),
    goods: createGoodsState(map.size),
    stores: createStores(population.campFood ?? CAMP_FOOD),
    putDownSearch: createPutDownSearch(map.size * map.size),
    pathSearch: createPathSearch(map.size * map.size),
    lostLand: createLostLand(map.size * map.size),
    refreshMarks: createRefreshMarks(map.size * map.size),
    workers: new Uint8Array(MAX_SITES),
    tally: {
      felled: 0, quarried: 0, stocked: 0, delivered: 0, built: 0, meals: 0, missed: 0, carriedHome: 0, died: 0,
      foraged: 0, foragedIn: 0, fromGround: 0, toCamp: 0, shots: 0, kills: 0, hunted: 0, huntedIn: 0, hides: 0, spoiled: 0,
      batches: 0, made: 0, starved: 0, froze: 0, oldAge: 0, coldNights: 0, fires: 0, burnt: 0, firewoodHome: 0, firewoodToCamp: 0, dressed: 0, births: 0,
      paired: 0,
      widowedPaired: 0,
      startedWork: 0,
      sown: 0,
      ripened: 0,
      cut: 0,
      reaped: 0,
      reapedIn: 0,
      fromFields: 0,
      spoiledOnFields: 0,
      lost: 0,
      killed: 0,
      shamblersKilled: 0,
      segmentsFallen: 0,
      segmentsRepaired: 0,
    },
    thisYear: { born: 0, died: 0 },
    workplaceYears: createWorkplaceYears(),
    levy: createLevy(),
    squads: createSquads(map.size * map.size),
    tick: 0,
    dawns: 0,
    hires: 0,
    living: villagers.count,
    mostLiving: population.mostLiving ?? MOST_LIVING,
    over: false,
    speed: 1,
    paused: false,
  };
  for (let tile = 0; tile < map.size * map.size; tile++) refreshStack(sim, tile);
  if (population.markAll) {
    const whole = { x0: 0, y0: 0, x1: map.size - 1, y1: map.size - 1 };
    applyCommand(sim, { kind: 'markArea', order: 'chop', area: whole });
    applyCommand(sim, { kind: 'markArea', order: 'quarry', area: whole });
  }
  return sim;
}

/** Returns what became of an order or a post, and nothing for a clock command, a change of places or switches, or the bell. */
export function applyCommand(sim: Sim, command: Command): OrderOutcome | undefined {
  switch (command.kind) {
    case 'togglePause':
      if (!sim.over) sim.paused = !sim.paused;
      return;
    case 'setSpeed':
      if (sim.over) return;
      sim.speed = command.speed;
      sim.paused = false;
      return;
    case 'markArea': {
      const outcome = applyOrder(sim.map, sim.orders, command);
      if (!outcome.ok) return outcome;
      // A site that a cancel touches lies up to two tiles past the area, and its goods turn loose.
      refreshTasks(sim, command.area, command.order === 'cancel' ? 2 : 0);
      stopFallenTasks(sim);
      return outcome;
    }
    case 'place': {
      const outcome = applyOrder(sim.map, sim.orders, command);
      if (outcome.ok) resetSite(sim, sim.orders.siteOf[command.y * sim.map.size + command.x]!);
      return outcome;
    }
    case 'palisade': {
      const outcome = applyOrder(sim.map, sim.orders, command);
      if (outcome.ok) for (let index = 0; index < outcome.tiles; index++) resetSite(sim, sim.orders.siteOf[sim.orders.lineTiles[index]!]!);
      return outcome;
    }
    case 'removeSegment':
      takeDownSegment(sim, command.slot);
      return;
    case 'setPlaces':
      setPlaces(sim, command.slot, command.places);
      stopFallenTasks(sim);
      return;
    case 'setSwitch':
      setSwitch(sim, command.slot, command.switch, command.on);
      return;
    case 'ringBell':
      if (!sim.over) ringBell(sim);
      return;
    case 'postSquad':
      return postSquad(sim, command.squad, command.x, command.y);
    case 'unpostSquad':
      return unpostSquad(sim, command.squad);
  }
}

/**
 * Runs the systems in their fixed order. Nothing in a tick allocates. The
 * frost of the year falls first in its tick, the first of its night. At dawn
 * every fire goes out, kept as last night's, every workshop's day of work starts anew, the food on open ground whose day has come is gone, and
 * tasks set aside as out of reach open again, as they do after a tick in
 * which land gained walks to the camp, and then the steps of `DAWN` run in
 * their order. A step whose tick ends on the first tick of a calendar year
 * starts the year's births and deaths, and its ripe and killed field tiles, from 0, so what ran in it counts in the
 * year before. Then the villagers move, each closing gate that nobody stands
 * on shuts, the grid of villagers lists where they stand, and the animals and
 * the monsters move, and at a dusk the night's
 * strays come out. The blows land last, once every unit has moved, so reach is
 * measured where the frame draws them, and every blow of the tick lands before
 * anyone it kills dies. Once the settlement has died out, nothing runs.
 */
export function step(sim: Sim): void {
  if (sim.over) return;
  if (sim.tick === sim.fields.frostAt) frost(sim);
  const night = isNight(sim.tick);
  const dusk = night && !isNight(sim.tick - 1);
  const dawn = isDawn(sim.tick);
  if (dawn) {
    sim.dawns += 1;
    sim.stores.burnedLastNight.set(sim.stores.burning);
    sim.stores.burning.fill(0);
    sim.workshops.worked.fill(0);
    spoilGoods(sim);
    reopenTasks(sim);
    for (let at = 0; at < DAWN.length; at++) DAWN[at]!(sim);
  }
  moveVillagers(sim, night);
  if (sim.gates.closingCount > 0 && closeGates(sim)) settleShutGates(sim);
  if (sim.flow.gainedCount > 0) reachTasks(sim);
  gridVillagers(sim);
  moveAnimals(sim, dawn);
  moveMonsters(sim, night, dusk, dawn);
  strike(sim);
  sim.tick += 1;
  if (startsYear(sim.tick)) {
    sim.thisYear.born = 0;
    sim.thisYear.died = 0;
    sim.fields.ripeThisYear = 0;
    sim.fields.lostThisYear = 0;
    turnWorkplaceYears(sim.workplaceYears);
  }
}

export function ticksPerSecond(sim: Sim): number {
  return sim.paused || sim.over ? 0 : TICKS_PER_SECOND * sim.speed;
}
