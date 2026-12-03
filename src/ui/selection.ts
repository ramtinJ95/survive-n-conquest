import type { PerspectiveCamera } from 'three';
import { type PickedTile, createPicker } from '../render/pick';
import { type Selection, pickSelection } from '../render/pickSelection';
import type { MarkPlace, createSelectionMark } from '../render/selectionMark';
import { GROWN_AGE, WORK_AGE } from '../sim/aging';
import { AnimalState } from '../sim/animals';
import { BUILDING } from '../sim/building';
import { REPAIRING } from '../sim/repairing';
import { BUILDINGS, Building, type BuildingName, Job, SEGMENT_HEALTH, jobAt, kindOf, siteMidX, siteMidY, siteX0, siteY0, withinReach } from '../sim/buildings';
import { SEASONS, TICKS_PER_DAY, dateAt, seasonIndexAt, tickOfDay, tickOfSeason } from '../sim/calendar';
import { isNight } from '../sim/daylight';
import { CAMP_RADIUS, underCamp } from '../sim/camp';
import { CARRYING } from '../sim/carrying';
import { VILLAGER_HEALTH } from '../sim/combat';
import { EATING } from '../sim/eating';
import { FieldState, type FieldTiles, SOWING, fieldState, frozenAt, sowsAt } from '../sim/fields';
import { CUTTING, FETCHING_CROP } from '../sim/harvest';
import { FORAGING } from '../sim/foraging';
import { GATHERING } from '../sim/gathering';
import { Good } from '../sim/goods';
import { NO_HOME } from '../sim/households';
import { FETCHING_KILL, HUNTING } from '../sim/hunting';
import { TileKind, type TileMap, tileAt } from '../sim/map';
import { MonsterState, SHAMBLER_HEALTH } from '../sim/monsters';
import { Sex, nameOf } from '../sim/names';
import { Claim, type Orders, SiteState, SiteSwitch, switchedOn } from '../sim/orders';
import type { Command } from '../sim/sim';
import { PostKind, SQUAD_MEN, SquadKind } from '../sim/squads';
import { STOCKING } from '../sim/stocking';
import {
  BARN_FOOD_LIMIT,
  CAMP_FIREWOOD_LIMIT,
  CAMP_STORE,
  HOUSE_FIREWOOD_LIMIT,
  HOUSE_FOOD_LIMIT,
  StoreKind,
  limitOf,
  storeKind,
} from '../sim/stores';
import { SUPPLYING } from '../sim/supplying';
import { ARMING_TASK, TASK_KINDS, type TaskKind } from '../sim/tasks';
import { Cause, Leave, VillagerState } from '../sim/villagerState';
import { Stop, WORKSHOP } from '../sim/workshops';
import { WEARING } from '../sim/wearing';
import type { SimFrame } from '../frame';
import { BUILDING_WORDS, JOB_WORDS, capital, neededGoods } from './buildings';
import { listNames } from './news';
import { siteProgress } from './sites';
import './selection.css';

export type { Selection };

/** What the panels read: the main thread's copies of the map, the orders, and the field tiles, and the newest frame from the worker. */
export interface Facts {
  readonly map: TileMap;
  readonly orders: Orders;
  readonly fields: FieldTiles;
  readonly camp: number;
  readonly frame: Pick<
    SimFrame,
    | 'tick'
    | 'villagers'
    | 'carried'
    | 'states'
    | 'tasks'
    | 'taskTiles'
    | 'destinations'
    | 'names'
    | 'sexes'
    | 'households'
    | 'lodgings'
    | 'children'
    | 'mothers'
    | 'fathers'
    | 'homes'
    | 'couples'
    | 'workplaces'
    | 'hired'
    | 'missedMeals'
    | 'coldNights'
    | 'health'
    | 'stockGoods'
    | 'worn'
    | 'leaves'
    | 'weapons'
    | 'squads'
    | 'squadKinds'
    | 'squadNumbers'
    | 'squadPosts'
    | 'squadMen'
    | 'squadTiles'
    | 'levyStands'
    | 'causes'
    | 'ages'
    | 'bornThisYear'
    | 'diedThisYear'
    | 'storeFood'
    | 'campFoodLimit'
    | 'storeInbound'
    | 'storeFirewood'
    | 'workshopHeld'
    | 'workshopStops'
    | 'firesLastNight'
    | 'animals'
    | 'animalStates'
    | 'monsters'
    | 'monsterStates'
    | 'monsterHealth'
    | 'workplaceBroughtIn'
    | 'workplaceLost'
    | 'workplaceBroughtInLastYear'
    | 'workplaceLostLastYear'
  >;
}

type VillagerSelection = Extract<Selection, { kind: 'villager' }>;
type SquadSelection = Extract<Selection, { kind: 'squad' }>;
type ShamblerSelection = Extract<Selection, { kind: 'shambler' }>;
type BuildingSelection = Extract<Selection, { kind: 'building' }>;
type CampSelection = Extract<Selection, { kind: 'camp' }>;

/**
 * The selection each panel kind shows. A building has one panel for its kind
 * as a site and one for it finished, by its kind and its state in the sites
 * table, so a kind added to `BUILDINGS` needs both here.
 */
type PanelSelections = { readonly villager: VillagerSelection; readonly squad: SquadSelection; readonly shambler: ShamblerSelection; readonly camp: CampSelection } & {
  readonly [N in BuildingName]: BuildingSelection;
} & { readonly [N in BuildingName as `${N}Site`]: BuildingSelection };

export type PanelKind = keyof PanelSelections;

/** A button beside a row's value. A row with buttons is a control, such as the filled places of a workplace or its exemption from the levy. */
interface Button<S> {
  /** The button's face, fixed or by what it would do now, as a switch says what a press turns it to. */
  readonly text: string | ((facts: Facts, selection: S) => string);
  /** The button's accessible name, fixed or by what it would do now. */
  readonly name: string | ((facts: Facts, selection: S) => string);
  /** True while a press would change nothing, as at either end of a range. */
  readonly disabled?: (facts: Facts, selection: S) => boolean;
  /** Whether the button shows. A button without it always does. */
  readonly shows?: (facts: Facts, selection: S) => boolean;
  /** The command a press sends to the simulation. */
  readonly press: (facts: Facts, selection: S) => Command;
}

interface Row<S> {
  readonly label: string;
  readonly read: (facts: Facts, selection: S) => string;
  /** Whether the row shows. A row without it always does. */
  readonly shows?: (facts: Facts, selection: S) => boolean;
  readonly buttons?: readonly Button<S>[];
}

interface Panel<S> {
  readonly title: string | ((facts: Facts, selection: S) => string);
  readonly note?: string;
  readonly rows: readonly Row<S>[];
}

/** Every panel kind's title, note, rows, and controls. */
export type Panels = { readonly [K in PanelKind]: Panel<PanelSelections[K]> };

export interface PanelText {
  readonly kind: PanelKind;
  readonly title: string;
  readonly note?: string;
  readonly rows: readonly {
    readonly label: string;
    readonly value: string;
    readonly buttons?: readonly { readonly text: string; readonly name: string; readonly disabled: boolean; readonly press: () => Command }[];
  }[];
}

const task = (kind: TaskKind) => TASK_KINDS.indexOf(kind) + 1;
const GATHER = task(GATHERING);
const CARRY = task(CARRYING);
const SUPPLY = task(SUPPLYING);
const BUILD = task(BUILDING);
const REPAIR = task(REPAIRING);
const STOCK = task(STOCKING);
const EAT = task(EATING);
const FORAGE = task(FORAGING);
const FETCH_KILL = task(FETCHING_KILL);
const HUNT = task(HUNTING);
const WORK = task(WORKSHOP);
const WEAR = task(WEARING);
const SOW = task(SOWING);
const FETCH_CROP = task(FETCHING_CROP);
const CUT = task(CUTTING);
const WINTER = SEASONS.indexOf('Winter');

/**
 * The winter nights whose dawn the simulation has run, in a frame at `tick`:
 * it copies last night's fires as it runs a dawn's tick, so a frame at that
 * tick still holds the night before's.
 */
function winterNightsEnded(tick: number): number {
  const ran = tick - 1;
  if (seasonIndexAt(ran) !== WINTER) return 0;
  const beforeDawn = isNight(ran) && tickOfDay(ran) < TICKS_PER_DAY / 2;
  return Math.max(0, Math.floor(tickOfSeason(ran) / TICKS_PER_DAY) - Number(beforeDawn));
}

export const GOOD_NAMES: Readonly<Record<Good, string>> = { [Good.None]: 'goods', [Good.Log]: 'a log', [Good.Stone]: 'stone', [Good.Food]: 'food', [Good.Firewood]: 'firewood', [Good.Hide]: 'a hide', [Good.Clothing]: 'clothing', [Good.Spear]: 'a spear' };

/**
 * What the worker at each kind of workshop does, in words: on its way to a unit of input, carrying it in, on its way to
 * a batch that waits, and at work on a batch, and what it says, idle, of each reason it stopped. `made` labels the row
 * of the workshop's panel that counts what it holds of its output.
 */
interface WorkshopWords {
  readonly made: string;
  readonly fetching: string;
  readonly carrying: string;
  readonly going: string;
  readonly working: string;
  readonly stops: Readonly<Record<Stop, string>>;
}

export const WORKSHOP_WORDS: Readonly<Partial<Record<Building, WorkshopWords>>> = {
  [Building.Woodshed]: {
    made: 'Firewood',
    fetching: 'Walking to a stockpile for a log',
    carrying: 'Carrying a log to the woodshed',
    going: 'Walking to the woodshed to split a log',
    working: 'Splitting a log',
    stops: {
      [Stop.Working]: 'Looking for a log',
      [Stop.Full]: 'Idle, the woodshed is full',
      [Stop.NoInput]: `Idle, no log in a stockpile within ${BUILDINGS[Building.Woodshed].reach} tiles of the woodshed`,
      [Stop.ForSites]: 'Idle, the building sites need the logs',
      [Stop.NotStocked]: 'Idle, no log carried to a stockpile yet',
    },
  },
  [Building.Tailor]: {
    made: 'Clothing',
    fetching: 'Walking to a stockpile for a hide',
    carrying: "Carrying a hide to the tailor's hut",
    going: "Walking to the tailor's hut to make clothing",
    working: 'Making clothing',
    stops: {
      [Stop.Working]: 'Looking for a hide',
      [Stop.Full]: "Idle, the tailor's hut is full",
      [Stop.NoInput]: `Idle, no hide in a stockpile within ${BUILDINGS[Building.Tailor].reach} tiles of the tailor's hut`,
      [Stop.ForSites]: 'Idle, the building sites need the hides',
      [Stop.NotStocked]: 'Idle, no hide carried to a stockpile yet',
    },
  },
  [Building.Spearmaker]: {
    made: 'Spears',
    fetching: 'Walking to a stockpile for a log',
    carrying: "Carrying a log to the spearmaker's hut",
    going: "Walking to the spearmaker's hut to make a spear",
    working: 'Making a spear',
    stops: {
      [Stop.Working]: 'Looking for a log',
      [Stop.Full]: "Idle, the spearmaker's hut is full",
      [Stop.NoInput]: `Idle, no log in a stockpile within ${BUILDINGS[Building.Spearmaker].reach} tiles of the spearmaker's hut`,
      [Stop.ForSites]: 'Idle, the building sites need the logs',
      [Stop.NotStocked]: 'Idle, no log carried to a stockpile yet',
    },
  },
};

/** The words of the workshop in `slot`. */
const workshopWords = ({ orders }: Facts, slot: number): WorkshopWords => WORKSHOP_WORDS[orders.sites.kind[slot] as Building]!;

/** Where a settler takes goods to or fetches them from: the camp, a barn, or a woodshed. */
export const STORE_WORDS = { camp: 'the camp', barn: 'a barn', woodshed: 'a woodshed' } as const;

/** The noun of a site whose kind a task no longer finds, beside the nouns of `BUILDING_WORDS`. */
export const ANY_SITE = 'building';

/** The parts that a word of what a settler does can name, each from the table of its kind. */
export interface DoingParts {
  readonly good: string;
  readonly store: string;
  readonly site: string;
  readonly age: string;
}

/** Words of what a settler does, each fixed or built from some of `DoingParts`. */
export type DoingWords = Readonly<Record<string, string | ((parts: DoingParts) => string)>>;

const carryingTo = ({ good, store }: Pick<DoingParts, 'good' | 'store'>) => `Carrying ${good} to ${store}`;

/**
 * What a settler does, in words, by who does it: every settler, whatever its job; a settler with no job, at the felling,
 * quarrying, hauling, and building it takes; a forager, a hunter, and a farmer at their work and idle; a child; and the
 * dead. The night's words are `STATE_WORDS`, and a workshop's are `WORKSHOP_WORDS`.
 */
export const DOING_WORDS = {
  anyone: {
    eating: 'Eating',
    toEatAtCamp: 'Walking to the camp to eat',
    toEatAtHome: 'Walking home to eat',
    wearing: 'Putting on clothing',
    toClothing: "Walking to the tailor's hut for clothing",
    toStock: ({ store, good }: Pick<DoingParts, 'store' | 'good'>) => `Walking to ${store} for ${good}`,
    stockingAtCamp: ({ good }: Pick<DoingParts, 'good'>) => carryingTo({ good, store: STORE_WORDS.camp }),
    stockingAtHome: ({ good }: Pick<DoingParts, 'good'>) => `Carrying ${good} home`,
  },
  labor: {
    idle: 'Idle',
    quarrying: 'Quarrying stone',
    toRock: 'Walking to the rock',
    chopping: 'Chopping a tree',
    toTree: 'Walking to a tree',
    toPickUp: ({ good }: Pick<DoingParts, 'good'>) => `Walking to pick up ${good}`,
    toStockpile: ({ good }: Pick<DoingParts, 'good'>) => `Carrying ${good} to the stockpile`,
    toStore: carryingTo,
    toFetch: ({ good, site }: Pick<DoingParts, 'good' | 'site'>) => `Walking to fetch ${good} for a ${site} site`,
    toSupply: ({ good, site }: Pick<DoingParts, 'good' | 'site'>) => `Carrying ${good} to a ${site} site`,
    building: ({ site }: Pick<DoingParts, 'site'>) => `Building a ${site}`,
    toSite: ({ site }: Pick<DoingParts, 'site'>) => `Walking to a ${site} site`,
    toRepairLog: 'Walking to fetch a log to repair the palisade',
    toRepair: 'Carrying a log to repair the palisade',
    repairing: 'Repairing the palisade',
  },
  forager: {
    foraging: 'Foraging',
    toForage: 'Walking to a tree to forage',
    toStore: carryingTo,
    winter: 'Idle, nothing grows until spring',
    noRoom: 'Idle, waiting for room in a store',
    looking: 'Looking for forage',
  },
  hunter: {
    aiming: 'Aiming at a deer',
    stalking: 'Stalking a deer',
    toKill: 'Walking to a kill to pick up food',
    toStore: carryingTo,
    noRoom: 'Idle, waiting for room in a store',
    noDeer: `Idle, no deer within ${BUILDINGS[Building.Lodge].reach} tiles of the lodge`,
    looking: 'Looking for deer',
  },
  farmer: {
    sowing: 'Sowing a field',
    toSow: 'Walking to a field to sow',
    cutting: 'Cutting the crop',
    toCut: 'Walking to a field to cut',
    toCrop: 'Walking to a field to pick up food',
    toStore: carryingTo,
    winter: 'Idle, nothing is sown until spring',
    toBare: 'Looking for a field to sow',
    lookingToCut: 'Looking for a crop to cut',
    noRoom: 'Idle, waiting for room in a store',
    sown: 'Idle, the fields are sown',
    growing: 'Idle, the crop is growing',
    frozen: 'Idle, the ground is frozen',
    noField: `Idle, no field within ${BUILDINGS[Building.Farm].reach} tiles of the farm`,
  },
  child: {
    atCamp: 'Playing at the camp',
    byHouse: 'Playing by the house',
  },
  dead: {
    [Cause.Hunger]: ({ age }: Pick<DoingParts, 'age'>) => `Died of hunger at ${age}`,
    [Cause.Cold]: ({ age }: Pick<DoingParts, 'age'>) => `Died of cold at ${age}`,
    [Cause.OldAge]: ({ age }: Pick<DoingParts, 'age'>) => `Died of old age at ${age}`,
    [Cause.Shambler]: ({ age }: Pick<DoingParts, 'age'>) => `Killed by a shambler at ${age}`,
  } satisfies Readonly<Record<Exclude<Cause, typeof Cause.None>, (parts: Pick<DoingParts, 'age'>) => string>>,
} as const satisfies Readonly<Record<string, DoingWords>>;

/** What a shambler does, in words, by its `MonsterState`. */
export const SHAMBLER_WORDS: Readonly<Record<Exclude<MonsterState, typeof MonsterState.Gone | typeof MonsterState.Looping>, string>> = {
  [MonsterState.Walking]: 'Walking to the settlement',
  [MonsterState.TurningBack]: 'Turning back',
  [MonsterState.Attacking]: 'Attacking a settler',
  [MonsterState.Breaking]: 'Breaking the palisade',
};

/** The fixed words of the panel rows outside `Doing`, by row. */
export const ROW_WORDS = {
  job: { child: `Child, works at ${WORK_AGE}` },
  home: { own: 'A house', none: 'None, sleeps at the camp', parents: "Parents' house" },
  fire: { none: 'No winter night yet', burned: 'Burned', out: 'Did not burn' },
  work: { waiting: 'Waiting for materials' },
  people: { nobody: 'Nobody' },
  doing: { nobody: 'Nobody works here' },
  count: { none: 'None' },
  carries: { spear: 'A spear', withSpear: (carried: string) => `${carried}, spear` },
  levy: { called: 'Called by the bell', exempt: 'Exempt', levied: (men: number) => `${men} levied` },
  levyButton: { exempt: { text: 'Exempt', name: 'Exempt from the levy' }, call: { text: 'Call', name: 'Call to the levy' } },
  health: (health: number) => `${health} of ${VILLAGER_HEALTH}, wounded`,
  segment: { built: 'Built', health: (health: number) => `${health} of ${SEGMENT_HEALTH}` },
  removeButton: { text: 'Remove', name: 'Remove the segment' },
  gate: { no: 'No', yes: 'Yes', closing: 'No, closing' },
  gateButton: { make: { text: 'Make', name: 'Make a gate' }, wallUp: { text: 'Wall up', name: 'Wall up the gate' } },
  doors: { open: 'Open', closing: 'Closing', closed: 'Closed' },
  doorsButton: { close: { text: 'Close', name: 'Close the gate' }, open: { text: 'Open', name: 'Open the gate' } },
} as const;

/**
 * A palisade segment's gate as the player reads it, from its switches and its tile: none, open while the player wants
 * it open, closing while its tile still lets settlers through after the player closed it or turned its Gate switch off,
 * and closed. The simulation closes the tile only once nobody stands on it.
 */
const GateState = { None: 0, Open: 1, Closing: 2, Closed: 3 } as const;
type GateState = (typeof GateState)[keyof typeof GateState];

function gateState({ map, orders }: Pick<Facts, 'map' | 'orders'>, slot: number): GateState {
  const passable = map.kinds[siteY0(orders.sites, slot) * map.size + siteX0(orders.sites, slot)] === TileKind.Gate;
  if (!switchedOn(orders, slot, SiteSwitch.Gate)) return passable ? GateState.Closing : GateState.None;
  if (!switchedOn(orders, slot, SiteSwitch.Closed)) return GateState.Open;
  return passable ? GateState.Closing : GateState.Closed;
}

const FIELD_STATE_WORDS: Readonly<Record<FieldState, string>> = {
  [FieldState.Bare]: 'bare',
  [FieldState.Sown]: 'sown',
  [FieldState.Ripe]: 'ripe',
  [FieldState.Cut]: 'cut',
  [FieldState.Killed]: 'killed',
};

/** The words of the farm's rows that count its fields and its years. */
export const FARM_WORDS = {
  states: FIELD_STATE_WORDS,
  /** The field tiles in a farm's reach by `FieldState`, as in `8 bare, 16 sown`, naming only the states that hold any. */
  fields: (counts: readonly number[]) =>
    counts
      .map((tiles, state) => (tiles > 0 ? `${tiles} ${FIELD_STATE_WORDS[state as FieldState]}` : ''))
      .filter(Boolean)
      .join(', ') || ROW_WORDS.count.none,
  /** What the farm's year brought, as in `12 food cut, 1 tile lost`. */
  year: (food: number, tiles: number) => `${food} food cut, ${tiles} ${tiles === 1 ? 'tile' : 'tiles'} lost`,
} as const;

/** The word for the kind of the site or building on a tile, such as the anchor a task goes to. */
function siteNoun({ orders }: Facts, tile: number): string {
  const slot = tile < 0 ? -1 : orders.siteOf[tile]!;
  return slot < 0 ? ANY_SITE : BUILDING_WORDS[orders.sites.kind[slot] as Building].noun;
}

/** What a villager holding a task does, by the task's column value, while it walks to its work or works it. */
const TASK_WORDS: Readonly<Record<number, (facts: Facts, id: number, working: boolean) => string>> = {
  [GATHER]: ({ map, frame }, id, working) => {
    const { labor } = DOING_WORDS;
    const rock = map.kinds[frame.taskTiles[id]!] === TileKind.Rock;
    if (rock) return working ? labor.quarrying : labor.toRock;
    return working ? labor.chopping : labor.toTree;
  },
  [CARRY]: (facts, id) => {
    const { frame, map } = facts;
    const { labor } = DOING_WORDS;
    const carried = frame.carried[id] as Good;
    const food = carried === Good.Food || map.stackGood[frame.taskTiles[id]!] === Good.Food;
    if (carried === Good.None) return labor.toPickUp({ good: stackedAt(facts, id) });
    const good = GOOD_NAMES[carried];
    return food ? labor.toStore({ good, store: storeAt(facts, frame.destinations[id]!) }) : labor.toStockpile({ good });
  },
  [SUPPLY]: (facts, id) => {
    const { labor } = DOING_WORDS;
    const site = siteNoun(facts, facts.frame.destinations[id]!);
    const carried = facts.frame.carried[id] as Good;
    return carried === Good.None ? labor.toFetch({ good: stackedAt(facts, id), site }) : labor.toSupply({ good: GOOD_NAMES[carried], site });
  },
  [BUILD]: (facts, id, working) => {
    const site = siteNoun(facts, facts.frame.taskTiles[id]!);
    return working ? DOING_WORDS.labor.building({ site }) : DOING_WORDS.labor.toSite({ site });
  },
  [REPAIR]: ({ map, frame }, id, working) => {
    const { labor } = DOING_WORDS;
    if (frame.carried[id] === Good.None) return labor.toRepairLog;
    // In the tick he picks the log up he still works on its tile, the task's tile.
    const atLog = tileAt(map, frame.villagers[id * 2]!, frame.villagers[id * 2 + 1]!) === frame.taskTiles[id];
    return working && !atLog ? labor.repairing : labor.toRepair;
  },
  [EAT]: ({ frame, camp }, id, working) => {
    const { anyone } = DOING_WORDS;
    if (working) return anyone.eating;
    return frame.taskTiles[id] === camp ? anyone.toEatAtCamp : anyone.toEatAtHome;
  },
  [STOCK]: (facts, id) => {
    const { frame, camp } = facts;
    const { anyone } = DOING_WORDS;
    const good = GOOD_NAMES[frame.stockGoods[id] as Good];
    const from = frame.stockGoods[id] === Good.Firewood && frame.taskTiles[id] !== camp ? STORE_WORDS.woodshed : storeAt(facts, frame.taskTiles[id]!);
    if (frame.carried[id] === Good.None) return anyone.toStock({ store: from, good });
    return frame.destinations[id] === camp ? anyone.stockingAtCamp({ good }) : anyone.stockingAtHome({ good });
  },
  [WEAR]: (_facts, _id, working) => (working ? DOING_WORDS.anyone.wearing : DOING_WORDS.anyone.toClothing),
  [FORAGE]: (facts, id, working) => {
    const { forager } = DOING_WORDS;
    if (facts.frame.carried[id] === Good.Food) return forager.toStore({ good: GOOD_NAMES[Good.Food], store: storeAt(facts, facts.frame.destinations[id]!) });
    return working ? forager.foraging : forager.toForage;
  },
  [FETCH_KILL]: (facts, id) => {
    const { hunter } = DOING_WORDS;
    if (facts.frame.carried[id] === Good.Food) return hunter.toStore({ good: GOOD_NAMES[Good.Food], store: storeAt(facts, facts.frame.destinations[id]!) });
    return hunter.toKill;
  },
  [HUNT]: (_facts, _id, working) => (working ? DOING_WORDS.hunter.aiming : DOING_WORDS.hunter.stalking),
  [SOW]: (_facts, _id, working) => (working ? DOING_WORDS.farmer.sowing : DOING_WORDS.farmer.toSow),
  [FETCH_CROP]: (facts, id) => {
    const { farmer } = DOING_WORDS;
    if (facts.frame.carried[id] === Good.Food) return farmer.toStore({ good: GOOD_NAMES[Good.Food], store: storeAt(facts, facts.frame.destinations[id]!) });
    return farmer.toCrop;
  },
  [CUT]: (_facts, _id, working) => (working ? DOING_WORDS.farmer.cutting : DOING_WORDS.farmer.toCut),
  [WORK]: (facts, id, working) => {
    const { frame } = facts;
    const words = workshopWords(facts, frame.workplaces[id]!);
    if (frame.carried[id] !== Good.None) return words.carrying;
    if (frame.taskTiles[id]! >= 0) return words.fetching;
    return working ? words.working : words.going;
  },
};

/** The common store a carrier goes to on a tile: the camp at the camp center, and a barn at any tile beside one. */
function storeAt({ camp }: Facts, tile: number): string {
  return tile === camp ? STORE_WORDS.camp : STORE_WORDS.barn;
}

/** Whether some common store, the camp or a finished barn, takes one more unit, counting the units on their way. */
function roomInAStore({ orders, frame }: Facts): boolean {
  for (let store = 0; store < frame.storeFood.length; store++) {
    if (storeKind(orders, store) !== StoreKind.Common) continue;
    if (frame.storeFood[store]! + frame.storeInbound[store]! < limitOf(orders, frame.campFoodLimit, store, Good.Food)) return true;
  }
  return false;
}

/** Whether an animal lives within the reach of the workplace in `slot`. */
function preyInReach({ orders, frame }: Facts, slot: number): boolean {
  for (let row = 0; row < frame.animalStates.length; row++) {
    if (frame.animalStates[row] !== AnimalState.Gone && withinReach(orders.sites, slot, frame.animals[row * 2]!, frame.animals[row * 2 + 1]!)) return true;
  }
  return false;
}

/** The good on the stack that a settler walks to. */
function stackedAt({ map, frame }: Facts, id: number): string {
  return GOOD_NAMES[map.stackGood[frame.taskTiles[id]!] as Good];
}

/** The job of a villager: the job of the kind of its workplace, or `Job.None` when it has no place. */
function jobOf({ orders, frame }: Facts, id: number): Job {
  return jobAt(orders.sites, frame.workplaces[id]!);
}

/** Visits each tile under a field claim within the reach of the farm in `slot`. */
function forEachFieldInReach({ orders, map }: Facts, slot: number, visit: (tile: number) => void): void {
  const { size } = map;
  const { reach } = BUILDINGS[Building.Farm];
  const cx = siteMidX(orders.sites, slot);
  const cy = siteMidY(orders.sites, slot);
  for (let y = Math.max(Math.ceil(cy - reach - 0.5), 0); y <= Math.min(Math.floor(cy + reach - 0.5), size - 1); y++) {
    for (let x = Math.max(Math.ceil(cx - reach - 0.5), 0); x <= Math.min(Math.floor(cx + reach - 0.5), size - 1); x++) {
      const tile = y * size + x;
      if (orders.claims[tile] === Claim.Field && withinReach(orders.sites, slot, x + 0.5, y + 0.5)) visit(tile);
    }
  }
}

/**
 * Why a farmer at the farm in `slot` is idle: what the field tiles in the
 * farm's reach hold, and the season. A tile that another farmer works, or that
 * no walk reaches, still counts. In spring a farmer's work is sowing, so a
 * field that is all sown reads as sown while its crop grows. From the frost
 * to the first dawn of spring the ground is frozen, once no food lies cut.
 */
function farmerIdle(facts: Facts, slot: number): string {
  const { fields, frame, map } = facts;
  const { farmer } = DOING_WORDS;
  const spring = sowsAt(frame.tick);
  let field = false;
  let bare = false;
  let growing = false;
  let toCut = false;
  forEachFieldInReach(facts, slot, (tile) => {
    const state = fieldState(fields, tile, frame.tick);
    field = true;
    bare ||= state === FieldState.Bare;
    growing ||= state === FieldState.Sown;
    toCut ||= state === FieldState.Ripe || map.stackGood[tile] === Good.Food;
  });
  if (spring && bare) return farmer.toBare;
  if (toCut) return roomInAStore(facts) ? farmer.lookingToCut : farmer.noRoom;
  if (frozenAt(fields, frame.tick)) return farmer.frozen;
  if (growing) return spring ? farmer.sown : farmer.growing;
  if (!spring) return farmer.winter;
  return field ? farmer.sown : farmer.noField;
}

/** The field tiles in the reach of the farm in `slot`, counted by state. */
function fieldsOf(facts: Facts, slot: number): string {
  const counts = Object.values(FieldState).map(() => 0);
  forEachFieldInReach(facts, slot, (tile) => {
    counts[fieldState(facts.fields, tile, facts.frame.tick)]! += 1;
  });
  return FARM_WORDS.fields(counts);
}

/** Why a worker at a workshop is idle, as its workshop's last look for work found. */
function workshopIdle(facts: Facts, id: number): string {
  const slot = facts.frame.workplaces[id]!;
  return workshopWords(facts, slot).stops[facts.frame.workshopStops[slot] as Stop];
}

/** What a villager with no task does by day, by its job: a forager or a hunter says why it is not out at its work. */
const IDLE_WORDS: Readonly<Record<Job, (facts: Facts, id: number) => string>> = {
  [Job.None]: () => DOING_WORDS.labor.idle,
  [Job.Forager]: (facts) => {
    const { forager } = DOING_WORDS;
    if (seasonIndexAt(facts.frame.tick) === WINTER) return forager.winter;
    if (!roomInAStore(facts)) return forager.noRoom;
    return forager.looking;
  },
  [Job.Hunter]: (facts, id) => {
    const { hunter } = DOING_WORDS;
    if (!roomInAStore(facts)) return hunter.noRoom;
    if (!preyInReach(facts, facts.frame.workplaces[id]!)) return hunter.noDeer;
    return hunter.looking;
  },
  [Job.Woodcutter]: (facts, id) => workshopIdle(facts, id),
  [Job.Tailor]: (facts, id) => workshopIdle(facts, id),
  [Job.Spearmaker]: (facts, id) => workshopIdle(facts, id),
  [Job.Farmer]: (facts, id) => farmerIdle(facts, facts.frame.workplaces[id]!),
};

/** What a levied man does in the levy, whatever the time of day. */
export const LEVY_WORDS = {
  arming: 'Levied, walking to fetch a spear',
  marching: 'Levied, walking to the camp',
  standing: 'Levied, standing at the camp',
  fighting: 'Levied, fighting a shambler',
  shutOut: 'Levied, shut out by a closed gate',
  posting: 'Levied, walking to his post',
  holding: 'Levied, holding his post',
} as const;

/** The tile of the line that a man's place holds while his squad is posted, or -1. */
function postTile({ frame }: Facts, id: number): number {
  const squad = frame.squads[id]!;
  if (squad < 0 || frame.squadPosts[squad] === PostKind.None) return -1;
  for (let at = squad * SQUAD_MEN; at < (squad + 1) * SQUAD_MEN; at++) if (frame.squadMen[at] === id) return frame.squadTiles[at]!;
  return -1;
}

/** Whether a man stands on the tile of his post. */
const holding = ({ map, frame }: Facts, id: number, tile: number) =>
  frame.states[id] === VillagerState.Standing && tileAt(map, frame.villagers[id * 2]!, frame.villagers[id * 2 + 1]!) === tile;

/**
 * A levied man stands at the camp once he is on its disc, and walks back to it from the levy's ground after a fight.
 * A posted man holds his post once he stands on its tile. One with no tile of the line serves at the camp.
 */
function levyDoing(facts: Facts, id: number): string {
  const { map, camp, frame } = facts;
  if (frame.tasks[id] === ARMING_TASK) return LEVY_WORDS.arming;
  if (frame.states[id] === VillagerState.Fighting) return LEVY_WORDS.fighting;
  if (frame.states[id] === VillagerState.ShutOut) return LEVY_WORDS.shutOut;
  if (frame.states[id] === VillagerState.Posting) return LEVY_WORDS.posting;
  if (holding(facts, id, postTile(facts, id))) return LEVY_WORDS.holding;
  if (frame.states[id] !== VillagerState.Standing) return LEVY_WORDS.marching;
  const dx = frame.villagers[id * 2]! - ((camp % map.size) + 0.5);
  const dy = frame.villagers[id * 2 + 1]! - (Math.floor(camp / map.size) + 0.5);
  return dx * dx + dy * dy > CAMP_RADIUS * CAMP_RADIUS ? LEVY_WORDS.marching : LEVY_WORDS.standing;
}

/** What a villager does by night, or once dead, by its state, whatever task it holds. */
export const STATE_WORDS: Partial<Readonly<Record<VillagerState, string>>> = {
  [VillagerState.GoingToCamp]: 'Walking to the camp',
  [VillagerState.Settling]: 'Resting at the camp',
  [VillagerState.GoingIn]: 'Walking home',
  [VillagerState.Inside]: 'At home',
  [VillagerState.Fighting]: 'Fighting a shambler',
  [VillagerState.Fleeing]: 'Keeping away from a shambler',
  [VillagerState.ShutOut]: 'Shut out by a closed gate',
};

/** What a villager is doing, in words. A dead one says what it died of, and at what age. */
function doing(facts: Facts, id: number): string {
  const { frame } = facts;
  const state = frame.states[id]! as VillagerState;
  if (state === VillagerState.Dead) return DOING_WORDS.dead[frame.causes[id] as Exclude<Cause, typeof Cause.None>]({ age: String(frame.ages[id]) });
  if (frame.leaves[id] === Leave.Levy) return levyDoing(facts, id);
  const words = STATE_WORDS[state];
  if (words) return words;
  const task = TASK_WORDS[frame.tasks[id]!];
  if (!task || (state !== VillagerState.Walking && state !== VillagerState.Working)) {
    if (!isChild(facts, id)) return IDLE_WORDS[jobOf(facts, id)](facts, id);
    return frame.homes[frame.households[id]!] === NO_HOME ? DOING_WORDS.child.atCamp : DOING_WORDS.child.byHouse;
  }
  return task(facts, id, state === VillagerState.Working);
}

function missedMeals({ frame }: Facts, id: number): string {
  const missed = frame.missedMeals[id]!;
  if (missed === 0) return ROW_WORDS.count.none;
  return frame.states[id] === VillagerState.Dead ? String(missed) : `${missed}, hungry`;
}

/** A settler's cold nights, and beside them whether it wears clothing, which a dead settler's is gone with. */
function coldNights({ frame }: Facts, id: number): string {
  const nights = frame.coldNights[id]!;
  if (frame.states[id] === VillagerState.Dead) return nights === 0 ? ROW_WORDS.count.none : String(nights);
  const cold = nights === 0 ? ROW_WORDS.count.none : `${nights}, cold`;
  return frame.worn[id] === Good.Clothing ? `${cold}, clothed` : cold;
}

export const CARRIED_WORDS: Readonly<Record<Good, string>> = {
  [Good.None]: 'Nothing',
  [Good.Log]: '1 log',
  [Good.Stone]: '1 stone',
  [Good.Food]: '1 food',
  [Good.Firewood]: '1 firewood',
  [Good.Hide]: '1 hide',
  [Good.Clothing]: '1 piece of clothing',
  [Good.Spear]: '1 spear',
};

/** What a settler carries, and the spear it holds once it took one. */
function carries({ frame }: Facts, id: number): string {
  const carried = frame.carried[id] as Good;
  if (frame.weapons[id] !== Good.Spear) return CARRIED_WORDS[carried];
  return carried === Good.None ? ROW_WORDS.carries.spear : ROW_WORDS.carries.withSpear(CARRIED_WORDS[carried]);
}

const builders = ({ frame }: Facts, anchor: number) => {
  let count = 0;
  for (let id = 0; id < frame.tasks.length; id++) {
    if (frame.tasks[id] === BUILD && frame.taskTiles[id] === anchor) count++;
  }
  return count;
};

const settlersAtCamp = ({ map, camp, frame }: Facts) => {
  let count = 0;
  for (let id = 0; id * 2 < frame.villagers.length; id++) {
    const away = frame.states[id] === VillagerState.Inside || frame.states[id] === VillagerState.Dead;
    if (!away && underCamp(map, camp, tileAt(map, frame.villagers[id * 2]!, frame.villagers[id * 2 + 1]!))) count++;
  }
  return count;
};

/** The camp's panel counts the settlers of this age in whole years or older. It is a reading, and no rule of the simulation asks it. */
export const OLDER_AGE = 50;

/** How many living settlers are children, how many work, and how many are `OLDER_AGE` or older, at the ages the panels show. */
function peopleOf({ states, children, ages }: Pick<SimFrame, 'states' | 'children' | 'ages'>): { readonly children: number; readonly workers: number; readonly older: number } {
  let young = 0;
  let workers = 0;
  let older = 0;
  for (let id = 0; id < states.length; id++) {
    if (states[id] === VillagerState.Dead) continue;
    if (children[id] === 1) young++;
    else workers++;
    if (ages[id]! >= OLDER_AGE) older++;
  }
  return { children: young, workers, older };
}

export const SEX_WORDS: Readonly<Record<Sex, string>> = { [Sex.Woman]: 'Woman', [Sex.Man]: 'Man' };
/** The sex of a settler younger than `GROWN_AGE`, who works from `WORK_AGE` on. */
export const YOUNG_SEX_WORDS: Readonly<Record<Sex, string>> = { [Sex.Woman]: 'Girl', [Sex.Man]: 'Boy' };
export const BORN_WORDS: Readonly<Record<Sex, string>> = { [Sex.Woman]: 'daughter', [Sex.Man]: 'son' };

const isChild = ({ frame }: Facts, id: number) => frame.children[id] === 1;

const nameOfSettler = ({ frame }: Facts, id: number) => nameOf(frame.sexes[id] as Sex, frame.names[id]!);

/** A settler's name, and for one born in the game whose daughter or son it is, as `Tova, daughter of Ulvar and Ysa`. */
function titleOf(facts: Facts, id: number): string {
  const { frame } = facts;
  const mother = frame.mothers[id]!;
  const father = frame.fathers[id]!;
  if (mother < 0 || father < 0) return nameOfSettler(facts, id);
  return `${nameOfSettler(facts, id)}, ${BORN_WORDS[frame.sexes[id] as Sex]} of ${nameOfSettler(facts, father)} and ${nameOfSettler(facts, mother)}`;
}

const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * A household in words: its couple by name, then its other living members
 * and its dead by count, as `Ulvar and Ysa, 3 children, 1 died`. The dead are
 * counted and not named, so a widow reads as `Ysa, 3 children, 1 died`, and
 * children whose couple both died as `3 children, 2 died`. Read for the house
 * in `house`, it counts those who lodge there too: grown children of its
 * couple who paired while no house stood empty, among the children. A house
 * that a lodging household inherited can keep a sibling of that couple
 * lodging in it, who is no child of theirs, and one whose partner died can
 * pair again in a household that holds a child of neither of the new couple.
 * Then everyone beyond the couple counts as kin, as `Sten and Tilde, 1 kin`,
 * which is true of all of them.
 */
function householdLine(facts: Facts, household: number, house = NO_HOME): string {
  const { frame } = facts;
  const man = frame.couples[household * 2]!;
  const woman = frame.couples[household * 2 + 1]!;
  const alive = (id: number) => id >= 0 && frame.states[id] !== VillagerState.Dead;
  const couple = [man, woman].filter(alive).map((id) => nameOfSettler(facts, id));
  let children = 0;
  let died = 0;
  let kin = false;
  const parent = (p: number) => p >= 0 && (p === man || p === woman);
  frame.households.forEach((of, id) => {
    if (house !== NO_HOME && frame.lodgings[id] === house) {
      children++;
      if (!parent(frame.mothers[id]!) && !parent(frame.fathers[id]!)) kin = true;
    }
    if (of !== household) return;
    if (frame.states[id] === VillagerState.Dead) died++;
    else if (id !== man && id !== woman) {
      children++;
      if (!parent(frame.mothers[id]!) && !parent(frame.fathers[id]!)) kin = true;
    }
  });
  const parts = couple.length > 0 ? [couple.join(' and ')] : [];
  if (children > 0) parts.push(kin ? `${children} kin` : counted(children, 'child', 'children'));
  if (died > 0) parts.push(`${died} died`);
  return parts.join(', ');
}

function livingIn(facts: Facts, slot: number): string {
  const household = facts.frame.homes.indexOf(slot);
  return household < 0 ? ROW_WORDS.people.nobody : householdLine(facts, household, slot);
}

/** The names of the workers at a workplace in the order they came, or Nobody. */
function workersAt(facts: Facts, slot: number): string {
  const { workplaces, hired } = facts.frame;
  const ids = [...workplaces.keys()].filter((id) => workplaces[id] === slot).sort((a, b) => hired[a]! - hired[b]!);
  return ids.length === 0 ? ROW_WORDS.people.nobody : listNames(ids.map((id) => nameOfSettler(facts, id)));
}

/** The panel of a site of a building kind: what has arrived of each good it needs, its work, and its builders. */
function sitePanel(building: Building): Panel<BuildingSelection> {
  const goods = neededGoods(BUILDINGS[building]);
  return {
    title: `${BUILDING_WORDS[building].title} site`,
    rows: [
      ...goods.map(({ label, needs }, index) => ({
        label,
        read: ({ map, orders }: Facts, { slot }: BuildingSelection) => `${siteProgress(map, orders, slot).arrived[index]}/${needs}`,
      })),
      {
        label: 'Work',
        read: ({ map, orders }, { slot }) => {
          const { percent } = siteProgress(map, orders, slot);
          return percent === null ? ROW_WORDS.work.waiting : `${percent}%`;
        },
      },
      { label: 'Builders', read: (facts, { anchor }) => String(builders(facts, anchor)) },
    ],
  };
}

/** What the workers at a workplace do, in the order they came, each doing named once, or that nobody works there. */
function workersDoing(facts: Facts, slot: number): string {
  const { workplaces, hired } = facts.frame;
  const ids = [...workplaces.keys()].filter((id) => workplaces[id] === slot).sort((a, b) => hired[a]! - hired[b]!);
  return ids.length === 0 ? ROW_WORDS.doing.nobody : [...new Set(ids.map((id) => doing(facts, id)))].join('; ');
}

/** What the worker at a workshop does, in the words of its own panel, or that nobody works there. */
function workAt(facts: Facts, slot: number): string {
  const id = facts.frame.workplaces.indexOf(slot);
  return id < 0 ? ROW_WORDS.doing.nobody : doing(facts, id);
}

/** The panel of a finished workshop: a workplace's, with what its store holds of its output against its limit, and what its worker does. */
function workshopPanel(building: Building, note: string): Panel<BuildingSelection> {
  const { made } = WORKSHOP_WORDS[building]!;
  const { output } = BUILDINGS[building].recipe!;
  return workplacePanel(building, note, [
    { label: made, read: ({ orders, frame }, { slot }) => `${frame.workshopHeld[slot]} of ${limitOf(orders, frame.campFoodLimit, slot, output)}` },
    { label: 'Doing', read: (facts, { slot }) => workAt(facts, slot) },
  ]);
}

/** The men of a workplace on leave in the levy. */
function leviedAt({ frame }: Facts, slot: number): number {
  let men = 0;
  for (let id = 0; id < frame.workplaces.length; id++) if (frame.workplaces[id] === slot && frame.leaves[id] === Leave.Levy) men++;
  return men;
}

/**
 * The panel of a finished workplace: what it does, who works there, the
 * control that sets how many of its places are filled, and the switch that
 * exempts its men from the levy, then its own `rows`.
 */
function workplacePanel(building: Building, note: string, rows: readonly Row<BuildingSelection>[] = []): Panel<BuildingSelection> {
  const { places, job } = BUILDINGS[building];
  const wanted = ({ orders }: Facts, slot: number) => orders.sites.places[slot]!;
  const exempt = ({ orders }: Facts, slot: number) => switchedOn(orders, slot, SiteSwitch.Exempt);
  const button = (facts: Facts, slot: number) => (exempt(facts, slot) ? ROW_WORDS.levyButton.call : ROW_WORDS.levyButton.exempt);
  return {
    title: BUILDING_WORDS[building].title,
    note,
    rows: [
      { label: places === 1 ? JOB_WORDS[job].title : capital(JOB_WORDS[job].many), read: (facts, { slot }) => workersAt(facts, slot) },
      {
        label: 'Places',
        read: (facts, { slot }) => `${wanted(facts, slot)} of ${places}`,
        buttons: [
          {
            text: '−',
            name: 'Fewer places',
            disabled: (facts, { slot }) => wanted(facts, slot) <= 0,
            press: (facts, { slot }) => ({ kind: 'setPlaces', slot, places: wanted(facts, slot) - 1 }),
          },
          {
            text: '+',
            name: 'More places',
            disabled: (facts, { slot }) => wanted(facts, slot) >= places,
            press: (facts, { slot }) => ({ kind: 'setPlaces', slot, places: wanted(facts, slot) + 1 }),
          },
        ],
      },
      {
        label: 'Levy',
        read: (facts, { slot }) => {
          if (exempt(facts, slot)) return ROW_WORDS.levy.exempt;
          return facts.frame.levyStands ? ROW_WORDS.levy.levied(leviedAt(facts, slot)) : ROW_WORDS.levy.called;
        },
        buttons: [
          {
            text: (facts, { slot }) => button(facts, slot).text,
            name: (facts, { slot }) => button(facts, slot).name,
            press: (facts, { slot }) => ({ kind: 'setSwitch', slot, switch: SiteSwitch.Exempt, on: !exempt(facts, slot) }),
          },
        ],
      },
      ...rows,
    ],
  };
}

const isGate = ({ orders }: Pick<Facts, 'orders'>, slot: number) => switchedOn(orders, slot, SiteSwitch.Gate);
const closedByPlayer = ({ orders }: Pick<Facts, 'orders'>, slot: number) => switchedOn(orders, slot, SiteSwitch.Closed);
/** The Gate switch's button, by what a press turns the segment to. */
const gateButton = (facts: Facts, slot: number) => (isGate(facts, slot) ? ROW_WORDS.gateButton.wallUp : ROW_WORDS.gateButton.make);
/** The Closed switch's button, by what a press turns the gate to. */
const doorsButton = (facts: Facts, slot: number) => (closedByPlayer(facts, slot) ? ROW_WORDS.doorsButton.open : ROW_WORDS.doorsButton.close);
const DOORS_WORDS: Readonly<Record<Exclude<GateState, typeof GateState.None>, string>> = {
  [GateState.Open]: ROW_WORDS.doors.open,
  [GateState.Closing]: ROW_WORDS.doors.closing,
  [GateState.Closed]: ROW_WORDS.doors.closed,
};

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth'];

/** A squad's number as its name says it: in words up to the twelfth, then as `13th`, `21st`, `22nd`, `112th`. */
export function ordinal(number: number): string {
  if (number <= ORDINALS.length) return ORDINALS[number - 1]!;
  const suffix = Math.floor(number / 10) % 10 === 1 ? 'th' : (['th', 'st', 'nd', 'rd'][number % 10] ?? 'th');
  return `${number}${suffix}`;
}

/** The words of a squad's panel: its name by its kind and number, where it is posted, and what it does. */
export const SQUAD_WORDS = {
  title: { [SquadKind.Levy]: (number: number) => `Levy, ${ordinal(number)} squad` } satisfies Readonly<Record<Exclude<SquadKind, typeof SquadKind.Free>, (number: number) => string>>,
  note: 'Right-click a tile to post it.',
  spears: (spears: number, men: number) => `${spears} of ${men}`,
  post: {
    [PostKind.None]: 'None, at the camp',
    [PostKind.Gate]: 'A gate',
    [PostKind.Gap]: 'A gap',
    [PostKind.Section]: 'A section of the palisade',
    [PostKind.Ground]: 'Open ground',
  } satisfies Readonly<Record<PostKind, string>>,
  takeOffButton: { text: 'Take off', name: 'Take the squad off its post' },
  doing: {
    fighting: 'Fighting',
    posting: 'Walking to its post',
    holding: 'Holding its post',
    marching: 'Walking to the camp',
    standing: 'Standing at the camp',
  },
} as const;

/** The living men of a squad, each with the tile of the line his place holds, or -1. */
function membersOf({ frame }: Facts, squad: number): { readonly id: number; readonly tile: number }[] {
  const members = [];
  for (let at = squad * SQUAD_MEN; at < (squad + 1) * SQUAD_MEN; at++) {
    const id = frame.squadMen[at]!;
    if (id >= 0 && frame.states[id] !== VillagerState.Dead) members.push({ id, tile: frame.squadTiles[at]! });
  }
  return members;
}

const posted = ({ frame }: Facts, squad: number) => frame.squadPosts[squad] !== PostKind.None;

/** What a squad does: fighting while any of its men fights, else, posted, walking there until every man with a tile stands on it, or, at the camp, walking there until every man stands at it. */
function squadDoing(facts: Facts, squad: number): string {
  const { doing } = SQUAD_WORDS;
  const members = membersOf(facts, squad);
  if (members.some(({ id }) => facts.frame.states[id] === VillagerState.Fighting)) return doing.fighting;
  if (posted(facts, squad)) return members.every(({ id, tile }) => tile < 0 || holding(facts, id, tile)) ? doing.holding : doing.posting;
  return members.every(({ id }) => levyDoing(facts, id) === LEVY_WORDS.standing) ? doing.standing : doing.marching;
}

/** Every panel. A row or a control added here shows in the panel of its kind. */
export const PANELS: Panels = {
  villager: {
    title: (facts, { id }) => titleOf(facts, id),
    rows: [
      { label: 'Doing', read: (facts, { id }) => doing(facts, id) },
      { label: 'Carries', read: (facts, { id }) => carries(facts, id) },
      { label: 'Job', read: (facts, { id }) => (isChild(facts, id) ? ROW_WORDS.job.child : JOB_WORDS[jobOf(facts, id)].title) },
      {
        label: 'Sex and age',
        read: ({ frame }, { id }) => `${(frame.ages[id]! < GROWN_AGE ? YOUNG_SEX_WORDS : SEX_WORDS)[frame.sexes[id] as Sex]}, ${frame.ages[id]}`,
      },
      { label: 'Household', read: (facts, { id }) => householdLine(facts, facts.frame.households[id]!) },
      {
        label: 'Home',
        read: ({ frame }, { id }) => {
          if (frame.homes[frame.households[id]!] !== NO_HOME) return ROW_WORDS.home.own;
          return frame.lodgings[id] === NO_HOME ? ROW_WORDS.home.none : ROW_WORDS.home.parents;
        },
      },
      { label: 'Missed meals', read: (facts, { id }) => missedMeals(facts, id) },
      { label: 'Cold nights', read: (facts, { id }) => coldNights(facts, id) },
      {
        label: 'Health',
        shows: ({ frame }, { id }) => frame.states[id] !== VillagerState.Dead && frame.health[id]! < VILLAGER_HEALTH,
        read: ({ frame }, { id }) => ROW_WORDS.health(frame.health[id]!),
      },
    ],
  },
  squad: {
    title: ({ frame }, { squad }) => SQUAD_WORDS.title[frame.squadKinds[squad] as Exclude<SquadKind, typeof SquadKind.Free>](frame.squadNumbers[squad]!),
    note: SQUAD_WORDS.note,
    rows: [
      { label: 'Men', read: (facts, { squad }) => String(membersOf(facts, squad).length) },
      {
        label: 'Spears',
        read: (facts, { squad }) => {
          const members = membersOf(facts, squad);
          return SQUAD_WORDS.spears(members.filter(({ id }) => facts.frame.weapons[id] === Good.Spear).length, members.length);
        },
      },
      { label: 'Wounded', read: (facts, { squad }) => String(membersOf(facts, squad).filter(({ id }) => facts.frame.health[id]! < VILLAGER_HEALTH).length) },
      {
        label: 'Post',
        read: ({ frame }, { squad }) => SQUAD_WORDS.post[frame.squadPosts[squad] as PostKind],
        buttons: [
          {
            text: SQUAD_WORDS.takeOffButton.text,
            name: SQUAD_WORDS.takeOffButton.name,
            shows: (facts, { squad }) => posted(facts, squad),
            press: (_facts, { squad }) => ({ kind: 'unpostSquad', squad }),
          },
        ],
      },
      { label: 'Doing', read: (facts, { squad }) => squadDoing(facts, squad) },
    ],
  },
  shambler: {
    title: 'Shambler',
    note: 'A monster out of the wild. Daylight weakens it.',
    rows: [
      { label: 'Doing', read: ({ frame }, { row }) => SHAMBLER_WORDS[frame.monsterStates[row] as keyof typeof SHAMBLER_WORDS] },
      { label: 'Health', read: ({ frame }, { row }) => `${frame.monsterHealth[row]} of ${SHAMBLER_HEALTH}` },
    ],
  },
  houseSite: sitePanel(Building.House),
  house: {
    title: 'House',
    note: 'A finished house.',
    rows: [
      { label: 'Household', read: (facts, { slot }) => livingIn(facts, slot) },
      { label: 'Food', read: ({ frame }, { slot }) => `${frame.storeFood[slot]} of ${HOUSE_FOOD_LIMIT}` },
      { label: 'Firewood', read: ({ frame }, { slot }) => `${frame.storeFirewood[slot]} of ${HOUSE_FIREWOOD_LIMIT}` },
      {
        label: 'Fire last night',
        shows: ({ frame }) => seasonIndexAt(frame.tick) === WINTER,
        read: ({ frame }, { slot }) => {
          if (winterNightsEnded(frame.tick) === 0) return ROW_WORDS.fire.none;
          return frame.firesLastNight[slot] === 1 ? ROW_WORDS.fire.burned : ROW_WORDS.fire.out;
        },
      },
    ],
  },
  hutSite: sitePanel(Building.Hut),
  hut: workplacePanel(
    Building.Hut,
    `Its foragers pick food in the forest within ${BUILDINGS[Building.Hut].reach} tiles and carry it to the nearest store with room.`,
  ),
  barnSite: sitePanel(Building.Barn),
  barn: {
    title: 'Barn',
    note: 'A finished barn. Food in it keeps.',
    rows: [{ label: 'Food', read: ({ frame }, { slot }) => `${frame.storeFood[slot]} of ${BARN_FOOD_LIMIT}` }],
  },
  lodgeSite: sitePanel(Building.Lodge),
  lodge: workplacePanel(
    Building.Lodge,
    `Its hunters hunt deer within ${BUILDINGS[Building.Lodge].reach} tiles and carry the food to the nearest store with room.`,
  ),
  woodshedSite: sitePanel(Building.Woodshed),
  woodshed: workshopPanel(
    Building.Woodshed,
    `Its woodcutter carries logs from the stockpiles within ${BUILDINGS[Building.Woodshed].reach} tiles and splits each into 2 firewood.`,
  ),
  tailorSite: sitePanel(Building.Tailor),
  tailor: workshopPanel(
    Building.Tailor,
    `Its tailor carries hides from the stockpiles within ${BUILDINGS[Building.Tailor].reach} tiles and makes 1 piece of clothing from each 2.`,
  ),
  farmSite: sitePanel(Building.Farm),
  farm: workplacePanel(Building.Farm, `Its farmers sow the fields within ${BUILDINGS[Building.Farm].reach} tiles in spring and cut the crop once it is ripe.`, [
    { label: 'Doing', read: (facts, { slot }) => workersDoing(facts, slot) },
    { label: 'Fields', read: (facts, { slot }) => fieldsOf(facts, slot) },
    { label: 'This year', read: ({ frame }, { slot }) => FARM_WORDS.year(frame.workplaceBroughtIn[slot]!, frame.workplaceLost[slot]!) },
    {
      label: 'Last year',
      shows: ({ frame }) => dateAt(frame.tick).year > 1,
      read: ({ frame }, { slot }) => FARM_WORDS.year(frame.workplaceBroughtInLastYear[slot]!, frame.workplaceLostLastYear[slot]!),
    },
  ]),
  palisadeSite: sitePanel(Building.Palisade),
  palisade: {
    title: 'Palisade',
    note: 'A segment of the palisade. Removed, its logs are lost.',
    rows: [
      {
        label: 'Segment',
        read: () => ROW_WORDS.segment.built,
        buttons: [{ text: ROW_WORDS.removeButton.text, name: ROW_WORDS.removeButton.name, press: (_facts, { slot }) => ({ kind: 'removeSegment', slot }) }],
      },
      {
        label: 'Gate',
        read: (facts, { slot }) => {
          if (isGate(facts, slot)) return ROW_WORDS.gate.yes;
          return gateState(facts, slot) === GateState.Closing ? ROW_WORDS.gate.closing : ROW_WORDS.gate.no;
        },
        buttons: [
          {
            text: (facts, { slot }) => gateButton(facts, slot).text,
            name: (facts, { slot }) => gateButton(facts, slot).name,
            press: (facts, { slot }) => ({ kind: 'setSwitch', slot, switch: SiteSwitch.Gate, on: !isGate(facts, slot) }),
          },
        ],
      },
      {
        label: 'Doors',
        shows: (facts, { slot }) => isGate(facts, slot),
        read: (facts, { slot }) => DOORS_WORDS[gateState(facts, slot) as Exclude<GateState, typeof GateState.None>],
        buttons: [
          {
            text: (facts, { slot }) => doorsButton(facts, slot).text,
            name: (facts, { slot }) => doorsButton(facts, slot).name,
            press: (facts, { slot }) => ({ kind: 'setSwitch', slot, switch: SiteSwitch.Closed, on: !closedByPlayer(facts, slot) }),
          },
        ],
      },
      { label: 'Health', read: ({ orders }, { slot }) => ROW_WORDS.segment.health(orders.sites.health[slot]!) },
    ],
  },
  spearmakerSite: sitePanel(Building.Spearmaker),
  spearmaker: workshopPanel(
    Building.Spearmaker,
    `Its spearmaker carries logs from the stockpiles within ${BUILDINGS[Building.Spearmaker].reach} tiles and makes 1 spear from each.`,
  ),
  camp: {
    title: 'Camp',
    rows: [
      { label: 'Settlers here', read: (facts) => String(settlersAtCamp(facts)) },
      { label: 'Food', read: ({ frame }) => `${frame.storeFood[CAMP_STORE]} of ${frame.campFoodLimit}` },
      { label: 'Firewood', read: ({ frame }) => `${frame.storeFirewood[CAMP_STORE]} of ${CAMP_FIREWOOD_LIMIT}` },
      { label: 'Children', read: ({ frame }) => String(peopleOf(frame).children) },
      { label: 'Workers', read: ({ frame }) => String(peopleOf(frame).workers) },
      { label: `${OLDER_AGE} or older`, read: ({ frame }) => String(peopleOf(frame).older) },
      { label: 'This year', read: ({ frame }) => `${frame.bornThisYear} born, ${frame.diedThisYear} died` },
    ],
  },
};

function show<K extends PanelKind>(panels: Panels, kind: K, selection: PanelSelections[K], facts: Facts): PanelText {
  const panel: Panel<PanelSelections[K]> = panels[kind];
  return {
    kind,
    title: typeof panel.title === 'string' ? panel.title : panel.title(facts, selection),
    ...(panel.note === undefined ? {} : { note: panel.note }),
    rows: panel.rows.filter(({ shows }) => shows?.(facts, selection) ?? true).map(({ label, read, buttons }) => ({
      label,
      value: read(facts, selection),
      ...(buttons && {
        buttons: buttons.filter(({ shows }) => shows?.(facts, selection) ?? true).map(({ text, name, disabled, press }) => ({
          text: typeof text === 'string' ? text : text(facts, selection),
          name: typeof name === 'string' ? name : name(facts, selection),
          disabled: disabled?.(facts, selection) ?? false,
          press: () => press(facts, selection),
        })),
      }),
    })),
  };
}

/**
 * The selection while what it names still stands, or null: a site cancelled or its slot taken by a site elsewhere
 * clears it, and so does a shambler gone from `monsterStates`, and a squad once the man it was picked by no longer
 * serves in its row of `squads`.
 */
export function keepSelection(selection: Selection | null, orders: Orders, monsterStates: Uint8Array = new Uint8Array(0), squads: Int16Array = new Int16Array(0)): Selection | null {
  if (selection?.kind === 'squad') return squads[selection.id] === selection.squad ? selection : null;
  if (selection?.kind === 'shambler') return (monsterStates[selection.row] ?? MonsterState.Gone) === MonsterState.Gone ? null : selection;
  if (selection?.kind !== 'building') return selection;
  const { state, x, y } = orders.sites;
  const standing = state[selection.slot] !== SiteState.Free;
  return standing && y[selection.slot]! * orders.size + x[selection.slot]! === selection.anchor ? selection : null;
}

/**
 * What a click selects from what it picked and what was selected: a levied man of a squad picks his squad, and a
 * click on the man the squad was picked by picks the man, so clicks on him go from the squad to him and back.
 */
export function clickSelection(picked: Selection | null, current: Selection | null, squads: Int16Array): Selection | null {
  if (picked?.kind !== 'villager') return picked;
  const squad = squads[picked.id] ?? -1;
  if (squad < 0) return picked;
  const again = current?.kind === 'squad' && current.squad === squad && current.id === picked.id;
  return again ? picked : { kind: 'squad', squad, id: picked.id };
}

/** What the panel of a standing selection says. */
export function readPanel(selection: Selection, facts: Facts, panels: Panels = PANELS): PanelText {
  switch (selection.kind) {
    case 'villager':
      return show(panels, 'villager', selection, facts);
    case 'squad':
      return show(panels, 'squad', selection, facts);
    case 'shambler':
      return show(panels, 'shambler', selection, facts);
    case 'building': {
      const { name } = kindOf(facts.orders.sites, selection.slot);
      return show(panels, facts.orders.sites.state[selection.slot] === SiteState.Built ? name : `${name}Site`, selection, facts);
    }
    case 'camp':
      return show(panels, 'camp', selection, facts);
  }
}

/** The tiles a selected squad's line holds, one per place, -1 for a place with none, or null while no posted squad is selected. */
export function lineOf(selection: Selection | null, { frame }: Facts): Int32Array | null {
  if (selection?.kind !== 'squad' || frame.squadPosts[selection.squad] === PostKind.None) return null;
  return frame.squadTiles.subarray(selection.squad * SQUAD_MEN, (selection.squad + 1) * SQUAD_MEN);
}

/** The ring around a building clears the corners of its footprint by this much, in tiles. */
const MARK_CLEARANCE = 0.18;

/**
 * Where the mark of a standing selection goes on the map, or null while a selected settler is inside its house or
 * once it died, or once a selected shambler is gone. A squad's ring is on the man it was picked by.
 */
export function markPlace(selection: Selection, { map, orders, camp, frame }: Facts): MarkPlace | null {
  switch (selection.kind) {
    case 'villager':
    case 'squad':
      if (frame.states[selection.id] === VillagerState.Inside || frame.states[selection.id] === VillagerState.Dead) return null;
      return { x: frame.villagers[selection.id * 2]!, y: frame.villagers[selection.id * 2 + 1]!, radius: 0.55 };
    case 'shambler':
      if (frame.monsterStates[selection.row] === MonsterState.Gone) return null;
      return { x: frame.monsters[selection.row * 2]!, y: frame.monsters[selection.row * 2 + 1]!, radius: 0.8 };
    case 'building': {
      const { sites } = orders;
      return { x: siteMidX(sites, selection.slot), y: siteMidY(sites, selection.slot), radius: kindOf(sites, selection.slot).side / Math.SQRT2 + MARK_CLEARANCE };
    }
    case 'camp':
      return { x: (camp % map.size) + 0.5, y: Math.floor(camp / map.size) + 0.5, radius: CAMP_RADIUS + 0.3 };
  }
}

/** The order a right-click on a tile gives while a squad is selected: post it there. Off the map, or with no squad selected, none. */
export function postCommand(selection: Selection | null, tile: PickedTile): Command | null {
  return selection?.kind === 'squad' && tile.onMap ? { kind: 'postSquad', squad: selection.squad, x: tile.x, y: tile.y } : null;
}

/** The most a press may travel, in pixels, and still count as a click rather than a drag of the camera. */
const CLICK_TRAVEL_PX = 5;

const setText = (node: HTMLElement, text: string) => {
  if (node.textContent !== text) node.textContent = text;
};

interface SelectionSetup {
  readonly map: TileMap;
  readonly orders: Orders;
  readonly fields: FieldTiles;
  readonly camp: number;
  readonly canvas: HTMLCanvasElement;
  readonly camera: PerspectiveCamera;
  readonly mark: ReturnType<typeof createSelectionMark>;
  /** True while no order tool is active. Only then does a click select. */
  readonly mainButtonPans: () => boolean;
  /** Sends a command that a control's button gives to the simulation. */
  readonly send: (command: Command) => void;
  readonly panels?: Panels;
}

const MAIN_BUTTON = 0;
const SECONDARY_BUTTON = 2;

/**
 * Lets the player select a settler, a shambler, a building, or the camp with a click while
 * no order tool is active, rings it on the map, and says in a panel what it is
 * and what it is doing. A click on bare ground, the close button, or Escape
 * clears the selection. A right-click on a tile posts a selected squad there.
 */
export function mountSelection(root: HTMLElement, { map, orders, fields, camp, canvas, camera, mark, mainButtonPans, send, panels = PANELS }: SelectionSetup) {
  const pick = createPicker(map, camera);
  const panel = document.createElement('section');
  panel.className = 'selection';
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', 'Selection');
  panel.hidden = true;
  const title = document.createElement('h2');
  const note = document.createElement('p');
  const list = document.createElement('dl');
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'close';
  close.setAttribute('aria-label', 'Close selection');
  close.textContent = '×';
  panel.append(close, title, note, list);
  root.append(panel);

  let selection: Selection | null = null;
  let frame: SimFrame | null = null;
  let shown: string | null = null;
  let values: HTMLElement[] = [];
  let controls: HTMLButtonElement[][] = [];
  let text: PanelText | null = null;

  const facts = (): Facts | null => (frame ? { map, orders, fields, camp, frame } : null);

  const refresh = () => {
    selection = keepSelection(selection, orders, frame?.monsterStates, frame?.squads);
    const known = facts();
    if (!selection || !known) {
      panel.hidden = true;
      return;
    }
    text = readPanel(selection, known, panels);
    const layout = [text.kind, ...text.rows.map(({ label, buttons = [] }) => `${label}:${buttons.length}`)].join('|');
    if (layout !== shown) {
      shown = layout;
      values = text.rows.map(() => document.createElement('span'));
      controls = text.rows.map(({ buttons = [] }, row) =>
        buttons.map(({ text: face, name: accessible }, index) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = face;
          button.setAttribute('aria-label', accessible);
          button.addEventListener('mousedown', (event) => event.preventDefault());
          button.addEventListener('click', () => {
            const pressed = text?.rows[row]?.buttons?.[index];
            if (pressed && !pressed.disabled) send(pressed.press());
          });
          return button;
        }),
      );
      list.replaceChildren(
        ...text.rows.flatMap(({ label }, row) => {
          const name = document.createElement('dt');
          name.textContent = label;
          const value = document.createElement('dd');
          value.append(values[row]!, ...controls[row]!);
          return [name, value];
        }),
      );
      list.hidden = text.rows.length === 0;
      note.hidden = text.note === undefined;
    }
    setText(title, text.title);
    setText(note, text.note ?? '');
    text.rows.forEach(({ value, buttons = [] }, row) => {
      setText(values[row]!, value);
      buttons.forEach(({ text: face, name: accessible, disabled }, index) => {
        const button = controls[row]![index]!;
        button.disabled = disabled;
        setText(button, face);
        if (button.getAttribute('aria-label') !== accessible) button.setAttribute('aria-label', accessible);
      });
    });
    panel.hidden = false;
  };

  const select = (next: Selection | null) => {
    selection = next;
    refresh();
  };

  // A pointer press must not keep focus, or the next Space would press the button instead of pausing.
  close.addEventListener('mousedown', (event) => event.preventDefault());
  close.addEventListener('click', () => select(null));

  let press: { pointer: number; button: number; x: number; y: number; travel: number } | null = null;
  canvas.addEventListener('pointerdown', (event) => {
    const counts = event.button === MAIN_BUTTON || (event.button === SECONDARY_BUTTON && selection?.kind === 'squad');
    press = counts && mainButtonPans() ? { pointer: event.pointerId, button: event.button, x: event.clientX, y: event.clientY, travel: 0 } : null;
  });
  canvas.addEventListener('pointermove', (event) => {
    if (press?.pointer !== event.pointerId) return;
    press.travel += Math.hypot(event.clientX - press.x, event.clientY - press.y);
    press.x = event.clientX;
    press.y = event.clientY;
  });
  canvas.addEventListener('pointerup', (event) => {
    const pressed = press;
    press = null;
    if (pressed?.pointer !== event.pointerId || event.button !== pressed.button || !mainButtonPans() || !frame) return;
    const travel = pressed.travel + Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y);
    if (travel > CLICK_TRAVEL_PX) return;
    if (event.button === SECONDARY_BUTTON) {
      const command = postCommand(selection, pick(event.clientX, event.clientY, canvas.clientWidth, canvas.clientHeight));
      if (command) send(command);
      return;
    }
    const scene = { map, orders, camp, villagers: frame.villagers, states: frame.states, monsters: frame.monsters, monsterStates: frame.monsterStates };
    select(clickSelection(pickSelection(scene, camera, event.clientX, event.clientY, canvas.clientWidth, canvas.clientHeight), selection, frame.squads));
  });
  canvas.addEventListener('pointercancel', () => {
    press = null;
  });

  window.addEventListener('keydown', (event) => {
    if (event.code !== 'Escape' || event.defaultPrevented || event.repeat || !mainButtonPans() || !selection) return;
    select(null);
  });

  return {
    /** Takes in a frame from the worker, after the world has applied its tile and order changes. */
    heard(data: SimFrame) {
      frame = data;
      refresh();
    },
    /** Moves the mark onto the selection, as a settler walks, and onto a selected squad's line. Call once a frame, after the camera moved and before the scene renders. */
    follow() {
      const known = facts();
      mark.show(selection && known ? markPlace(selection, known) : null, camera, canvas.clientHeight);
      mark.showLine(known ? lineOf(selection, known) : null, camera, canvas.clientHeight);
    },
  };
}
