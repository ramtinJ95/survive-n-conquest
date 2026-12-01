// A spearmaker's hut in the first year on seed 7, played in `src/sim` with the first-year orders of stage 6 and the farm
// rule of #67, as `scripts/strays-year.ts` plays them: `bun scripts/spears-year.ts`. It plays the year three ways: as
// ordered, with a spearmaker's hut ordered at 08:00 on the first day of autumn on the anchor the rules accept nearest the
// camp's stockpile, and with that hut and, at the same minute, the trees nearest the camp center felled for the hut's 6
// logs and its 12 spears. For each dusk from that morning it prints the spears in the hut, the firewood in the stores and
// the houses standing in each way, then what the hut took and what that cost the firewood and the houses.
import { BUILDINGS, Building } from '../src/sim/buildings';
import { DAYS_PER_SEASON, TICKS_PER_DAY, TICKS_PER_SECOND, dayIndexAt } from '../src/sim/calendar';
import { isNight } from '../src/sim/daylight';
import { WOOD_LAYOUT } from '../src/sim/firstYear';
import { LOGS_PER_TREE } from '../src/sim/gathering';
import { Good } from '../src/sim/goods';
import { Claim } from '../src/sim/claims';
import { SiteState } from '../src/sim/orders';
import type { Command, Sim } from '../src/sim/sim';
import { SPEARMAKER_SPEAR_LIMIT, StoreKind, storeKind } from '../src/sim/stores';
import { Cause, VillagerState } from '../src/sim/villagerState';
import { chopNearest, nearestAnchor } from './firewood-years';
import { play, table, when, yearsEnd } from './settlement-years';

/** 08:00 on day 7, the first day of autumn: the game starts at 08:00 on day 1. */
export const AUTUMN_MORNING = 2 * DAYS_PER_SEASON * TICKS_PER_DAY;
const { x0, y0, x1, y1 } = WOOD_LAYOUT.stockpile;
const STOCKPILE_MIDDLE = [(x0 + x1 + 1) / 2, (y0 + y1 + 1) / 2] as const;
const HUT = BUILDINGS[Building.Spearmaker];
const HUT_LOGS = HUT.needs[Good.Log]!;
/** The trees whose logs build the hut and fill it with spears. */
export const HUT_TREES = Math.ceil((HUT_LOGS + SPEARMAKER_SPEAR_LIMIT / HUT.recipe!.outputs) / LOGS_PER_TREE);
/** Ticks a second at 8×. */
const AT_8X = 8 * TICKS_PER_SECOND;

/** The spearmaker's hut on the anchor the rules accept nearest the camp's stockpile. */
export const placeHut = (sim: Sim): Command[] => {
  const [x, y] = nearestAnchor(sim, Building.Spearmaker, STOCKPILE_MIDDLE);
  return [{ kind: 'place', building: Building.Spearmaker, x, y }];
};

const WAYS = {
  none: { title: 'as ordered, no hut', extra: [] },
  hut: { title: "a spearmaker's hut by the camp's stockpile", extra: [{ at: AUTUMN_MORNING, label: "spearmaker's hut", give: placeHut }] },
  trees: {
    title: `that hut and the ${HUT_TREES} trees nearest the camp felled for its ${HUT_LOGS} logs and ${SPEARMAKER_SPEAR_LIMIT} spears`,
    extra: [{ at: AUTUMN_MORNING, label: "spearmaker's hut and its trees", give: (sim: Sim) => [...placeHut(sim), ...chopNearest(HUT_TREES)(sim)] }],
  },
} as const;
type Way = keyof typeof WAYS;

interface Dusk {
  readonly day: number;
  readonly spears: number;
  readonly firewood: number;
  readonly houses: number;
  readonly living: number;
}

interface Year {
  readonly dusks: Dusk[];
  readonly hut: { readonly at: string; readonly slot: number; readonly built: string | null; readonly firstSpear: number; readonly full: string | null } | null;
  readonly spears: number;
  readonly firewoodMade: number;
  readonly houses: readonly string[];
  readonly coldNights: number;
  readonly logs: { readonly stocked: number; readonly loose: number };
  readonly treesStanding: number;
  readonly deaths: Readonly<Record<string, number>>;
  readonly living: number;
}

const held = (sim: Sim, good: Good, slot: number) => sim.stores.held[good - 1]![slot]!;
const spearsIn = (sim: Sim) => sim.stores.held[Good.Spear - 1]!.reduce((total, units) => total + units, 0);

/** The firewood in the woodsheds, at the camp, and in the homes, as the Stockpiles panel's two firewood rows count it. */
function firewoodKept(sim: Sim): number {
  let units = 0;
  for (let store = 0; store < sim.stores.held[0]!.length; store++) if (storeKind(sim.orders, store) !== StoreKind.None) units += held(sim, Good.Firewood, store);
  return units;
}

/** The logs on stockpile tiles and the logs on every other tile. */
function logsLying(sim: Sim): { readonly stocked: number; readonly loose: number } {
  let stocked = 0;
  let loose = 0;
  for (let tile = 0; tile < sim.map.stackGood.length; tile++) {
    if (sim.map.stackGood[tile] !== Good.Log) continue;
    if (sim.orders.claims[tile] === Claim.Stockpile) stocked += sim.map.stackSize[tile]!;
    else if (sim.orders.claims[tile] !== Claim.Site) loose += sim.map.stackSize[tile]!;
  }
  return { stocked, loose };
}

function housesStanding(sim: Sim): number {
  let count = 0;
  for (let slot = 0; slot < sim.orders.sites.used; slot++) if (sim.orders.sites.kind[slot] === Building.House && sim.orders.sites.state[slot] === SiteState.Built) count++;
  return count;
}

/** The trees still marked for felling. */
function markedTrees(sim: Sim): number {
  let count = 0;
  for (let tile = 0; tile < sim.orders.claims.length; tile++) if (sim.orders.claims[tile] === Claim.Chop && sim.map.trees[tile] === 1) count++;
  return count;
}

function clothingMade(sim: Sim): number {
  return sim.tally.dressed + sim.stores.held[Good.Clothing - 1]!.reduce((total, units) => total + units, 0);
}

function playWay(way: Way): Year {
  const dusks: Dusk[] = [];
  const houseStood = new Map<number, number>();
  let hutSlot = -1;
  let hutBuilt = -1;
  let firstSpear = -1;
  let full = -1;
  let wasNight = false;
  const watch = (sim: Sim) => {
    const { sites } = sim.orders;
    for (let slot = 0; slot < sites.used; slot++) {
      if (sites.kind[slot] === Building.House && sites.state[slot] === SiteState.Built && !houseStood.has(slot)) houseStood.set(slot, sim.tick - 1);
      if (hutSlot < 0 && sites.kind[slot] === Building.Spearmaker && sites.state[slot] !== SiteState.Free) hutSlot = slot;
    }
    if (hutSlot >= 0) {
      if (hutBuilt < 0 && sites.state[hutSlot] === SiteState.Built) hutBuilt = sim.tick - 1;
      if (firstSpear < 0 && held(sim, Good.Spear, hutSlot) > 0) firstSpear = sim.tick - 1;
      if (full < 0 && held(sim, Good.Spear, hutSlot) >= SPEARMAKER_SPEAR_LIMIT) full = sim.tick - 1;
    }
    const night = isNight(sim.tick);
    if (night && !wasNight && sim.tick >= AUTUMN_MORNING) {
      dusks.push({ day: dayIndexAt(sim.tick) + 1, spears: spearsIn(sim), firewood: firewoodKept(sim), houses: housesStanding(sim), living: sim.living });
    }
    wasNight = night;
  };
  const run = play({ hour: 8, ticks: yearsEnd(1), farmsFrom: 2, watch, extra: WAYS[way].extra });
  const { sim } = run;
  const spears = spearsIn(sim);
  const deaths: Record<string, number> = { starved: 0, froze: 0, 'killed by a shambler': 0, 'died of old age': 0 };
  const CAUSES: Record<number, string> = { [Cause.Hunger]: 'starved', [Cause.Cold]: 'froze', [Cause.Shambler]: 'killed by a shambler', [Cause.OldAge]: 'died of old age' };
  for (let id = 0; id < sim.villagers.count; id++) if (sim.villagers.state[id] === VillagerState.Dead) deaths[CAUSES[sim.villagers.cause[id]!]!]! += 1;
  return {
    dusks,
    hut:
      hutSlot < 0
        ? null
        : { at: when(AUTUMN_MORNING), slot: hutSlot, built: hutBuilt < 0 ? null : when(hutBuilt), firstSpear, full: full < 0 ? null : when(full) },
    spears,
    firewoodMade: sim.tally.made - spears - clothingMade(sim),
    houses: [...houseStood.values()].sort((a, b) => a - b).map(when),
    coldNights: sim.tally.coldNights,
    logs: logsLying(sim),
    treesStanding: markedTrees(sim),
    deaths,
    living: sim.living,
  };
}

if (import.meta.main) {
  const years = Object.fromEntries((Object.keys(WAYS) as Way[]).map((way) => [way, playWay(way)])) as Record<Way, Year>;
  const none = years.none;

  console.log(`A spearmaker's hut in the first year on seed 7, ordered at ${when(AUTUMN_MORNING)}, the first morning of autumn`);
  for (const way of Object.keys(WAYS) as Way[]) {
    const { hut } = years[way];
    if (!hut) continue;
    const firstAt8x = hut.firstSpear < 0 ? 'never' : `${when(hut.firstSpear)}, ${Math.floor(hut.firstSpear / AT_8X / 60)} min ${Math.floor((hut.firstSpear / AT_8X) % 60)} s into the game at 8×`;
    console.log(`- ${WAYS[way].title}: placed at slot ${hut.slot}, finished ${hut.built ?? 'never'}, first spear ${firstAt8x}, full ${hut.full ?? 'never'}`);
  }
  console.log('\nAt each dusk from the first morning of autumn');
  console.log(
    table(
      ['Dusk of day', 'Spears, hut', 'Spears, hut and trees', 'Firewood kept, no hut', 'hut', 'hut and trees', 'Houses, no hut', 'hut', 'hut and trees', 'Living, no hut', 'hut', 'hut and trees'],
      none.dusks.map((dusk, index) => {
        const { hut, trees } = years;
        const at = (year: Year) => year.dusks[index]!;
        return [dusk.day, at(hut).spears, at(trees).spears, dusk.firewood, at(hut).firewood, at(trees).firewood, dusk.houses, at(hut).houses, at(trees).houses, dusk.living, at(hut).living, at(trees).living];
      }),
    ).join('\n'),
  );
  console.log('\nThe year');
  console.log(
    table(
      ['Way', 'Logs the hut took', 'Spears at the end', 'Firewood made', 'Logs on stockpiles at the end', 'off them', 'Trees marked, standing', 'Houses finished', 'Cold nights', 'Starved', 'Froze', 'Killed by a shambler', 'Living at the end'],
      (Object.keys(WAYS) as Way[]).map((way) => {
        const year = years[way];
        const logs = year.hut?.built ? HUT_LOGS + year.spears / HUT.recipe!.outputs : 0;
        return [WAYS[way].title, logs, year.spears, year.firewoodMade, year.logs.stocked, year.logs.loose, year.treesStanding, `${year.houses.length}: ${year.houses.join(', ') || 'none'}`, year.coldNights, year.deaths.starved!, year.deaths.froze!, year.deaths['killed by a shambler']!, year.living];
      }),
    ).join('\n'),
  );
  for (const way of ['hut', 'trees'] as const) {
    const year = years[way];
    console.log(
      `${WAYS[way].title}, against no hut: firewood made ${year.firewoodMade - none.firewoodMade >= 0 ? '+' : ''}${year.firewoodMade - none.firewoodMade}, houses finished ${year.houses.length - none.houses.length >= 0 ? '+' : ''}${year.houses.length - none.houses.length}, ` +
        `cold nights ${year.coldNights - none.coldNights >= 0 ? '+' : ''}${year.coldNights - none.coldNights}, living at the end ${year.living - none.living >= 0 ? '+' : ''}${year.living - none.living}`,
    );
  }
}
