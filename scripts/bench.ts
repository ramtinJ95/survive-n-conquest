import { fullGC } from 'bun:jsc';
import { arch, cpus, loadavg, platform, totalmem } from 'node:os';
import { BUILDING } from '../src/sim/building';
import { AnimalKind } from '../src/sim/animals';
import { BUILDINGS, Building, Job } from '../src/sim/buildings';
import { MINUTES_PER_DAY, OPENING_MINUTE, TICKS_PER_DAY, TICKS_PER_SECOND, dateAt, seasonAt, tickOfDay } from '../src/sim/calendar';
import { CARRYING } from '../src/sim/carrying';
import { dawnTick, isDawn, isNight } from '../src/sim/daylight';
import { EATING } from '../src/sim/eating';
import { SOWING } from '../src/sim/fields';
import { CUTTING, FETCHING_CROP } from '../src/sim/harvest';
import { FORAGING } from '../src/sim/foraging';
import { Good } from '../src/sim/goods';
import { GATHERING } from '../src/sim/gathering';
import { FETCHING_KILL, HUNTING } from '../src/sim/hunting';
import { jobOf } from '../src/sim/jobs';
import { TileKind, type TileMap, tileAt, walkable } from '../src/sim/map';
import { campTile } from '../src/sim/camp';
import { generateMap } from '../src/sim/mapgen';
import { Claim, MAX_SITES, SiteState, SiteSwitch, switchedOn } from '../src/sim/orders';
import { CLEAR_OF, MAX_MONSTERS, MonsterState, strayTiles } from '../src/sim/monsters';
import { type Readiness, readinessOf } from '../src/sim/readiness';
import { BENCHMARK_POPULATION, type Population, type Sim, type StartingHousehold, type StartingSettler, type Tally, applyCommand, createSim, step } from '../src/sim/sim';
import { MAX_SQUADS, PostKind, SquadKind } from '../src/sim/squads';
import { SUPPLYING } from '../src/sim/supplying';
import { NO_HOME } from '../src/sim/households';
import { STOCKING } from '../src/sim/stocking';
import { CAMP_STORE, StoreKind, storeKind } from '../src/sim/stores';
import { TASK_KINDS } from '../src/sim/tasks';
import { Cause, NO_TASK, THINK_GROUPS, VILLAGER_ROWS, VillagerState } from '../src/sim/villagerState';
import { WORK_AGE, ageAt } from '../src/sim/aging';
import { isSingle } from '../src/sim/pairing';
import { Sex } from '../src/sim/names';
import { die } from '../src/sim/villagers';
import { WEARING } from '../src/sim/wearing';
import { Stop, WORKSHOP } from '../src/sim/workshops';

const SEED = 7;
const SIZES = [256, 512];
const WARMUP_TICKS = 2_000;
const MEASURED_TICKS = 10_000;
const LIMIT_MS = 4;
const BUDGET_AT_8X_MS = 1000 / (TICKS_PER_SECOND * 8);
/** A measurement counts only while at least this share of daytime villager-ticks holds a task. */
const LEAST_BUSY = 0.9;
/** Grass within this many tiles of the camp, on either axis, stays bare on the benchmark map. */
const BARE_REACH = 16;
/**
 * Tiles whose x and y are both multiples of this get no tree on the benchmark
 * map, so a stockpile tile lies within a step of every grove and rock face. At
 * 3 the 256 map ends the measured ticks with room on a quarter of its stockpile
 * tiles, and at 4 it runs out of room.
 */
const STOCKPILE_SPACING = 2;
/**
 * House sites stand on a grid of this many by this many cells, one at the
 * center of each cell, so the 1500 villagers build across the whole map. A site
 * the rules refuse is left out. The grid stayed at 16 when `MAX_SITES` grew to
 * 1,024, so the load is the one measured before: a grid of 32 placed 728 sites
 * on the 256 map, raised supplying from 8% to 31% of the work, and still housed
 * no more households by the end.
 */
const SITE_GRID = 16;
/**
 * Forager's huts stand on a grid of this many by this many cells, anchored at
 * the center of each cell, between the house sites. A hut the rules refuse is
 * left out. At 8 the 20-tile reaches of the huts cover 98% of the 256 map and
 * 31% of the 512 map. Every tree is marked, so the choppers fell much of the
 * forage under the foragers.
 */
const HUT_GRID = 8;
/**
 * Barns stand on a grid of this many by this many cells, centered on each
 * cell, apart from the house sites and the huts. A barn the rules refuse is
 * left out.
 */
const BARN_GRID = 4;
/**
 * Hunter's lodges stand on a grid of this many by this many cells, anchored a
 * quarter of a cell east of each barn's center, so no lodge lies on a barn,
 * a hut, or a house site. A lodge the rules refuse is left out.
 */
const LODGE_GRID = 4;
/**
 * Woodsheds stand on a grid of this many by this many cells, anchored a
 * quarter of a cell west of each barn's center, so no woodshed lies on a barn,
 * a lodge, a hut, or a house site. A woodshed the rules refuse is left out.
 * `--no-woodsheds` places none, and leaves their trees standing, for the load
 * measured before them.
 */
const WOODSHED_GRID = process.argv.includes('--no-woodsheds') ? 0 : 4;
/**
 * Tailor's huts stand on the lodges' grid, each 3 tiles south of its lodge's
 * anchor, so the hides of the lodge's kills lie within its 30 tiles. Every open
 * tile is a stockpile, so a hide goes onto the stockpile tile nearest its kill:
 * a quarter of a cell north of the barns, with a lodge a quarter of a cell east,
 * the huts on the 256 map took no hide. A tailor's hut the rules refuse is left
 * out. `--no-tailors` places none.
 */
const TAILOR_GRID = process.argv.includes('--no-tailors') ? 0 : LODGE_GRID;
const TAILOR_BESIDE_LODGE = 3;
/**
 * Farms stand on the barns' grid, each anchored a quarter of a cell south of
 * its barn's center, so no farm lies on a barn, a lodge, a woodshed, a tailor's
 * hut, a hut, or a house site. Each farm's field is `FIELD.width` by
 * `FIELD.depth` tiles of grass, from `FIELD.south` tiles south of the farm's
 * anchor and centered on it, well within its 20 tiles. The forest of a field
 * turns to grass, as a site's trees are cleared. A farm the rules refuse is
 * left out, and so is a field tile of water or rock. `--no-farms` places
 * neither.
 */
const FARM_GRID = process.argv.includes('--no-farms') ? 0 : BARN_GRID;
/**
 * One spearmaker's hut stands on the first tile, ring by ring outward from
 * `SPEARMAKER_FROM` tiles around the camp and row by row in each ring, that
 * the rules take, placed after every other building so each keeps its slot.
 * `--no-spears` places none, for the settlement measured before it.
 */
const SPEARMAKERS = process.argv.includes('--no-spears') ? 0 : 1;
const SPEARMAKER_FROM = 4;
const FIELD = { width: 6, depth: 4, south: 3 };
/**
 * A square palisade ring this many tiles from the camp, ordered as lines of
 * the palisade tool after every building, so each building keeps its slot, and
 * before the stockpile. Its tiles keep no tree, so the north, east and south
 * sides run whole between the buildings and the water on them, and the west
 * side runs in lines of `WEST_GAP_EVERY` - 1 segments with a gap after each. A
 * stray that meets the north, east or south side has a long way round to a gap
 * and breaks a segment, while the settlers keep several ways out. Each tile that refuses a
 * segment, as a building or water does, or one that would cut land off from
 * the camp, is a gap too. The settlers supply and build it as any site.
 * `--no-palisade` orders none, for the settlement measured before it.
 */
const PALISADE_RING = process.argv.includes('--no-palisade') ? 0 : 8;
const WEST_GAP_EVERY = 4;
/** The measured tick of the spring, winter, and harvest runs at which the player takes down the first finished segment of the ring, timed with its step. */
const REMOVE_SEGMENT_AT = 5_000;
/**
 * The winter run warms up to the midnight that opens day 10, the first day of
 * winter, and measures its three nights and the dawn of spring after them. Its
 * camp starts with food for every villager's meals of the year, so the
 * villagers live to the winter and the deaths it measures are the winter's.
 * Foraging stops in winter, so only the tick time decides whether it passes.
 * `--no-winter` leaves it out.
 */
const WINTER = { warmupTicks: 9 * TICKS_PER_DAY - (OPENING_MINUTE * TICKS_PER_DAY) / MINUTES_PER_DAY, campFood: 20_000 };
/**
 * The harvest run warms up to the midnight that opens day 7, the first day of
 * autumn, so the fields its farms sowed in the warm-up's spring ripen at the
 * dawns of days 7 and 8 and are cut and carried in during its measured ticks,
 * and the frost falls in them, at the dusk of day 9 on seed 7. No run of
 * `MEASURED_TICKS` holds both the dawn of day 6 and that frost, so the tiles
 * that ripen at day 6 are cut in the warm-up. Its camp starts with the winter
 * run's food, so the villagers live to it. Only the tick time, the living, a
 * tile cut, and the frost decide whether it passes. `--no-harvest` leaves it
 * out, and so does `--no-farms`, which leaves it nothing to cut.
 */
const HARVEST = { warmupTicks: 6 * TICKS_PER_DAY - (OPENING_MINUTE * TICKS_PER_DAY) / MINUTES_PER_DAY, campFood: WINTER.campFood };
const RUNS = ['spring', 'winter', ...(FARM_GRID === 0 ? [] : ['harvest'])].filter((run) => !process.argv.includes(`--no-${run}`));
/**
 * The night run warms up the winter run's settlement to the dusk of day 10, the first winter day, on the 512 map, with
 * no looping monsters. At that dusk `NIGHT.strays` shamblers come out under stage 7's rules, as `strayNight` sets them,
 * on the few tiles of the ring that lie 20 tiles clear of the settlement that covers the map. It measures from that dusk to
 * `NIGHT.afterDawn` ticks after the dawn, so the shamblers come out, walk, turn back, and fall in the measured ticks.
 * `--no-night` leaves it out, and `--night-strays n` puts out n in place of 3000.
 */
const NIGHT_STRAYS_AT = process.argv.indexOf('--night-strays');
const NIGHT = { size: 512, day: 9, strays: NIGHT_STRAYS_AT < 0 ? MAX_MONSTERS : Number(process.argv[NIGHT_STRAYS_AT + 1]), afterDawn: 500 } as const;
const NIGHT_WARMUP = WINTER.warmupTicks + TICKS_PER_DAY - dawnTick('Winter');
/**
 * `beforeDusk` ticks before the night run's dusk, in its warm-up, the player makes a gate of the finished segment nearest the
 * middle of the ring's north, east and south sides, which run whole, so the settlers come and go through them too.
 * The player closes the east gate at measured tick `close` and opens it again at `open`. A close waits for an empty
 * tile, so the bench times the command with its step and the tick in which the gate's tile closes. `--no-gates` makes none.
 */
const NIGHT_GATES = process.argv.includes('--no-gates') ? null : { beforeDusk: 600, close: 200, open: 800 };
/**
 * In the tick the bell rings, the player posts the levy's squads in the order they formed: the first three at the north,
 * east and south gates, then one at each third finished segment of the ring that is no gate, in ring order, until the
 * ring or the squads run out. The rest stay at the camp. The bench times the posts with the bell's call. `--no-squads` posts none.
 */
const NIGHT_SQUADS = !process.argv.includes('--no-squads');
/** The youngest and the oldest age of the settlement in its later years, every age between as likely as another. */
const AGES = { youngest: 16, oldest: 75 };
/**
 * Of the settlers of 60 or older, one in `NEAR_END.every` has a span one year above its age, so it reaches the span at
 * tick 7,200 and dies at the dawn of day 4, in the spring run's measured ticks. Another one in as many has a span four
 * years above, reached at tick 28,800, and dies at the dawn of day 11, in the winter run's.
 */
const NEAR_END = { every: 8, springYears: 1, winterYears: 4, fromAge: 60 };
/** Every other settler lives at least this many years past its age, so it dies of nothing but hunger and cold here. */
const LEAST_YEARS_LEFT = 5;
/** `--dead-rows` adds this many settlers after the living ones and kills them before the first tick. */
const DEAD_ROWS = process.argv.includes('--dead-rows') ? 1_500 : 0;

/**
 * Of the households whose woman is from `CHILDREN.fromAge` to `CHILDREN.toAge`, household `h` has `h % 3` children at
 * home under 10, and every `CHILDREN.fullEvery`th one 3, so that some houses hold 5. A child is a year or more younger
 * than the one before it, no child is older than its mother less 16, and the eldest is at most `CHILDREN.oldest`. A
 * child of 9 starts to work at the dawn of day 4, in the spring run's measured ticks, and one of 6 at the dawn of day 11,
 * in the winter run's.
 */
const CHILDREN = { fromAge: 18, toAge: 45, fullEvery: 7, oldest: 9 };
/**
 * Of the households whose woman is from `GROWN_CHILD.fromAge` to `GROWN_CHILD.toAge`, each has one single child at home.
 * An even-numbered household has a son of 16 to 20, grown at the start. An odd-numbered one has a daughter of 15, who is
 * 16 from tick 7,200 and pairs at the dawn of day 4, in the spring run's measured ticks, or every other one a daughter
 * of 12, who is 16 from tick 28,800 and pairs at the dawn of day 11, in the winter run's. No single woman is grown
 * before then, so no household forms in the warm-up ticks of the spring run.
 */
const GROWN_CHILD = { fromAge: 46, toAge: 60, sons: 16, springDaughters: 15, winterDaughters: 12 };
/** Household `h`'s man is `AGES.youngest + (h * AGE_STEP) % range` years old, so the ages of the low-numbered households, which get the houses first, spread over the whole range. */
const AGE_STEP = 37;
/** Every household formed this many dawns before the map's first tick, so a household with a house draws for a birth at every dawn it qualifies. */
const FORMED_DAWNS_AGO = 100;

/**
 * `count` settlers in households, ids from `first`: couples of every age from `AGES.youngest` to `AGES.oldest`, with
 * stated spans, and with `children` their children under 10 at home, whose spans the seed draws. The last household
 * takes only the children that fit in `count`.
 */
function laterYears(count: number, first: number, children: boolean): StartingHousehold[] {
  const span = (id: number, age: number) => {
    if (age >= NEAR_END.fromAge && id % NEAR_END.every === 0) return age + NEAR_END.springYears;
    if (age >= NEAR_END.fromAge && id % NEAR_END.every === NEAR_END.every / 2) return age + NEAR_END.winterYears;
    return Math.max(age + LEAST_YEARS_LEFT, 60 + ((id * 13) % 21));
  };
  const range = AGES.oldest - AGES.youngest + 1;
  const households: StartingHousehold[] = [];
  let id = first;
  for (let h = 0; id < first + count; h++) {
    const man = AGES.youngest + ((h * AGE_STEP) % range);
    const woman = Math.min(Math.max(man - 2 + (h % 5), AGES.youngest), AGES.oldest);
    const members: StartingSettler[] = [
      { sex: Sex.Man, age: man, span: span(id, man) },
      { sex: Sex.Woman, age: woman, span: span(id + 1, woman) },
    ];
    const mothers = children && woman >= CHILDREN.fromAge && woman <= CHILDREN.toAge;
    const wanted = !mothers ? 0 : h % CHILDREN.fullEvery === 0 ? 3 : h % 3;
    const grown = children && woman >= GROWN_CHILD.fromAge && woman <= GROWN_CHILD.toAge && first + count - id > members.length;
    if (grown && h % 2 === 0) members.push({ sex: Sex.Man, age: GROWN_CHILD.sons + (h % 5) });
    else if (grown) members.push({ sex: Sex.Woman, age: h % 4 === 1 ? GROWN_CHILD.springDaughters : GROWN_CHILD.winterDaughters });
    const room = first + count - id - members.length;
    for (let child = 0; child < Math.min(wanted, room); child++) {
      const age = Math.max(0, Math.min(CHILDREN.oldest, woman - 16) - 3 * child - (h % 2));
      members.push({ sex: (h + child) % 2 === 0 ? Sex.Woman : Sex.Man, age });
    }
    households.push({ members, dawnsSeen: FORMED_DAWNS_AGO });
    id += members.length;
  }
  return households;
}

/** The settlement in its later years: the benchmark's living settlers, then `DEAD_ROWS` more who die before the first tick. */
const LATER_YEARS: Population = {
  ...BENCHMARK_POPULATION,
  villagers: BENCHMARK_POPULATION.villagers + DEAD_ROWS,
  settlers: [...laterYears(BENCHMARK_POPULATION.villagers, 0, true), ...laterYears(DEAD_ROWS, BENCHMARK_POPULATION.villagers, false)],
};
const SUPPLY = TASK_KINDS.indexOf(SUPPLYING) + 1;
const CARRY = TASK_KINDS.indexOf(CARRYING) + 1;
const EAT = TASK_KINDS.indexOf(EATING) + 1;
const SOW = TASK_KINDS.indexOf(SOWING) + 1;
const KINDS = [
  ['eating', EAT],
  ['stocking', TASK_KINDS.indexOf(STOCKING) + 1],
  ['fetching clothing', TASK_KINDS.indexOf(WEARING) + 1],
  ['building', TASK_KINDS.indexOf(BUILDING) + 1],
  ['supplying', SUPPLY],
  ['carrying', CARRY],
  ['gathering', TASK_KINDS.indexOf(GATHERING) + 1],
  ['foraging', TASK_KINDS.indexOf(FORAGING) + 1],
  ['fetching a kill', TASK_KINDS.indexOf(FETCHING_KILL) + 1],
  ['hunting', TASK_KINDS.indexOf(HUNTING) + 1],
  ['working a workshop', TASK_KINDS.indexOf(WORKSHOP) + 1],
  ['sowing', SOW],
  ['fetching a crop', TASK_KINDS.indexOf(FETCHING_CROP) + 1],
  ['cutting', TASK_KINDS.indexOf(CUTTING) + 1],
] as const;
const TALLIED = ['felled', 'quarried', 'stocked', 'delivered', 'built', 'foraged'] as const satisfies readonly (keyof Tally)[];
const FED = ['meals', 'missed', 'carriedHome', 'fromGround', 'toCamp', 'died'] as const satisfies readonly (keyof Tally)[];
const WARMED = ['coldNights', 'froze', 'starved', 'fires', 'burnt', 'firewoodHome', 'firewoodToCamp'] as const satisfies readonly (keyof Tally)[];
const HUNTED = ['shots', 'kills', 'hunted', 'huntedIn', 'fromGround', 'hides', 'spoiled'] as const satisfies readonly (keyof Tally)[];
/** The goods a stockpile takes, at index `good - 1`. */
const GOOD_NAMES = ['logs', 'stone'] as const;
/** Every villager makes its dusk or dawn choice within one think cycle, so each turn of the light is measured over this many ticks. */
const TURN_TICKS = THINK_GROUPS;

function countSingle(sim: Sim): number {
  let single = 0;
  for (let id = 0; id < sim.villagers.count; id++) if (isSingle(sim, id)) single++;
  return single;
}

function countChildren(sim: Sim): number {
  let children = 0;
  for (let id = 0; id < sim.villagers.count; id++) if (sim.villagers.state[id] !== VillagerState.Dead && sim.villagers.child[id] === 1) children++;
  return children;
}

const sum = (values: Uint32Array) => values.reduce((total, value) => total + value, 0);

function quantile(sorted: Float64Array, q: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]!;
}

function offLand(map: TileMap, x: Float32Array, y: Float32Array, rows = x.length): number {
  let count = 0;
  for (let id = 0; id < rows; id++) {
    const inside = x[id]! >= 0 && y[id]! >= 0 && x[id]! < map.size && y[id]! < map.size;
    if (!inside || !walkable(map, tileAt(map, x[id]!, y[id]!))) count++;
  }
  return count;
}

function spentRock(map: TileMap): number {
  let bare = 0;
  for (let tile = 0; tile < map.size * map.size; tile++) if (map.kinds[tile] === TileKind.Bare) bare++;
  return bare;
}

/** The center tile of each cell of a grid of `grid` by `grid` cells. */
function cellCenters(size: number, grid: number): [number, number][] {
  const cell = size / grid;
  return Array.from({ length: grid * grid }, (_, i) => [
    Math.floor(((i % grid) + 0.5) * cell),
    Math.floor((Math.floor(i / grid) + 0.5) * cell),
  ]);
}

/** Finished buildings of a kind. */
function built(sim: Sim, kind: Building): number {
  const { sites } = sim.orders;
  let count = 0;
  for (let slot = 0; slot < sites.used; slot++) if (sites.state[slot] === SiteState.Built && sites.kind[slot] === kind) count++;
  return count;
}

function barnFood(sim: Sim): number {
  let food = 0;
  for (let i = 0; i < sim.stores.barnCount; i++) food += sim.stores.held[Good.Food - 1]![sim.stores.barns[i]!]!;
  return food;
}

function firewoodIn(sim: Sim, kind: StoreKind): number {
  let firewood = 0;
  for (let slot = 0; slot < sim.orders.sites.used; slot++) if (storeKind(sim.orders, slot) === kind) firewood += sim.stores.held[Good.Firewood - 1]![slot]!;
  return firewood;
}

/** The clothing in the tailor's huts. With the pieces put on, its growth over the measured ticks is the clothing made in them. */
/** The spears in every store. Only the levy takes a spear out of a spearmaker's hut, and no run but the night run rings the bell, so every spear made in them is there. */
function spearsHeld(sim: Sim): number {
  return sim.stores.held[Good.Spear - 1]!.reduce((total, units) => total + units, 0);
}

/** The spears on the ground, each dropped where a levied man who held it died. */
function spearsOnGround(sim: Sim): number {
  const { stackGood, stackSize } = sim.map;
  let spears = 0;
  for (let tile = 0; tile < stackGood.length; tile++) if (stackGood[tile] === Good.Spear) spears += stackSize[tile]!;
  return spears;
}

function tailorClothing(sim: Sim): number {
  let clothing = 0;
  for (let slot = 0; slot < sim.orders.sites.used; slot++) clothing += sim.stores.held[Good.Clothing - 1]![slot]!;
  return clothing;
}

/** The living villagers that wear clothing. */
function clothed(sim: Sim): number {
  let count = 0;
  for (let id = 0; id < sim.villagers.count; id++) if (sim.villagers.state[id] !== VillagerState.Dead && sim.villagers.worn[id] === Good.Clothing) count++;
  return count;
}

/** The hides on stockpile tiles. */
function stockedHides(sim: Sim): number {
  const { map } = sim;
  let hides = 0;
  for (let tile = 0; tile < map.size * map.size; tile++) if (map.stackGood[tile] === Good.Hide && sim.orders.claims[tile] === Claim.Stockpile) hides += map.stackSize[tile]!;
  return hides;
}

/** Living villagers who hold a job. */
function holding(sim: Sim, job: Job): number {
  let count = 0;
  for (let id = 0; id < sim.villagers.count; id++) if (sim.villagers.state[id] !== VillagerState.Dead && jobOf(sim, id) === job) count++;
  return count;
}

function inside(sim: Sim): number {
  return sim.villagers.state.reduce((count, state) => count + (state === VillagerState.Inside ? 1 : 0), 0);
}

function hungry(sim: Sim): number {
  const { missedMeals, state } = sim.villagers;
  let count = 0;
  for (let id = 0; id < sim.villagers.count; id++) if (missedMeals[id]! > 0 && state[id] !== VillagerState.Dead) count++;
  return count;
}

/** Living villagers on their spot at the camp. */
function atCamp(sim: Sim): number {
  let count = 0;
  for (let id = 0; id < sim.villagers.count; id++) {
    const { x, y, spotX, spotY, state } = sim.villagers;
    if (state[id] !== VillagerState.Dead && x[id] === spotX[id] && y[id] === spotY[id]) count++;
  }
  return count;
}

// JavaScriptCore scans the stack conservatively. Made in its own frame, the source map leaves no stale pointer that would keep it alive into the measured ticks.
// The generated forest has a tree on one tile in six, and 1500 villagers fell every one they can reach on the 256 map
// before the measured ticks end. The benchmark map keeps the seed's terrain and adds a tree to every forest tile, and to
// every grass tile farther than `BARE_REACH` from the camp, so the work lasts and still lies a walk away from the camp.
// The tiles of each site on the site grid, of each hut on the hut grid, and of each barn on the barn grid keep no tree, so the site can be placed.
/** The field of a farm anchored on (x, y). */
const fieldOf = (x: number, y: number) => ({ x0: x - FIELD.width / 2 + 1, y0: y + FIELD.south, x1: x + FIELD.width / 2, y1: y + FIELD.south + FIELD.depth - 1 });

function setUp(
  size: number,
  population: Population,
): {
  sim: Sim;
  sites: number;
  huts: number;
  barns: number;
  lodges: number;
  woodsheds: number;
  tailors: number;
  farms: number;
  fieldTiles: number;
  spearmakers: number;
  segments: number;
  gaps: number;
} {
  const map = generateMap(SEED, size);
  const camp = campTile(map);
  for (let tile = 0; tile < size * size; tile++) {
    const x = tile % size;
    const y = Math.floor(tile / size);
    const far = Math.max(Math.abs(x - (camp % size)), Math.abs(y - Math.floor(camp / size))) > BARE_REACH;
    const lattice = x % STOCKPILE_SPACING === 0 && y % STOCKPILE_SPACING === 0;
    if (!lattice && (map.kinds[tile] === TileKind.Forest || (far && map.kinds[tile] === TileKind.Grass))) map.trees[tile] = 1;
  }
  const centers = cellCenters(size, SITE_GRID);
  for (const [x, y] of centers) {
    for (let ty = y - 1; ty <= y + 1; ty++) map.trees.fill(0, ty * size + x - 1, ty * size + x + 2);
  }
  const anchors = cellCenters(size, HUT_GRID);
  for (const [x, y] of anchors) {
    for (let ty = y; ty <= y + 1; ty++) map.trees.fill(0, ty * size + x, ty * size + x + 2);
  }
  const barnCenters = cellCenters(size, BARN_GRID);
  for (const [x, y] of barnCenters) {
    for (let ty = y - 1; ty <= y + 1; ty++) map.trees.fill(0, ty * size + x - 1, ty * size + x + 2);
  }
  const lodgeAnchors = cellCenters(size, LODGE_GRID).map(([x, y]): [number, number] => [x + Math.floor(size / LODGE_GRID / 4), y]);
  for (const [x, y] of lodgeAnchors) {
    for (let ty = y; ty <= y + 1; ty++) map.trees.fill(0, ty * size + x, ty * size + x + 2);
  }
  const shedAnchors = WOODSHED_GRID === 0 ? [] : cellCenters(size, WOODSHED_GRID).map(([x, y]): [number, number] => [x - Math.floor(size / WOODSHED_GRID / 4), y]);
  for (const [x, y] of shedAnchors) {
    for (let ty = y; ty <= y + 1; ty++) map.trees.fill(0, ty * size + x, ty * size + x + 2);
  }
  const tailorAnchors = TAILOR_GRID === 0 ? [] : lodgeAnchors.map(([x, y]): [number, number] => [x, y + TAILOR_BESIDE_LODGE]);
  for (const [x, y] of tailorAnchors) {
    for (let ty = y; ty <= y + 1; ty++) map.trees.fill(0, ty * size + x, ty * size + x + 2);
  }
  const farmAnchors = FARM_GRID === 0 ? [] : cellCenters(size, FARM_GRID).map(([x, y]): [number, number] => [x, y + Math.floor(size / FARM_GRID / 4)]);
  for (const [x, y] of farmAnchors) {
    for (let ty = y; ty <= y + 1; ty++) map.trees.fill(0, ty * size + x, ty * size + x + 2);
    const { x0, y0, x1, y1 } = fieldOf(x, y);
    for (let ty = y0; ty <= y1; ty++) {
      map.trees.fill(0, ty * size + x0, ty * size + x1 + 1);
      for (let tile = ty * size + x0; tile <= ty * size + x1; tile++) if (map.kinds[tile] === TileKind.Forest) map.kinds[tile] = TileKind.Grass;
    }
  }
  if (PALISADE_RING > 0) {
    const cx = camp % size;
    const cy = Math.floor(camp / size);
    const r = PALISADE_RING;
    map.trees.fill(0, (cy - r) * size + cx - r, (cy - r) * size + cx + r + 1);
    map.trees.fill(0, (cy + r) * size + cx - r, (cy + r) * size + cx + r + 1);
    for (let y = cy - r; y <= cy + r; y++) map.trees[y * size + cx - r] = map.trees[y * size + cx + r] = 0;
  }
  const sim = createSim(map, population);
  const sites = centers.filter(([x, y]) => applyCommand(sim, { kind: 'place', building: Building.House, x, y })!.ok).length;
  const huts = anchors.filter(([x, y]) => applyCommand(sim, { kind: 'place', building: Building.Hut, x, y })!.ok).length;
  const barns = barnCenters.filter(([x, y]) => applyCommand(sim, { kind: 'place', building: Building.Barn, x, y })!.ok).length;
  const lodges = lodgeAnchors.filter(([x, y]) => applyCommand(sim, { kind: 'place', building: Building.Lodge, x, y })!.ok).length;
  const woodsheds = shedAnchors.filter(([x, y]) => applyCommand(sim, { kind: 'place', building: Building.Woodshed, x, y })!.ok).length;
  const tailors = tailorAnchors.filter(([x, y]) => applyCommand(sim, { kind: 'place', building: Building.Tailor, x, y })!.ok).length;
  const placedFarms = farmAnchors.filter(([x, y]) => applyCommand(sim, { kind: 'place', building: Building.Farm, x, y })!.ok);
  let fieldTiles = 0;
  for (const [x, y] of placedFarms) {
    const outcome = applyCommand(sim, { kind: 'markArea', order: 'field', area: fieldOf(x, y) })!;
    if (outcome.ok) fieldTiles += outcome.tiles;
  }
  let spearmakers = 0;
  for (let ring = SPEARMAKER_FROM; spearmakers < SPEARMAKERS && ring <= BARE_REACH; ring++) {
    for (let dy = -ring; dy <= ring && spearmakers < SPEARMAKERS; dy++) {
      for (let dx = -ring; dx <= ring && spearmakers < SPEARMAKERS; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        if (applyCommand(sim, { kind: 'place', building: Building.Spearmaker, x: (camp % size) + dx, y: Math.floor(camp / size) + dy })!.ok) spearmakers++;
      }
    }
  }
  let segments = 0;
  let gaps = 0;
  if (PALISADE_RING > 0) {
    const cx = camp % size;
    const cy = Math.floor(camp / size);
    const r = PALISADE_RING;
    const sides = [
      [cx - r, cy - r, cx + r, cy - r],
      [cx + r, cy - r + 1, cx + r, cy + r],
      [cx + r - 1, cy + r, cx - r, cy + r],
    ] as const;
    const lines: (readonly [number, number, number, number])[] = [...sides];
    for (let y = cy + r - 1; y >= cy - r + 1; y -= WEST_GAP_EVERY) lines.push([cx - r, y, cx - r, Math.max(y - WEST_GAP_EVERY + 2, cy - r + 1)]);
    for (const [x0, y0, x1, y1] of lines) {
      const outcome = applyCommand(sim, { kind: 'palisade', x0, y0, x1, y1 })!;
      const tiles = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) + 1;
      const placed = outcome.ok ? outcome.tiles : 0;
      segments += placed;
      gaps += tiles - placed;
    }
  }
  applyCommand(sim, { kind: 'markArea', order: 'stockpile', area: { x0: 0, y0: 0, x1: size - 1, y1: size - 1 } });
  return { sim, sites, huts, barns, lodges, woodsheds, tailors, farms: placedFarms.length, fieldTiles, spearmakers, segments, gaps };
}

/** The straight-line length of each trip from a unit to where it goes, for the tasks of a kind taken in the measured ticks. */
interface Trips {
  count: number;
  length: number;
}

const READING_CALLS = 1000;

/** What one read of the readiness reading costs, as a frame takes it, or null while it reads nothing. */
function readingCost(sim: Sim): { median: number; max: number; of: Readiness } | null {
  const of = readinessOf(sim);
  if (!of) return null;
  const times = new Float64Array(READING_CALLS);
  for (let call = 0; call < READING_CALLS; call++) {
    const start = performance.now();
    readinessOf(sim);
    times[call] = (performance.now() - start) * 1000;
  }
  times.sort();
  return { median: quantile(times, 0.5), max: times[READING_CALLS - 1]!, of };
}

/** The segments of the ring standing after the last tick, the measured ticks in which one was finished and the largest of them, and the tick of the removal. */
interface SegmentTimes {
  standing: number;
  /** The warm-up ticks in which a segment was finished, and the largest of them, each timed alone. */
  readonly warmup: { readonly count: number; readonly worst: number };
  finishes: number;
  worstFinish: number;
  removal: { tick: number; ms: number } | null;
}

/** The tile of a site's anchor. */
function siteTile(sim: Sim, slot: number): number {
  return sim.orders.sites.y[slot]! * sim.orders.size + sim.orders.sites.x[slot]!;
}

/** Makes a gate, as the player does from its panel, of the finished segment nearest the middle of the ring's north, east and south sides, and returns their slots in that order, -1 for a side with none. */
function makeGates(sim: Sim, size: number): number[] {
  const { sites } = sim.orders;
  const cx = sim.orders.camp % size;
  const cy = Math.floor(sim.orders.camp / size);
  const r = PALISADE_RING;
  const middles = [
    [cx, cy - r],
    [cx + r, cy],
    [cx, cy + r],
  ] as const;
  const gates: number[] = [];
  for (const [mx, my] of middles) {
    let best = -1;
    for (let slot = 0; slot < sites.used; slot++) {
      if (sites.kind[slot] !== Building.Palisade || sites.state[slot] !== SiteState.Built) continue;
      const onSide = my === cy ? sites.x[slot] === mx : sites.y[slot] === my;
      if (!onSide) continue;
      const far = Math.abs(sites.x[slot]! - mx) + Math.abs(sites.y[slot]! - my);
      if (best < 0 || far < Math.abs(sites.x[best]! - mx) + Math.abs(sites.y[best]! - my)) best = slot;
    }
    if (best >= 0) applyCommand(sim, { kind: 'setSwitch', slot: best, switch: SiteSwitch.Gate, on: true });
    gates.push(best);
  }
  return gates;
}

/**
 * The tile of every third finished segment of the ring that is no gate, in ring order: from its north-west corner east
 * along the north side, down the east, west along the south and up the west, as `setUp` lays it.
 */
function sectionTiles(sim: Sim, size: number): number[] {
  if (PALISADE_RING === 0) return [];
  const { orders } = sim;
  const cx = orders.camp % size;
  const cy = Math.floor(orders.camp / size);
  const r = PALISADE_RING;
  const ring: number[] = [];
  for (let x = cx - r; x <= cx + r; x++) ring.push((cy - r) * size + x);
  for (let y = cy - r + 1; y <= cy + r; y++) ring.push(y * size + cx + r);
  for (let x = cx + r - 1; x >= cx - r; x--) ring.push((cy + r) * size + x);
  for (let y = cy + r - 1; y > cy - r; y--) ring.push(y * size + cx - r);
  const finished = ring.filter((tile) => {
    const slot = orders.siteOf[tile]!;
    return slot >= 0 && orders.sites.kind[slot] === Building.Palisade && orders.sites.state[slot] === SiteState.Built && !switchedOn(orders, slot, SiteSwitch.Gate);
  });
  return finished.filter((_, index) => index % 3 === 0);
}

/** The posts of the squads at the bell: how many formed, how many were posted of each kind, how many men got a tile, and what the posts' calls took. */
interface SquadPosts {
  formed: number;
  readonly posted: Record<PostKind, number>;
  tiles: number;
  ms: number;
}

/** Posts the levy's squads, as `NIGHT_SQUADS` says, at the tiles of `gates` and then of `sections`, and counts the posts into `posts`. */
function postSquads(sim: Sim, size: number, gates: readonly number[], sections: readonly number[], posts: SquadPosts): void {
  const { squads } = sim;
  const rows: number[] = [];
  for (let row = 0; row < MAX_SQUADS; row++) if (squads.kind[row] === SquadKind.Levy) rows.push(row);
  rows.sort((a, b) => squads.number[a]! - squads.number[b]!);
  posts.formed = rows.length;
  const tiles = [...gates.filter((slot) => slot >= 0).map((slot) => siteTile(sim, slot)), ...sections];
  const start = performance.now();
  for (let index = 0; index < rows.length && index < tiles.length; index++) {
    const outcome = applyCommand(sim, { kind: 'postSquad', squad: rows[index]!, x: tiles[index]! % size, y: Math.floor(tiles[index]! / size) });
    if (outcome?.order !== 'post') continue;
    posts.posted[outcome.post]++;
    posts.tiles += outcome.tiles;
  }
  posts.ms = performance.now() - start;
}

/** The lowest slot of a finished palisade segment, or -1. */
function firstSegment(sim: Sim): number {
  const { sites } = sim.orders;
  for (let slot = 0; slot < sites.used; slot++) if (sites.kind[slot] === Building.Palisade && sites.state[slot] === SiteState.Built) return slot;
  return -1;
}

/** What the bench's palisade ring holds, what of it the settlers built, the largest ticks at a segment's finish and at a removal, and the site slots left. */
function palisadeLine(sim: Sim, segments: number, gaps: number, builtBefore: number, times: SegmentTimes): string {
  const used = Array.from(sim.orders.sites.state).filter((state) => state !== SiteState.Free).length;
  const removal = times.removal ? `the removal of one at measured tick ${REMOVE_SEGMENT_AT}, with its step, ${times.removal.ms.toFixed(3)} ms` : 'no finished segment to remove';
  return (
    `  palisade segments: ${segments} placed in a square ring ${PALISADE_RING} tiles from the camp, with ${gaps} of its tiles left as gaps, ` +
    `${builtBefore} built in the warm-up ticks, in ${times.warmup.count} of them, the largest ${times.warmup.count === 0 ? 'none' : `${times.warmup.worst.toFixed(3)} ms`}, ` +
    `${times.finishes} in the measured ticks, the largest tick at a finish ${times.finishes === 0 ? 'none' : `${times.worstFinish.toFixed(3)} ms`}; ` +
    `${removal}; ${times.standing} standing at the end; site slots in use at the end ${used} of ${MAX_SITES}, ${MAX_SITES - used} left`
  );
}

function measure(size: number, run: string): boolean {
  const winter = run === 'winter';
  const harvest = run === 'harvest';
  const population = winter ? { ...LATER_YEARS, campFood: WINTER.campFood } : harvest ? { ...LATER_YEARS, campFood: HARVEST.campFood } : LATER_YEARS;
  const setupStart = performance.now();
  const { sim, sites, huts, barns, lodges, woodsheds, tailors, farms, fieldTiles, spearmakers, segments, gaps } = setUp(size, population);
  for (let id = BENCHMARK_POPULATION.villagers; id < sim.villagers.count; id++) die(sim, id, Cause.OldAge);
  const setupMs = performance.now() - setupStart;

  const warmup = winter ? WINTER.warmupTicks : harvest ? HARVEST.warmupTicks : WARMUP_TICKS;
  const warmupFinishes = { count: 0, worst: 0 };
  for (let tick = 0; tick < warmup; tick++) {
    const builtBefore = sim.tally.built;
    const standing = built(sim, Building.Palisade);
    const start = performance.now();
    step(sim);
    const ms = performance.now() - start;
    if (sim.tally.built > builtBefore && built(sim, Building.Palisade) > standing) {
      warmupFinishes.count++;
      warmupFinishes.worst = Math.max(warmupFinishes.worst, ms);
    }
  }
  const monsterDraws = sum(sim.monsters.draws);
  const spentBefore = spentRock(sim.map);
  const tallyBefore = { ...sim.tally };
  const childrenBefore = countChildren(sim);
  const singleBefore = countSingle(sim);
  const housesBefore = built(sim, Building.House);
  const hutsBefore = built(sim, Building.Hut);
  const barnsBefore = built(sim, Building.Barn);
  const lodgesBefore = built(sim, Building.Lodge);
  const shedsBefore = built(sim, Building.Woodshed);
  const woodcuttersBefore = holding(sim, Job.Woodcutter);
  const stoppedFull = new Uint8Array(MAX_SITES);
  const stoppedForLogs = new Uint8Array(MAX_SITES);
  const stoppedForSites = new Uint8Array(MAX_SITES);
  const stoppedNotStocked = new Uint8Array(MAX_SITES);
  const tailorHutsBefore = built(sim, Building.Tailor);
  const tailorsBefore = holding(sim, Job.Tailor);
  const farmsBefore = built(sim, Building.Farm);
  const farmersBefore = holding(sim, Job.Farmer);
  const sownBefore = sim.tally.sown;
  const cutBefore = sim.tally.cut;
  const clothingBefore = tailorClothing(sim);
  const clothedBefore = clothed(sim);
  const spearHutsBefore = built(sim, Building.Spearmaker);
  const segmentsBefore = built(sim, Building.Palisade);
  const segmentTimes: SegmentTimes = { standing: segmentsBefore, warmup: warmupFinishes, finishes: 0, worstFinish: 0, removal: null };
  const spearmakersBefore = holding(sim, Job.Spearmaker);
  const spearsBefore = spearsHeld(sim);
  const spearFull = new Uint8Array(MAX_SITES);
  const spearForLogs = new Uint8Array(MAX_SITES);
  const spearForSites = new Uint8Array(MAX_SITES);
  const spearNotStocked = new Uint8Array(MAX_SITES);
  const tailorFull = new Uint8Array(MAX_SITES);
  const tailorForHides = new Uint8Array(MAX_SITES);
  const tailorNotStocked = new Uint8Array(MAX_SITES);
  const foragersBefore = holding(sim, Job.Forager);
  const huntersBefore = holding(sim, Job.Hunter);
  const deerBefore = sim.animals.living[AnimalKind.Deer]!;
  const samples = new Float64Array(MEASURED_TICKS);
  const { task, taskTile, destination } = sim.villagers;
  const rows = sim.villagers.count;
  const heldTask = new Uint8Array(VILLAGER_ROWS);
  const lastTask = task.slice();
  const { state, workplace, x: villagerX, y: villagerY } = sim.villagers;
  const lastWorkplace = workplace.slice();
  const lastState = state.slice();
  const campX = (sim.flow.goal % size) + 0.5;
  const campY = Math.floor(sim.flow.goal / size) + 0.5;
  const deaths = { away: 0, atStore: 0, starvedAway: 0, starvedHome: 0, frozeAway: 0, frozeHome: 0, oldAge: 0, foragers: 0, hunters: 0, farthest: 0 };
  const livingBefore = sim.living;
  let mostLiving = sim.living;
  const lastMissed = sim.villagers.missedMeals.slice();
  const birthsByDawn: number[] = [];
  const ripenedByDawn: number[] = [];
  const pairedByDawn: number[] = [];
  const startedByDawn: number[] = [];
  let mealsByDay = 0;
  const dawnMeals = { walks: 0, length: 0, byDawn: [] as number[] };
  const toStockpile: Trips = { count: 0, length: 0 };
  const toSite: Trips = { count: 0, length: 0 };
  let dayVillagerTicks = 0;
  let dayTaskTicks = 0;
  let workerTicks = 0;
  let workerTaskTicks = 0;
  const dayKindTicks = new Float64Array(TASK_KINDS.length + 1);
  let fewestOpen = Infinity;
  const fewestRoom = new Float64Array(GOOD_NAMES.length).fill(Infinity);

  // JavaScriptCore reports its heap size only at a collection, so this sees what the ticks keep, not short-lived garbage.
  atCamp(sim);
  const midnights = new Int32Array(Math.ceil(MEASURED_TICKS / TICKS_PER_DAY) + 1);
  const insideAtMidnight = new Int32Array(midnights.length);
  let nights = 0;
  const turns = { dusk: new Float64Array(MEASURED_TICKS / TURN_TICKS), dawn: new Float64Array(MEASURED_TICKS / TURN_TICKS) };
  const turnCount = { dusk: 0, dawn: 0 };
  let turn: 'dusk' | 'dawn' | undefined;
  let turnLeft = 0;
  const frost = { at: -1, ms: 0, dusk: -1 };
  const reading = readingCost(sim);
  const heapBefore = fullGC();
  for (let tick = 0; tick < MEASURED_TICKS; tick++) {
    if (isDawn(sim.tick) || (isNight(sim.tick) && !isNight(sim.tick - 1))) {
      turn = isDawn(sim.tick) ? 'dawn' : 'dusk';
      turnCount[turn]++;
      turnLeft = TURN_TICKS;
    }
    const dawnTick = isDawn(sim.tick);
    const byDay = !isNight(sim.tick) && !dawnTick;
    const born = sim.tally.births;
    const paired = sim.tally.paired;
    const started = sim.tally.startedWork;
    const ripened = sim.tally.ripened;
    const frosts = sim.tick === sim.fields.frostAt;
    const builtBefore = sim.tally.built;
    const removed = tick === REMOVE_SEGMENT_AT ? firstSegment(sim) : -1;
    const start = performance.now();
    if (removed >= 0) applyCommand(sim, { kind: 'removeSegment', slot: removed });
    step(sim);
    samples[tick] = performance.now() - start;
    if (removed >= 0) segmentTimes.removal = { tick: sim.tick - 1, ms: samples[tick]! };
    if (sim.tally.built > builtBefore && built(sim, Building.Palisade) > segmentTimes.standing) {
      segmentTimes.finishes++;
      segmentTimes.worstFinish = Math.max(segmentTimes.worstFinish, samples[tick]!);
    }
    segmentTimes.standing = built(sim, Building.Palisade);
    if (frosts) {
      frost.at = sim.tick - 1;
      frost.ms = samples[tick]!;
      frost.dusk = turnCount.dusk - 1;
    }
    if (dawnTick) birthsByDawn.push(sim.tally.births - born);
    if (dawnTick) pairedByDawn.push(sim.tally.paired - paired);
    if (dawnTick) startedByDawn.push(sim.tally.startedWork - started);
    if (dawnTick) ripenedByDawn.push(sim.tally.ripened - ripened);
    for (let id = 0; id < sim.villagers.count; id++) {
      if (state[id] === VillagerState.Dead && lastState[id] !== VillagerState.Dead) {
        const cause = sim.villagers.cause[id];
        if (cause === Cause.OldAge) deaths.oldAge++;
        else {
          if (dawnTick) deaths.away++;
          else deaths.atStore++;
          if (cause === Cause.Cold) deaths[dawnTick ? 'frozeAway' : 'frozeHome']++;
          else deaths[dawnTick ? 'starvedAway' : 'starvedHome']++;
        }
        const job = lastWorkplace[id]! < 0 ? Job.None : BUILDINGS[sim.orders.sites.kind[lastWorkplace[id]!] as Building].job;
        if (job === Job.Forager) deaths.foragers++;
        if (job === Job.Hunter) deaths.hunters++;
        deaths.farthest = Math.max(deaths.farthest, Math.hypot(villagerX[id]! - campX, villagerY[id]! - campY));
      }
      if (byDay && lastMissed[id]! > 0 && sim.villagers.missedMeals[id] === 0 && state[id] !== VillagerState.Dead) mealsByDay++;
      lastMissed[id] = sim.villagers.missedMeals[id]!;
      lastState[id] = state[id]!;
      lastWorkplace[id] = workplace[id]!;
    }
    mostLiving = Math.max(mostLiving, sim.living);
    if (turn && turnLeft-- > 0) turns[turn][turnCount[turn] - 1] = Math.max(turns[turn][turnCount[turn] - 1]!, samples[tick]!);
    for (let slot = 0; slot < sim.orders.sites.used; slot++) {
      if (sim.orders.sites.state[slot] !== SiteState.Built) continue;
      const stopped = sim.workshops.stopped[slot];
      if (sim.orders.sites.kind[slot] === Building.Woodshed) {
        if (stopped === Stop.Full) stoppedFull[slot] = 1;
        else if (stopped === Stop.NoInput) stoppedForLogs[slot] = 1;
        else if (stopped === Stop.ForSites) stoppedForSites[slot] = 1;
        else if (stopped === Stop.NotStocked) stoppedNotStocked[slot] = 1;
      } else if (sim.orders.sites.kind[slot] === Building.Spearmaker) {
        if (stopped === Stop.Full) spearFull[slot] = 1;
        else if (stopped === Stop.NoInput) spearForLogs[slot] = 1;
        else if (stopped === Stop.ForSites) spearForSites[slot] = 1;
        else if (stopped === Stop.NotStocked) spearNotStocked[slot] = 1;
      } else if (sim.orders.sites.kind[slot] === Building.Tailor) {
        if (stopped === Stop.Full) tailorFull[slot] = 1;
        else if (stopped === Stop.NoInput) tailorForHides[slot] = 1;
        else if (stopped === Stop.NotStocked) tailorNotStocked[slot] = 1;
      }
    }
    if (tickOfDay(sim.tick) === 0) {
      insideAtMidnight[nights] = inside(sim);
      midnights[nights++] = atCamp(sim);
    }
    const day = !isNight(sim.tick - 1);
    for (let id = 0; id < sim.villagers.count; id++) {
      const taken = task[id] !== lastTask[id] && taskTile[id]! >= 0;
      if (taken && task[id] === EAT && turn === 'dawn' && turnLeft >= 0) {
        dawnMeals.walks++;
        dawnMeals.byDawn[turnCount.dawn - 1] = (dawnMeals.byDawn[turnCount.dawn - 1] ?? 0) + 1;
        dawnMeals.length += Math.hypot(villagerX[id]! - ((taskTile[id]! % size) + 0.5), villagerY[id]! - (Math.floor(taskTile[id]! / size) + 0.5));
      }
      const trip = !taken ? undefined : task[id] === SUPPLY ? toSite : task[id] === CARRY ? toStockpile : undefined;
      if (trip) {
        trip.count++;
        trip.length += Math.hypot((taskTile[id]! % size) - (destination[id]! % size), Math.floor(taskTile[id]! / size) - Math.floor(destination[id]! / size));
      }
      lastTask[id] = task[id]!;
      const worker = day && state[id] !== VillagerState.Dead && ageAt(sim.villagers, id, sim.tick) >= WORK_AGE;
      if (worker) workerTicks++;
      if (task[id] === NO_TASK) continue;
      heldTask[id] = 1;
      if (worker) workerTaskTicks++;
      if (day) dayTaskTicks++;
      if (day) dayKindTicks[task[id]!]++;
    }
    if (!day) continue;
    dayVillagerTicks += rows - DEAD_ROWS;
    fewestOpen = Math.min(fewestOpen, sim.gathering.count);
    for (let good = 0; good < GOOD_NAMES.length; good++) fewestRoom[good] = Math.min(fewestRoom[good]!, sim.goods.room[good]!.count);
  }
  const heapGrowth = fullGC() - heapBefore;
  const work = Object.fromEntries(TALLIED.map((name) => [name, sim.tally[name] - tallyBefore[name]])) as Record<(typeof TALLIED)[number], number>;
  const fed = Object.fromEntries(FED.map((name) => [name, sim.tally[name] - tallyBefore[name]])) as Record<(typeof FED)[number], number>;
  const warmed = Object.fromEntries(WARMED.map((name) => [name, sim.tally[name] - tallyBefore[name]])) as Record<(typeof WARMED)[number], number>;
  const hunt = Object.fromEntries(HUNTED.map((name) => [name, sim.tally[name] - tallyBefore[name]])) as Record<(typeof HUNTED)[number], number>;
  const count = (flags: Uint8Array) => flags.reduce((total, flag) => total + flag, 0);
  const allWork = TALLIED.every((name) => work[name] > 0);
  const villagers = rows - DEAD_ROWS;
  const percent = (part: number, whole: number) => `${((part / whole) * 100).toFixed(1)}%`;

  samples.sort();
  const median = quantile(samples, 0.5);
  const p99 = quantile(samples, 0.99);
  const busy = workerTaskTicks / workerTicks;
  const workHeld = busy >= LEAST_BUSY && fewestOpen > 0 && fewestRoom.every((room) => room > 0);
  const livingLimit = population.mostLiving!;
  const cut = sim.tally.cut - cutBefore;
  const pass = p99 < LIMIT_MS && mostLiving <= livingLimit && (winter || (harvest ? cut > 0 && frost.at >= 0 : workHeld && allWork));
  const goalX = (sim.flow.goal % size) + 0.5 - size / 2;
  const goalY = Math.floor(sim.flow.goal / size) + 0.5 - size / 2;
  const ms = (value: number) => `${value.toFixed(3)} ms`;

  const runName = winter
    ? `winter run: ${warmup} warm-up ticks to the first midnight of winter and food for the year at the camp`
    : harvest
      ? `harvest run: ${warmup} warm-up ticks to the midnight that opens day 7 and food for the year at the camp`
      : 'spring run';
  console.log(`\nmap ${size}x${size}, ${runName}`);
  console.log(`  measured from ${seasonAt(warmup)} day ${Math.floor((warmup + (OPENING_MINUTE * TICKS_PER_DAY) / MINUTES_PER_DAY) / TICKS_PER_DAY) + 1}`);
  console.log(`  median ${ms(median)}, p99 ${ms(p99)}, max ${ms(samples[samples.length - 1]!)}`);
  for (const name of ['dusk', 'dawn'] as const) {
    const largest = Array.from(turns[name].subarray(0, turnCount[name]), ms).join(', ');
    console.log(`  largest tick in the ${TURN_TICKS} ticks from each ${winter && name === 'dusk' ? 'winter dusk' : name}: ${largest || 'no ' + name + ' in the measured ticks'}`);
  }
  if (reading) {
    console.log(
      `  the readiness reading, read once a published frame and never in a tick, at the first midnight of winter: median ${reading.median.toFixed(1)} µs, max ${reading.max.toFixed(1)} µs over ${READING_CALLS} reads; ` +
        `${reading.of.settlers} settlers, ${reading.of.houses} houses, ${reading.of.cold} cold tonight`,
    );
  }
  console.log(`  heap growth across the measured ticks, after a full collection at each end: ${heapGrowth} bytes`);
  console.log(`  p99 against the ${LIMIT_MS} ms limit: ${p99 < LIMIT_MS ? 'PASS' : 'FAIL'}, ${((p99 / BUDGET_AT_8X_MS) * 100).toFixed(1)}% of the ${BUDGET_AT_8X_MS} ms tick at 8x`);
  console.log(
    `  work in the measured ticks: ${work.felled} trees felled, ${work.quarried} stone quarried, ${spentRock(sim.map) - spentBefore} rock tiles spent, ` +
      `${work.stocked} units carried onto stockpile tiles, ${work.delivered} units delivered to sites, ` +
      `${built(sim, Building.House) - housesBefore} houses, ${built(sim, Building.Hut) - hutsBefore} huts, ${built(sim, Building.Barn) - barnsBefore} barns, and ${built(sim, Building.Lodge) - lodgesBefore} lodges built, ${work.foraged} units of food foraged, ` +
      `${sum(sim.monsters.draws) - monsterDraws} monster arrivals at the goal`,
  );
  console.log(
    `  every kind of work done in the measured ticks: ${allWork ? 'PASS' : 'FAIL'}, needs trees felled, stone quarried, units stocked, units delivered, buildings built, and food foraged`,
  );
  console.log(
    `  food in the measured ticks: ${fed.meals} meals eaten, ${fed.missed} meals missed, ${fed.carriedHome} units carried home, ` +
      `${fed.fromGround} carried from the ground into a store, ${fed.toCamp} carried from a barn to the camp, ` +
      `${fed.died} villagers died; at the end ${hungry(sim)} living villagers hungry, ` +
      `${sim.stores.held[Good.Food - 1]![CAMP_STORE]} food left at the camp of ${population.campFood} at the start, ${barnFood(sim)} in the barns`,
  );
  console.log(
    `  meals eaten by day after a missed meal, outside dusk and dawn: ${mealsByDay}; walks to eat taken in the 10 ticks from each dawn: ${dawnMeals.walks} (${Array.from({ length: turnCount.dawn }, (_, i) => dawnMeals.byDawn[i] ?? 0).join(', ')}), ` +
      `a straight line of ${(dawnMeals.length / Math.max(dawnMeals.walks, 1)).toFixed(1)} tiles on average to the store`,
  );
  console.log(
    `  deaths in the measured ticks: ${deaths.oldAge} of old age at a dawn; of hunger and cold ${deaths.away} at a dawn, away from home, and ${deaths.atStore} at a dusk, as they came home; ` +
      `starved ${deaths.starvedAway} at a dawn and ${deaths.starvedHome} at a dusk, froze ${deaths.frozeAway} at a dawn and ${deaths.frozeHome} at a dusk; ` +
      `${deaths.foragers} of them foragers and ${deaths.hunters} hunters; the farthest ${deaths.farthest.toFixed(0)} tiles from the camp center`,
  );
  const tableBytes = Object.values(sim.villagers).reduce((bytes, column) => bytes + (ArrayBuffer.isView(column) ? column.byteLength : 0), 0);
  console.log(
    `  the living: ${livingBefore} at the start of the measured ticks, at most ${mostLiving}, and ${sim.living} at the end, against the limit of ${livingLimit.toLocaleString('en-US')}: ${mostLiving <= livingLimit ? 'PASS' : 'FAIL'}; ` +
      `${sim.villagers.count} of the table's ${sim.villagers.x.length} rows in use, ${DEAD_ROWS} of them dead before the first tick; the villagers table takes ${(tableBytes / 2 ** 20).toFixed(2)} MiB`,
  );
  console.log(
    `  warmth in the measured ticks: ${warmed.coldNights} cold nights, ${warmed.froze} froze and ${warmed.starved} starved, ${warmed.fires} fires lit burning ${warmed.burnt} firewood, ` +
      `${warmed.firewoodHome} firewood carried home and ${warmed.firewoodToCamp} to the camp; at the end ${firewoodIn(sim, StoreKind.Home)} firewood in homes, ` +
      `${sim.stores.held[Good.Firewood - 1]![CAMP_STORE]} at the camp, ${firewoodIn(sim, StoreKind.Workshop)} in the woodsheds`,
  );
  console.log(
    `  house sites: ${sites} placed on a grid of ${SITE_GRID} by ${SITE_GRID}, ${housesBefore} built in the warm-up ticks, ` +
      `${built(sim, Building.House) - housesBefore} in the measured ticks, ${sites - built(sim, Building.House)} unfinished at the end`,
  );
  const places = BUILDINGS[Building.Hut].places;
  console.log(
    `  hut sites: ${huts} placed on a grid of ${HUT_GRID} by ${HUT_GRID}, ${hutsBefore} built in the warm-up ticks, ` +
      `${built(sim, Building.Hut) - hutsBefore} in the measured ticks, ${huts - built(sim, Building.Hut)} unfinished at the end`,
  );
  console.log(
    `  barn sites: ${barns} placed on a grid of ${BARN_GRID} by ${BARN_GRID}, ${barnsBefore} built in the warm-up ticks, ` +
      `${built(sim, Building.Barn) - barnsBefore} in the measured ticks, ${barns - built(sim, Building.Barn)} unfinished at the end`,
  );
  console.log(
    `  forage in the measured ticks: ${work.foraged} units picked and ${sim.tally.foragedIn - tallyBefore.foragedIn} put into a store by the foragers, ` +
      `${foragersBefore} at the start and ${holding(sim, Job.Forager)} in the ${built(sim, Building.Hut) * places} places of the finished huts at the end`,
  );
  console.log(
    `  lodge sites: ${lodges} placed on a grid of ${LODGE_GRID} by ${LODGE_GRID}, ${lodgesBefore} built in the warm-up ticks, ` +
      `${built(sim, Building.Lodge) - lodgesBefore} in the measured ticks, ${lodges - built(sim, Building.Lodge)} unfinished at the end; ` +
      `hunters ${huntersBefore} at the start and ${holding(sim, Job.Hunter)} in the ${built(sim, Building.Lodge) * BUILDINGS[Building.Lodge].places} places of the finished lodges at the end`,
  );
  console.log(
    `  hunting in the measured ticks: deer ${deerBefore} at the start and ${sim.animals.living[AnimalKind.Deer]} at the end, ` +
      `${hunt.shots} shots and ${hunt.kills} kills, ${hunt.hunted} units of food the kills left, ${hunt.huntedIn} carried into a store by hunters, ` +
      `${hunt.fromGround} by settlers without a job from the ground, ${hunt.spoiled} units spoiled on the ground at a dawn`,
  );
  console.log(
    `  woodshed sites: ${woodsheds} placed on a grid of ${WOODSHED_GRID} by ${WOODSHED_GRID}, ${shedsBefore} built in the warm-up ticks, ` +
      `${built(sim, Building.Woodshed) - shedsBefore} in the measured ticks, ${woodsheds - built(sim, Building.Woodshed)} unfinished at the end; ` +
      `woodcutters ${woodcuttersBefore} at the start and ${holding(sim, Job.Woodcutter)} in the ${built(sim, Building.Woodshed) * BUILDINGS[Building.Woodshed].places} places of the finished woodsheds at the end`,
  );
  const dressed = sim.tally.dressed - tallyBefore.dressed;
  const pieces = tailorClothing(sim) + dressed - clothingBefore;
  const spears = spearsHeld(sim) - spearsBefore;
  console.log(
    `  firewood in the measured ticks: ${sim.tally.batches - tallyBefore.batches - pieces - spears} logs split, ${sim.tally.made - tallyBefore.made - pieces - spears} firewood made, ` +
      `${firewoodIn(sim, StoreKind.Workshop)} in the woodsheds at the end; woodsheds that stopped at some measured tick: ${count(stoppedFull)} full, ` +
      `${count(stoppedForLogs)} with no log in reach, ${count(stoppedForSites)} leaving the logs to the building sites, ${count(stoppedNotStocked)} with logs off every stockpile`,
  );
  console.log(
    `  tailor's hut sites: ${tailors} placed ${TAILOR_BESIDE_LODGE} tiles south of each lodge, ${tailorHutsBefore} built in the warm-up ticks, ` +
      `${built(sim, Building.Tailor) - tailorHutsBefore} in the measured ticks, ${tailors - built(sim, Building.Tailor)} unfinished at the end; ` +
      `tailors ${tailorsBefore} at the start and ${holding(sim, Job.Tailor)} in the ${built(sim, Building.Tailor) * BUILDINGS[Building.Tailor].places} places of the finished tailor's huts at the end`,
  );
  console.log(
    `  clothing in the measured ticks: ${hunt.hides} hides left by kills, ${stockedHides(sim)} hides on stockpile tiles at the end, ${pieces} pieces made, ` +
      `${dressed} put on, ${tailorClothing(sim)} in the tailor's huts at the end; tailor's huts that stopped at some measured tick: ${count(tailorFull)} full, ${count(tailorForHides)} with no hide in reach, ${count(tailorNotStocked)} with hides off every stockpile; ` +
      `villagers that wear clothing ${clothedBefore} at the start and ${clothed(sim)} living at the end, ${tallyBefore.dressed} pieces put on in the warm-up ticks`,
  );
  console.log(
    `  spearmaker's hut sites: ${spearmakers} placed by the camp, ${spearHutsBefore} built in the warm-up ticks, ` +
      `${built(sim, Building.Spearmaker) - spearHutsBefore} in the measured ticks, ${spearmakers - built(sim, Building.Spearmaker)} unfinished at the end; ` +
      `spearmakers ${spearmakersBefore} at the start and ${holding(sim, Job.Spearmaker)} at the end; spears in the measured ticks: ${spears} made, ${spearsHeld(sim)} in the huts at the end, ${spearsBefore} made in the warm-up ticks; ` +
      `huts that stopped at some measured tick: ${count(spearFull)} full, ${count(spearForLogs)} with no log in reach, ${count(spearForSites)} leaving the logs to the building sites, ${count(spearNotStocked)} with logs off every stockpile`,
  );
  console.log(palisadeLine(sim, segments, gaps, segmentsBefore, segmentTimes));
  console.log(
    `  farm sites: ${farms} placed a quarter of a cell south of each barn, ${farmsBefore} built in the warm-up ticks, ` +
      `${built(sim, Building.Farm) - farmsBefore} in the measured ticks, ${farms - built(sim, Building.Farm)} unfinished at the end; ` +
      `farmers ${farmersBefore} at the start and ${holding(sim, Job.Farmer)} in the ${built(sim, Building.Farm) * BUILDINGS[Building.Farm].places} places of the finished farms at the end`,
  );
  const ripeningDawns = ripenedByDawn.flatMap((tiles, dawn) => (tiles > 0 ? [`${tiles} tiles, largest tick ${ms(turns.dawn[dawn]!)}`] : []));
  console.log(
    `  fields in the measured ticks: ${sim.tally.sown - sownBefore} field tiles sown of the ${fieldTiles} marked, ${sownBefore} sown in the warm-up ticks; ` +
      `${sim.tally.ripened - tallyBefore.ripened} ripened, ${cut} cut, ${cutBefore} cut in the warm-up ticks, ${sim.tally.lost - tallyBefore.lost} lost to the frost; ` +
      `${sim.tally.reaped - tallyBefore.reaped} units of food cut, ${sim.tally.reapedIn - tallyBefore.reapedIn} carried into a store by farmers and ${sim.tally.fromFields - tallyBefore.fromFields} by settlers without a job, ` +
      `${sim.tally.spoiledOnFields - tallyBefore.spoiledOnFields} spoiled on the fields at a dawn`,
  );
  console.log(`  dawns of the measured ticks at which tiles ripened: ${ripeningDawns.join('; ') || 'none'}${harvest ? `; a tile cut in the measured ticks: ${cut > 0 ? 'PASS' : 'FAIL'}` : ''}`);
  console.log(
    `  the frost in the measured ticks: ${
      frost.at < 0
        ? 'none'
        : `at the dusk of day ${Math.floor((frost.at + (OPENING_MINUTE * TICKS_PER_DAY) / MINUTES_PER_DAY) / TICKS_PER_DAY) + 1}, tick ${frost.at}, ` +
          `its own tick ${ms(frost.ms)}, largest tick in the ${TURN_TICKS} ticks from its dusk ${ms(turns.dusk[frost.dusk]!)}`
    }${harvest ? `; a frost in the measured ticks: ${frost.at >= 0 ? 'PASS' : 'FAIL'}` : ''}`,
  );
  const mean = ({ count, length }: Trips) => (count === 0 ? 'none' : `${(length / count).toFixed(1)} tiles over ${count} trips`);
  console.log(
    `  straight line from a unit to where it goes, for tasks taken in the measured ticks: to a stockpile ${mean(toStockpile)}, ` +
      `to a site ${mean(toSite)}`,
  );
  const held = heldTask.reduce((count, value) => count + value, 0);
  console.log(
    `  villagers that held a task in the measured ticks: ${held} of ${villagers} (${percent(held, villagers)}); ` +
      `daytime villager-ticks spent holding a task: ${percent(dayTaskTicks, dayVillagerTicks)} ` +
      `(${KINDS.map(([name, kind]) => `${name} ${percent(dayKindTicks[kind]!, dayVillagerTicks)}`).join(', ')})`,
  );
  console.log(
    `  gathering tasks open at the end: ${sim.gathering.count}, fewest open by day: ${fewestOpen}, set aside as out of reach: ${sim.gathering.setAsideCount}`,
  );
  console.log(
    `  stockpile tiles with room at the end: ${GOOD_NAMES.map((name, good) => `${name} ${sim.goods.room[good]!.count}`).join(', ')}; ` +
      `fewest by day: ${GOOD_NAMES.map((name, good) => `${name} ${fewestRoom[good]}`).join(', ')}; ` +
      `carrying tiles set aside as out of reach: ${sim.goods.setAsideCount}`,
  );
  console.log(
    `  work held through the measured ticks: ${workHeld ? 'PASS' : 'FAIL'}, needs ${percent(LEAST_BUSY, 1)} of the daytime ticks of the living villagers of ${WORK_AGE} or older on a task, ` +
      `and a gathering task open and stockpile room for each good at every daytime tick; ` +
      `the share is ${percent(workerTaskTicks, workerTicks)}, and ${percent(dayTaskTicks, dayVillagerTicks)} by the count before 5.2, which takes every row in use at the start, the dead and children too`,
  );
  console.log(
    `  births in the measured ticks: ${sim.tally.births - tallyBefore.births}, at each measured dawn ${birthsByDawn.join(', ') || 'none'}; ` +
      `children living at the start ${childrenBefore} and at the end ${countChildren(sim)}`,
  );
  console.log(
    `  households formed in the measured ticks: ${sim.tally.paired - tallyBefore.paired}, at each measured dawn ${pairedByDawn.join(', ') || 'none'}; ` +
      `single settlers living at the start ${singleBefore} and at the end ${countSingle(sim)}; ` +
      `settlers whose partner had died who paired again in the measured ticks: ${sim.tally.widowedPaired - tallyBefore.widowedPaired}`,
  );
  console.log(`  children who started to work in the measured ticks: ${sim.tally.startedWork - tallyBefore.startedWork}, at each measured dawn ${startedByDawn.join(', ') || 'none'}`);
  console.log(`  villagers on their spot at the camp at each measured midnight: ${midnights.subarray(0, nights).join(', ')} of ${villagers}`);
  console.log(
    `  villagers inside their house at each measured midnight: ${insideAtMidnight.subarray(0, nights).join(', ')}; ` +
      `households with a home at the end: ${sim.households.home.reduce((count, home) => count + (home === NO_HOME ? 0 : 1), 0)} of ${sim.households.count}`,
  );
  console.log(
    `  units off land at the end: ${offLand(sim.map, sim.villagers.x, sim.villagers.y, rows) + offLand(sim.map, sim.monsters.x, sim.monsters.y)}; ` +
      `camp ${Math.hypot(goalX, goalY).toFixed(1)} tiles from the center; setup ${ms(setupMs)}`,
  );
  return pass;
}

const [cpu] = cpus();
console.log('survive-n-conquest simulation benchmark');
console.log(
  `machine: ${cpu?.model ?? 'unknown cpu'}, ${cpus().length} cores, ${(totalmem() / 2 ** 30).toFixed(0)} GB, ` +
    `${platform()} ${arch()}, bun ${Bun.version}, load average ${loadavg().map((load) => load.toFixed(2)).join(' ')}`,
);
console.log(
  `load: ${BENCHMARK_POPULATION.villagers} villagers in couples of every age from ${AGES.youngest} to ${AGES.oldest}, with their children and a single grown child at home in the households whose woman is ${GROWN_CHILD.fromAge} to ${GROWN_CHILD.toAge}, one in ${NEAR_END.every} of those of ${NEAR_END.fromAge} or older ${NEAR_END.springYears} year from its span and another ${NEAR_END.winterYears}, ` +
    `${DEAD_ROWS ? `${DEAD_ROWS} dead rows after them, ` : ''}and ${BENCHMARK_POPULATION.monsters} monsters on seed ${SEED} with a tree on every forest tile and on grass beyond ${BARE_REACH} tiles of the camp, ` +
    `but none on a lattice every ${STOCKPILE_SPACING} tiles, every tree and rock tile marked, up to ${SITE_GRID * SITE_GRID} house sites, ${HUT_GRID * HUT_GRID} hut sites, ${BARN_GRID * BARN_GRID} barn sites, ${LODGE_GRID * LODGE_GRID} lodge sites, ${WOODSHED_GRID * WOODSHED_GRID} woodshed sites, ${TAILOR_GRID * TAILOR_GRID} tailor's hut sites, and ${FARM_GRID * FARM_GRID} farm sites with a field of ${FIELD.width} by ${FIELD.depth} tiles each, stockpile on every other open tile, ` +
    `${WARMUP_TICKS} warm-up ticks in the spring run and ${WINTER.warmupTicks} in the winter run, then ${MEASURED_TICKS} measured ticks`,
);
const count = (flags: Uint8Array) => flags.reduce((sum, flag) => sum + flag, 0);
const clock = (tick: number) => {
  const { day, minuteOfDay } = dateAt(tick);
  return `day ${day} ${String(Math.floor(minuteOfDay / 60)).padStart(2, '0')}:${String(minuteOfDay % 60).padStart(2, '0')}`;
};

/**
 * The night run: the tick time from the dusk the shamblers come out at to `NIGHT.afterDawn` ticks after the dawn they
 * turn back at, the largest tick at each, at the worst tick of the fighting, while segments break, and at a segment's fall, and what the shamblers did.
 */
function measureNight(): boolean {
  const { size } = NIGHT;
  const population: Population = { ...LATER_YEARS, monsters: 0, campFood: WINTER.campFood, strayNight: { day: NIGHT.day, strays: NIGHT.strays } };
  const setupStart = performance.now();
  const { sim, segments, gaps } = setUp(size, population);
  for (let id = BENCHMARK_POPULATION.villagers; id < sim.villagers.count; id++) die(sim, id, Cause.OldAge);
  const setupMs = performance.now() - setupStart;
  let gates: number[] = [];
  for (let tick = 0; tick < NIGHT_WARMUP; tick++) {
    if (NIGHT_GATES && tick === NIGHT_WARMUP - NIGHT_GATES.beforeDusk) gates = makeGates(sim, size);
    step(sim);
  }
  if (!isNight(sim.tick) || isNight(sim.tick - 1)) throw new Error(`the night run's warm-up ends at tick ${sim.tick}, not at a dusk`);
  const shutGate = gates[1] ?? -1;
  const gateTimes = { made: gates.filter((slot) => slot >= 0).length, close: { call: NaN, tick: -1, ms: NaN }, open: { call: NaN, ms: NaN }, closedAt: { tick: -1, ms: NaN } };
  const segmentsAtDusk = built(sim, Building.Palisade);
  const clearTiles = strayTiles(sim, true);
  const ringTiles = strayTiles(sim, false);
  const living = sim.living;
  const dusk = sim.tick;
  const measured = 2 * dawnTick('Winter') + NIGHT.afterDawn;
  const samples = new Float64Array(measured);
  const { monsters } = sim;
  let dawn = -1;
  let walkingAtDawn = 0;
  let besideCampAtDawn = 0;
  let fellAt = -1;
  let mostLiving = 0;
  const { villagers, tally } = sim;
  const attacked = new Uint8Array(VILLAGER_ROWS);
  const wounded = new Uint8Array(VILLAGER_ROWS);
  const killedBefore = tally.killed;
  const shamblersKilledBefore = tally.shamblersKilled;
  let worstTick = -1;
  let worstMs = 0;
  let worstShamblerBlows = 0;
  let worstFists = 0;
  let worstDeaths = 0;
  let worstShamblersKilled = 0;
  let worstFighting = 0;
  let bell = -1;
  let bellCallMs = 0;
  const squadPosts: SquadPosts = { formed: 0, posted: { [PostKind.None]: 0, [PostKind.Gate]: 0, [PostKind.Gap]: 0, [PostKind.Section]: 0, [PostKind.Ground]: 0 }, tiles: 0, ms: 0 };
  const levyAt = { bell: { men: 0, armed: 0 }, dawn: { men: 0, armed: 0 } };
  const broke = new Uint8Array(MAX_MONSTERS);
  const breaking = { ticks: 0, worst: 0 };
  const falls = { ticks: 0, worst: 0, first: -1 };
  const fallenBefore = tally.segmentsFallen;
  const hutSpears = spearsHeld(sim);
  const heapBefore = fullGC();
  for (let tick = 0; tick < measured; tick++) {
    const ringing = bell < 0 && monsters.alarmAt >= 0;
    const switching = shutGate >= 0 && (tick === NIGHT_GATES!.close || tick === NIGHT_GATES!.open);
    const sections = ringing && NIGHT_SQUADS ? sectionTiles(sim, size) : [];
    const callStart = performance.now();
    if (switching) applyCommand(sim, { kind: 'setSwitch', slot: shutGate, switch: SiteSwitch.Closed, on: tick === NIGHT_GATES!.close });
    const switchMs = performance.now() - callStart;
    const gateKind = shutGate >= 0 ? sim.map.kinds[siteTile(sim, shutGate)] : -1;
    if (ringing) {
      applyCommand(sim, { kind: 'ringBell' });
      if (NIGHT_SQUADS) postSquads(sim, size, gates, sections, squadPosts);
      bell = sim.tick;
      bellCallMs = performance.now() - callStart;
      levyAt.bell = { men: sim.levy.men, armed: sim.levy.armed };
    }
    if (isDawn(sim.tick)) {
      dawn = sim.tick;
      levyAt.dawn = { men: sim.levy.men, armed: sim.levy.armed };
      for (let row = 0; row < monsters.used; row++) {
        if (monsters.state[row] !== MonsterState.Walking && monsters.state[row] !== MonsterState.Attacking) continue;
        walkingAtDawn++;
        const tile = Math.floor(monsters.y[row]!) * size + Math.floor(monsters.x[row]!);
        if (sim.flow.next[tile] === sim.flow.goal) besideCampAtDawn++;
      }
    }
    const killed = tally.killed;
    const shamblersKilled = tally.shamblersKilled;
    const fallen = tally.segmentsFallen;
    const start = performance.now();
    step(sim);
    samples[tick] = performance.now() - (ringing || switching ? callStart : start);
    const ran = sim.tick - 1;
    if (switching) gateTimes[tick === NIGHT_GATES!.close ? 'close' : 'open'] = { call: switchMs, tick: ran, ms: samples[tick]! };
    if (gateKind === TileKind.Gate && sim.map.kinds[siteTile(sim, shutGate)] === TileKind.Built) gateTimes.closedAt = { tick: ran, ms: samples[tick]! };
    let living = 0;
    let shamblerBlows = 0;
    let anyBreaking = false;
    for (let row = 0; row < monsters.used; row++) {
      if (monsters.state[row] !== MonsterState.Gone) living++;
      if (monsters.state[row] === MonsterState.Breaking) {
        anyBreaking = true;
        broke[row] = 1;
      }
      const target = monsters.target[row]!;
      if (target < 0) continue;
      attacked[target] = 1;
      if (monsters.blowAt[row] !== ran) continue;
      wounded[target] = 1;
      shamblerBlows++;
    }
    let fists = 0;
    let fighting = 0;
    for (let id = 0; id < villagers.count; id++) {
      if (villagers.blowAt[id] === ran) fists++;
      if (villagers.state[id] === VillagerState.Fighting) fighting++;
    }
    if (shamblerBlows + fists > 0 && samples[tick]! > worstMs) {
      worstTick = ran;
      worstMs = samples[tick]!;
      worstShamblerBlows = shamblerBlows;
      worstFists = fists;
      worstDeaths = tally.killed - killed;
      worstShamblersKilled = tally.shamblersKilled - shamblersKilled;
      worstFighting = fighting;
    }
    if (anyBreaking) {
      breaking.ticks++;
      breaking.worst = Math.max(breaking.worst, samples[tick]!);
    }
    if (tally.segmentsFallen > fallen) {
      falls.ticks++;
      falls.worst = Math.max(falls.worst, samples[tick]!);
      if (falls.first < 0) falls.first = ran;
    }
    mostLiving = Math.max(mostLiving, living);
    if (dawn >= 0 && fellAt < 0 && living === 0) fellAt = sim.tick - 1;
  }
  const heapGrowth = fullGC() - heapBefore;
  const largest = (from: number) => Math.max(...samples.subarray(from, from + TURN_TICKS));
  const at = (tick: number) => samples[tick - dusk]!;
  const fallTick = fellAt >= 0 ? at(fellAt) : NaN;
  const sorted = Float64Array.from(samples).sort();
  const p99 = quantile(sorted, 0.99);
  const ms = (value: number) => `${value.toFixed(3)} ms`;
  console.log(`\nmap ${size}x${size}, night run: ${NIGHT_WARMUP} warm-up ticks to the dusk of day ${NIGHT.day + 1}, the first winter day, then ${measured} measured ticks to ${NIGHT.afterDawn} after the dawn`);
  console.log(`  median ${ms(quantile(sorted, 0.5))}, p99 ${ms(p99)}, max ${ms(sorted[sorted.length - 1]!)}`);
  console.log(
    `  palisade segments: ${segments} placed in a square ring ${PALISADE_RING} tiles from the camp, with ${gaps} of its tiles left as gaps, ${segmentsAtDusk} standing at the dusk and ${built(sim, Building.Palisade)} at the end`,
  );
  const fellCount = tally.segmentsFallen - fallenBefore;
  console.log(
    `  segments broken: ${count(broke)} shamblers broke a segment at some tick, in ${breaking.ticks} ticks with a shambler breaking, the largest of them ${breaking.ticks === 0 ? 'none' : ms(breaking.worst)}; ` +
      (fellCount === 0
        ? 'no segment fell'
        : `${fellCount} segments fell, in ${falls.ticks} ticks, the first at tick ${falls.first}, ${falls.first - dusk} ticks after the dusk, the largest tick at a fall ${ms(falls.worst)}`),
  );
  console.log(
    gateTimes.made === 0
      ? '  gates: none made'
      : `  gates: ${gateTimes.made} made ${NIGHT_GATES!.beforeDusk} ticks before the dusk, in the warm-up, of the segments nearest the middle of the north, east and south sides; ` +
          `the east gate closed by the player before the step of tick ${gateTimes.close.tick}, the call ${ms(gateTimes.close.call)}, with its step ${ms(gateTimes.close.ms)}; ` +
          `its tile closed in tick ${gateTimes.closedAt.tick}, ${ms(gateTimes.closedAt.ms)}; opened again before the step of tick ${gateTimes.open.tick}, the call ${ms(gateTimes.open.call)}, with its step ${ms(gateTimes.open.ms)}`,
  );
  console.log(`  the dusk the shamblers come out at, tick ${dusk}: its own tick ${ms(at(dusk))}, largest tick in the ${TURN_TICKS} ticks from it ${ms(largest(0))}`);
  console.log(
    `  the bell at the alarm, before the step of tick ${bell}: the call ${ms(bellCallMs)}, with its step ${ms(at(bell))}, largest tick in the ${TURN_TICKS} ticks from it ${ms(largest(bell - dusk))}; ` +
      `the levy: ${levyAt.bell.men} men called, ${levyAt.bell.armed} of them holding a spear then, ${levyAt.dawn.men} at the dawn with ${levyAt.dawn.armed} spears, ${sim.levy.men} at the end with ${sim.levy.armed}; the huts held ${hutSpears} spears at the dusk and ${spearsHeld(sim)} at the end, and ${spearsOnGround(sim)} lie on the ground; ` +
      (NIGHT_SQUADS
        ? `the squads: ${squadPosts.formed} formed, ${squadPosts.posted[PostKind.Gate]} posted at gates, ${squadPosts.posted[PostKind.Section]} at sections, ${squadPosts.posted[PostKind.Gap]} at gaps, ${squadPosts.posted[PostKind.Ground]} on open ground, ` +
          `${squadPosts.formed - squadPosts.posted[PostKind.Gate] - squadPosts.posted[PostKind.Section] - squadPosts.posted[PostKind.Gap] - squadPosts.posted[PostKind.Ground]} left at the camp, ${squadPosts.tiles} men got a tile; the posts' calls ${ms(squadPosts.ms)}, within the bell's call`
        : 'the squads: none posted'),
  );
  console.log(`  the dawn they turn back at, tick ${dawn}: its own tick ${ms(at(dawn))}, largest tick in the ${TURN_TICKS} ticks from it ${ms(largest(dawn - dusk))}`);
  console.log(`  the tick the last of them fell, ${fellAt}, ${fellAt - dawn} ticks after the dawn: ${ms(fallTick)}`);
  console.log(
    `  shamblers: ${mostLiving} out at once of the ${NIGHT.strays} the night sets, among ${living} living settlers, on the ${clearTiles} tiles of the ring that the rule keeping ${CLEAR_OF} tiles clear of every settler and building leaves of its ${ringTiles} with a walk to the camp; ` +
      `the alarm at tick ${monsters.alarmAt}, ${monsters.alarmAt - dusk} ticks after the dusk; at the dawn ${walkingAtDawn} turned back, walking or attacking, ${besideCampAtDawn} of them standing beside the camp`,
  );
  console.log(
    `  the fighting: ${count(attacked)} settlers attacked (held as a target at least once), ${count(wounded)} wounded (took a blow), ${tally.killed - killedBefore} killed by shamblers; ` +
      `${tally.shamblersKilled - shamblersKilledBefore} shamblers killed by settlers`,
  );
  console.log(
    worstTick < 0
      ? '  the worst fighting tick: no blow landed'
      : `  the worst fighting tick, the largest of those with a blow, tick ${worstTick} at ${clock(worstTick)}, ${worstTick - dusk} ticks after the dusk: ${ms(worstMs)}; ` +
          `in it ${worstShamblerBlows} shambler blows and ${worstFists} blows of settlers, ${worstDeaths} settlers killed, ${worstShamblersKilled} shamblers killed, ${worstFighting} settlers fighting`,
  );
  console.log(`  heap growth across the measured ticks, after a full collection at each end: ${heapGrowth} bytes`);
  console.log(`  p99 against the ${LIMIT_MS} ms limit: ${p99 < LIMIT_MS ? 'PASS' : 'FAIL'}, ${((p99 / BUDGET_AT_8X_MS) * 100).toFixed(1)}% of the ${BUDGET_AT_8X_MS} ms tick at 8x; setup ${ms(setupMs)}`);
  return p99 < LIMIT_MS && mostLiving === NIGHT.strays && fellAt === dawn + 450;
}

const results = RUNS.flatMap((run) => SIZES.map((size) => measure(size, run)));
if (!process.argv.includes('--no-night')) results.push(measureNight());
if (!results.every(Boolean)) process.exitCode = 1;
