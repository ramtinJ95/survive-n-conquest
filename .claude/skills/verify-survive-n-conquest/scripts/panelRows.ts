// Every kind of selection panel, from the game's own `PANELS`, so a check can fill a copy of each with its longest readings.
// Run from the checkout root: bun .claude/skills/verify-survive-n-conquest/scripts/panelRows.ts
// It prints each kind's title when it is fixed, its note, its rows with their buttons, and, for a site, what it needs of
// each good. It also prints the names a woman and a man can have, the most settlers a game holds, the swarm's, and the
// most builders a site takes. `words` holds every reading of a row that the game builds from its word tables, with each
// part a word can name filled from the table of that part. `born` holds the words of a child's title. A button whose
// face follows its building's switches, as the levy's exemption does, lists in `faces` and `names` what it shows with
// each set of switches. `squadTitles` holds the name of every squad the levy can form, and `squadMen` the most men a
// squad holds.
import { GROWN_AGE } from '../../../../src/sim/aging';
import { MAX_BUILDERS } from '../../../../src/sim/building';
import { VILLAGER_HEALTH } from '../../../../src/sim/combat';
import { BUILDINGS, Building, SEGMENT_HEALTH } from '../../../../src/sim/buildings';
import { DAYS_PER_SEASON, SEASONS, TICKS_PER_DAY } from '../../../../src/sim/calendar';
import { dawnTick } from '../../../../src/sim/daylight';
import { CUT_WORK_TICKS, FOOD_PER_TILE, FieldState, SOW_WORK_TICKS } from '../../../../src/sim/fields';
import { SHAMBLER_HEALTH } from '../../../../src/sim/monsters';
import { NAMES, Sex } from '../../../../src/sim/names';
import { SiteSwitch } from '../../../../src/sim/orders';
import { BENCHMARK_POPULATION } from '../../../../src/sim/sim';
import { MAX_SQUADS, SQUAD_MEN, SquadKind } from '../../../../src/sim/squads';
import { BUILDING_WORDS, JOB_WORDS, capital, neededGoods } from '../../../../src/ui/buildings';
import {
  ANY_SITE,
  BORN_WORDS,
  CARRIED_WORDS,
  DOING_WORDS,
  FARM_WORDS,
  type DoingParts,
  type DoingWords,
  type Facts,
  GOOD_NAMES,
  LEVY_WORDS,
  PANELS,
  ROW_WORDS,
  SEX_WORDS,
  SHAMBLER_WORDS,
  SQUAD_WORDS,
  STATE_WORDS,
  STORE_WORDS,
  WORKSHOP_WORDS,
  YOUNG_SEX_WORDS,
} from '../../../../src/ui/selection';
import { Good } from '../../../../src/sim/goods';

const needs = (kind: string) => {
  const building = Object.values(BUILDINGS).find(({ name }) => `${name}Site` === kind);
  return building ? Object.fromEntries(neededGoods(building).map(({ label, needs }) => [label, needs])) : null;
};

type Word = string | ((facts: Facts, selection: { slot: number }) => string);
const SWITCHES = Object.values(SiteSwitch);
/** Facts that hold only a building's switches in slot 0, each set of them, which is all that a switch's button reads. */
const switchSets = Array.from({ length: 2 ** SWITCHES.length }, (_, set) => {
  const bits = SWITCHES.reduce<number>((on, which, index) => ((set >> index) & 1 ? on | which : on), 0);
  return { orders: { sites: { switches: Uint8Array.of(bits) } } } as unknown as Facts;
});
const spell = (word: Word) => (typeof word === 'string' ? [word] : [...new Set(switchSets.map((facts) => word(facts, { slot: 0 })))]);
const button = ({ text, name }: { text: Word; name: Word }) => {
  const faces = spell(text);
  const names = spell(name);
  return { text: faces[0]!, name: names[0]!, faces, names };
};

const kinds = Object.entries(PANELS).map(([kind, panel]) => ({
  kind,
  title: typeof panel.title === 'string' ? panel.title : null,
  note: panel.note ?? null,
  rows: panel.rows.map(({ label, buttons = [] }) => ({ label, buttons: (buttons as readonly { text: Word; name: Word }[]).map(button) })),
  needs: needs(kind),
}));

/** The oldest ages a panel shows, which the game counts at run time: a settler dies of old age by 80. */
const OLDEST = ['79', '80'];

const PARTS: { readonly [K in keyof DoingParts]: readonly string[] } = {
  good: Object.entries(GOOD_NAMES).filter(([good]) => Number(good) !== Good.None).map(([, word]) => word),
  store: Object.values(STORE_WORDS),
  site: [...Object.values(BUILDING_WORDS).map(({ noun }) => noun), ANY_SITE],
  age: OLDEST,
};

/** Every combination of the parts, so that each word built from parts reads with every part its table holds. */
const combinations = (Object.keys(PARTS) as (keyof DoingParts)[]).reduce<DoingParts[]>(
  (all, part) => all.flatMap((parts) => PARTS[part].map((word) => ({ ...parts, [part]: word }))),
  [{} as DoingParts],
);

const unique = (words: readonly string[]) => [...new Set(words)];
const spelled = (table: DoingWords) => unique(Object.values(table).flatMap((word) => (typeof word === 'string' ? [word] : combinations.map(word))));
const values = (table: object) => Object.values(table).filter((word): word is string => typeof word === 'string');
const workshopWords = (building: Building) => {
  const { stops, ...doing } = WORKSHOP_WORDS[building]!;
  return [...values(doing), ...values(stops)];
};

/**
 * The tiles whose centers lie within a farm's reach, less the farm's own: the most field tiles its panel counts. A farm's
 * side is even, so its middle lies on a tile corner.
 */
const FARM = BUILDINGS[Building.Farm];
let tilesInReach = -FARM.side * FARM.side;
for (let dy = -FARM.reach; dy < FARM.reach; dy++) for (let dx = -FARM.reach; dx < FARM.reach; dx++) if ((dx + 0.5) ** 2 + (dy + 0.5) ** 2 <= FARM.reach ** 2) tilesInReach++;
const STATES = Object.values(FieldState);
/** A killed tile never stands beside a sown or a ripe one: the frost kills every crop that stands, and nothing is sown until the killed tiles are bare. */
const together = (set: number) => !(set & (1 << FieldState.Killed)) || !(set & ((1 << FieldState.Sown) | (1 << FieldState.Ripe)));
/** Every set of states the farm's `Fields` row can name together, each with every tile in reach, and none. */
const fieldReadings = unique(
  Array.from({ length: 2 ** STATES.length }, (_, set) => set)
    .filter(together)
    .map((set) => FARM_WORDS.fields(STATES.map((_, state) => ((set >> state) & 1 ? tilesInReach : 0)))),
);
/**
 * The most a farm's year can count: its farmers, at most its places at a time, at work through every tick of a year's
 * daylight, cutting a tile in `CUT_WORK_TICKS` for its food, or sowing a tile in `SOW_WORK_TICKS` that the frost kills.
 */
const DAYLIGHT_PER_YEAR = SEASONS.reduce((ticks, season) => ticks + DAYS_PER_SEASON * (TICKS_PER_DAY - 2 * dawnTick(season)), 0);
const mostCut = Math.floor((FARM.places * DAYLIGHT_PER_YEAR) / CUT_WORK_TICKS) * FOOD_PER_TILE;
const mostLost = Math.floor((FARM.places * DAYLIGHT_PER_YEAR) / SOW_WORK_TICKS);
/** The year's most food and most tiles lost, and its loss of 1 tile in the singular. */
const yearReadings = [FARM_WORDS.year(mostCut, mostLost), FARM_WORDS.year(mostCut, 1)];

const night = values(STATE_WORDS);
const anyone = [...spelled(DOING_WORDS.anyone), ...night];
const workshops = Object.keys(WORKSHOP_WORDS).map(Number) as Building[];
const words: Record<string, Record<string, string[]>> = {
  villager: {
    Doing: unique([...Object.values(DOING_WORDS).flatMap(spelled), ...night, ...workshops.flatMap(workshopWords), ...values(LEVY_WORDS)]),
    Carries: [
      ...values(CARRIED_WORDS),
      ROW_WORDS.carries.spear,
      ...Object.entries(CARRIED_WORDS)
        .filter(([good]) => Number(good) !== Good.None)
        .map(([, word]) => ROW_WORDS.carries.withSpear(word)),
    ],
    Job: [ROW_WORDS.job.child, ...Object.values(JOB_WORDS).map(({ title }) => title)],
    'Sex and age': [...values(SEX_WORDS).flatMap((sex) => OLDEST.map((age) => `${sex}, ${age}`)), ...values(YOUNG_SEX_WORDS).map((sex) => `${sex}, ${GROWN_AGE - 1}`)],
    Home: values(ROW_WORDS.home),
    'Missed meals': values(ROW_WORDS.count),
    'Cold nights': values(ROW_WORDS.count),
    Health: [ROW_WORDS.health(VILLAGER_HEALTH - 1)],
  },
  house: { 'Fire last night': values(ROW_WORDS.fire), Household: values(ROW_WORDS.people) },
  farm: {
    Doing: [...spelled(DOING_WORDS.farmer), ...anyone, ROW_WORDS.doing.nobody],
    Fields: fieldReadings,
    'This year': yearReadings,
    'Last year': yearReadings,
  },
  site: { Work: values(ROW_WORDS.work) },
  palisade: { Segment: values(ROW_WORDS.segment), Gate: values(ROW_WORDS.gate), Doors: values(ROW_WORDS.doors), Health: [ROW_WORDS.segment.health(SEGMENT_HEALTH)] },
  shambler: { Doing: values(SHAMBLER_WORDS), Health: [`${SHAMBLER_HEALTH} of ${SHAMBLER_HEALTH}`] },
  squad: { Spears: [SQUAD_WORDS.spears(SQUAD_MEN, SQUAD_MEN)], Post: values(SQUAD_WORDS.post), Doing: values(SQUAD_WORDS.doing) },
  ...Object.fromEntries(workshops.map((building) => [BUILDINGS[building].name, { Doing: [...workshopWords(building), ...anyone, ROW_WORDS.doing.nobody] }])),
};
/** A workplace's men on leave in the levy are at most its places. */
for (const { name, places, job } of Object.values(BUILDINGS)) {
  if (!places) continue;
  const workers = places === 1 ? JOB_WORDS[job].title : capital(JOB_WORDS[job].many);
  words[name] = { ...words[name], [workers]: values(ROW_WORDS.people), Levy: [...values(ROW_WORDS.levy), ROW_WORDS.levy.levied(places)] };
}

console.log(
  JSON.stringify({
    women: NAMES[Sex.Woman],
    men: NAMES[Sex.Man],
    mostSettlers: BENCHMARK_POPULATION.villagers,
    mostBuilders: MAX_BUILDERS,
    kinds,
    words,
    born: values(BORN_WORDS),
    squadTitles: Array.from({ length: MAX_SQUADS }, (_, index) => SQUAD_WORDS.title[SquadKind.Levy](index + 1)),
    squadMen: SQUAD_MEN,
  }),
);
