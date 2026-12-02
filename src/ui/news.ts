import { BUILDINGS, Building, needOf } from '../sim/buildings';
import { TICKS_PER_DAY, dateAt, dayIndexAt } from '../sim/calendar';
import { dawnDayAt, isNight } from '../sim/daylight';
import { Side } from '../sim/monsters';
import { type Sex, nameOf } from '../sim/names';
import type { Orders } from '../sim/orders';
import { Cause, Leave, VillagerState } from '../sim/villagerState';
import { Stop } from '../sim/workshops';
import type { SimFrame } from '../frame';
import { BUILDING_WORDS, JOB_WORDS } from './buildings';
import { formatTime } from './clock';
import './news.css';

type Seen = Pick<SimFrame, 'tick' | 'levyStands' | 'levyMen' | 'leaves' | 'alarmAt' | 'alarmSide' | 'ripeThisYear' | 'frostAt' | 'fieldTiles' | 'frostLostThisYear' | 'segmentsFallen' | 'children' | 'states' | 'causes' | 'missedMeals' | 'coldNights' | 'names' | 'sexes' | 'mothers' | 'fathers' | 'households' | 'couples' | 'workplaces' | 'workshopStops' | 'workshopWorked'>;

/** Something that can befall a settler between two frames, and the words that say it of the settlers it befell. */
interface NewsEvent {
  readonly kind: string;
  /** Whether it befell settler `id` between the frame `before` and the frame `after`, with the kinds of the buildings in `orders`. */
  readonly befell: (before: Seen, after: Seen, id: number, orders: Orders) => boolean;
  /** What the settlers named in a line did, for a line that names `count` of them. */
  readonly verb: (count: number) => string;
}

const alive = (frame: Seen, id: number) => frame.states[id] !== VillagerState.Dead;
/** Whether the settler died of `cause` between the two frames. */
const diedOf = (cause: Cause) => (before: Seen, after: Seen, id: number) => alive(before, id) && !alive(after, id) && after.causes[id] === cause;

/** The kinds of building with places to work in, each with its own lines of who took a place and who left one. */
const WORKPLACES = (Object.values(Building) as Building[]).filter((building) => BUILDINGS[building].places > 0);

/** The kinds of workshop, each with its own line at dusk for a worker that did none of its work that day for lack of its input. */
const WORKSHOPS = (Object.values(Building) as Building[]).filter((building) => BUILDINGS[building].recipe !== null);

/** The reasons a lack of input can stop a workshop's worker. */
type IdleStop = typeof Stop.ForSites | typeof Stop.NotStocked | typeof Stop.NoInput;

/**
 * What a workshop's worker made none of, and why, for each reason a lack of input stops it, kept short enough that
 * a line naming eight settlers and counting 1,493 more takes no more rows than the longest line before them.
 */
const IDLE_DAY_WORDS: Readonly<Partial<Record<Building, { readonly none: string } & Readonly<Record<IdleStop, string>>>>> = {
  [Building.Woodshed]: { none: 'split no firewood', [Stop.ForSites]: 'sites need the logs', [Stop.NotStocked]: 'no log carried yet', [Stop.NoInput]: 'no log in reach' },
  [Building.Tailor]: { none: 'made no clothing', [Stop.ForSites]: 'sites need the hides', [Stop.NotStocked]: 'no hide carried yet', [Stop.NoInput]: 'no hide in reach' },
  [Building.Spearmaker]: { none: 'made no spears', [Stop.ForSites]: 'sites need the logs', [Stop.NotStocked]: 'no log carried yet', [Stop.NoInput]: 'no log in reach' },
};

/** The reasons a lack of input can stop a workshop's worker: the sites only for an input some kind of building needs. */
const idleReasons = (building: Building): readonly IdleStop[] => {
  const input = BUILDINGS[building].recipe!.input;
  return Object.values(BUILDINGS).some((kind) => needOf(kind, input) > 0) ? [Stop.ForSites, Stop.NotStocked, Stop.NoInput] : [Stop.NotStocked, Stop.NoInput];
};

/** Whether the night began between the two frames, so the day's work is over. */
const duskFell = (before: Seen, after: Seen) => !isNight(before.tick) && isNight(after.tick);

/** The kind of line that says who was born and to whom. Its words name each child with its parents. */
const BORN = 'born';
/** The kind of line that says who formed a household. It befalls the woman of each new couple, and its words name each couple. */
const FORMED = 'formed';
/** The kind of line that says who formed a couple in a household that was there before, with one whose partner had died. It befalls the woman of the couple. */
const PAIRED_AGAIN = 'paired again';
/** The kinds of line whose words name couples, each as "Merek and Elsi", the man first. */
export const COUPLE_KINDS: readonly string[] = [FORMED, PAIRED_AGAIN];

/** Whether woman `id` became the woman of a couple between the two frames, of a household new in `after` when `isNew`, or of one there before. */
const coupled = (isNew: boolean) => (before: Seen, after: Seen, id: number) => {
  if (!alive(after, id) || id >= before.households.length) return false;
  const h = after.households[id]!;
  const formedBefore = h * 2 < before.couples.length;
  if (after.couples[h * 2 + 1] !== id) return false;
  if (isNew) return !formedBefore;
  return formedBefore && (before.couples[h * 2] !== after.couples[h * 2] || before.couples[h * 2 + 1] !== id);
};

/** Every kind of news, in the order a frame's lines are made. */
const EVENTS: readonly NewsEvent[] = [
  { kind: BORN, befell: (before, _after, id) => id >= before.states.length, verb: () => 'was born' },
  { kind: FORMED, befell: coupled(true), verb: () => 'formed a household' },
  { kind: PAIRED_AGAIN, befell: coupled(false), verb: () => 'formed a couple' },
  { kind: 'hungry', befell: (before, after, id) => alive(after, id) && before.missedMeals[id] === 0 && after.missedMeals[id]! > 0, verb: () => 'went hungry' },
  { kind: 'starved', befell: diedOf(Cause.Hunger), verb: () => 'starved' },
  { kind: 'ate', befell: (before, after, id) => alive(after, id) && before.missedMeals[id]! > 0 && after.missedMeals[id] === 0, verb: () => 'ate again' },
  { kind: 'cold', befell: (before, after, id) => alive(after, id) && after.coldNights[id]! > before.coldNights[id]!, verb: () => 'had a cold night' },
  { kind: 'froze', befell: diedOf(Cause.Cold), verb: () => 'froze' },
  { kind: 'old age', befell: diedOf(Cause.OldAge), verb: () => 'died of old age' },
  { kind: 'killed', befell: diedOf(Cause.Shambler), verb: (count) => (count === 1 ? 'was killed by a shambler' : 'were killed by a shambler') },
  { kind: 'started work', befell: (before, after, id) => alive(after, id) && before.children[id] === 1 && after.children[id] === 0, verb: () => 'started to work' },
  ...WORKPLACES.flatMap((building): NewsEvent[] => {
    const job = JOB_WORDS[BUILDINGS[building].job];
    const at = (frame: Seen, id: number, orders: Orders) => frame.workplaces[id]! >= 0 && orders.sites.kind[frame.workplaces[id]!] === building;
    return [
      {
        kind: `left ${BUILDING_WORDS[building].noun}`,
        befell: (before, after, id, orders) => alive(after, id) && before.workplaces[id] !== after.workplaces[id] && at(before, id, orders),
        verb: () => `left the ${BUILDING_WORDS[building].noun}`,
      },
      {
        kind: `took a place at ${BUILDING_WORDS[building].noun}`,
        befell: (before, after, id, orders) => alive(after, id) && before.workplaces[id] !== after.workplaces[id] && at(after, id, orders),
        verb: (count) => `became ${count === 1 ? job.one : job.many}`,
      },
    ];
  }),
  ...WORKSHOPS.flatMap((building) =>
    idleReasons(building).map((stop): NewsEvent => {
      const words = IDLE_DAY_WORDS[building]!;
      return {
        kind: `no work at ${BUILDING_WORDS[building].noun}, ${words[stop]}`,
        befell: (before, after, id, orders) => {
          const slot = after.workplaces[id]!;
          return duskFell(before, after) && alive(after, id) && after.leaves[id] === Leave.None && slot >= 0 && orders.sites.kind[slot] === building && after.workshopWorked[slot] === 0 && after.workshopStops[slot] === stop;
        },
        verb: () => `${words.none}: ${words[stop]}`,
      };
    }),
  ),
];

/** Something that befalls the settlement as a whole between two frames, and the words that say it. */
interface SettlementEvent {
  readonly kind: string;
  /** True for news of a player's command, which lands on the frame's own tick, not on the step before it, and makes a line of its own each time. */
  readonly commanded?: boolean;
  readonly befell: (before: Seen, after: Seen) => boolean;
  /**
   * The number the line states, read from the frame of its latest event and
   * from `first`, the frame before its first event: 0 for a line that states
   * none, or the `Side` the alarm names.
   */
  readonly count: (frame: Seen, first: Seen) => number;
  readonly words: (count: number) => string;
}

/** The tick of the last step before a frame. A frame's own tick is the next to step. */
const lastStepped = (frame: Seen) => frame.tick - 1;

/** Whether the step of the dawn of the day of the frost ran between the two frames, and the frost's did not. */
const frostDawned = (before: Seen, after: Seen) => {
  const day = dayIndexAt(after.frostAt);
  return dawnDayAt(lastStepped(before)) < day && dawnDayAt(lastStepped(after)) >= day && lastStepped(after) < after.frostAt;
};

/** The side of the camp a shambler comes from, in the words of the alarm. */
export const SIDE_WORDS: Readonly<Record<Side, string>> = {
  [Side.East]: 'east',
  [Side.NorthEast]: 'north east',
  [Side.North]: 'north',
  [Side.NorthWest]: 'north west',
  [Side.West]: 'west',
  [Side.SouthWest]: 'south west',
  [Side.South]: 'south',
  [Side.SouthEast]: 'south east',
};

/** The kind of line the alarm makes. Its number is the `Side` it names, not a count. */
export const ALARM = 'shambler comes';

/** Every kind of news about the settlement as a whole, in the order a frame's lines are made, after the settlers' lines. */
const SETTLEMENT_EVENTS: readonly SettlementEvent[] = [
  { kind: ALARM, befell: (before, after) => after.alarmAt >= 0 && after.alarmAt !== before.alarmAt, count: (frame) => frame.alarmSide, words: (side) => `A shambler comes from the ${SIDE_WORDS[side as Side]}` },
  {
    kind: 'bell rang',
    commanded: true,
    befell: (before, after) => !before.levyStands && after.levyStands,
    count: (frame) => frame.levyMen,
    words: (count) => `The bell rang, ${count.toLocaleString('en-US')} ${count === 1 ? 'man' : 'men'} called to the camp`,
  },
  { kind: 'levy dismissed', commanded: true, befell: (before, after) => before.levyStands && !after.levyStands, count: () => 0, words: () => 'The levy is dismissed' },
  { kind: 'first ripe', befell: (before, after) => before.ripeThisYear === 0 && after.ripeThisYear > 0, count: () => 0, words: () => 'The first crop of the year is ripe' },
  { kind: 'frost coming', befell: (before, after) => frostDawned(before, after) && after.fieldTiles > 0, count: () => 0, words: () => 'A frost comes tonight' },
  {
    kind: 'frost killed',
    befell: (before, after) => before.frostLostThisYear === 0 && after.frostLostThisYear > 0,
    count: (frame) => frame.frostLostThisYear,
    words: (count) => `The frost killed the crop on ${count.toLocaleString('en-US')} ${count === 1 ? 'tile' : 'tiles'}`,
  },
  {
    kind: 'segment fell',
    befell: (before, after) => after.segmentsFallen > before.segmentsFallen,
    count: (frame, first) => frame.segmentsFallen - first.segmentsFallen,
    words: (count) => (count === 1 ? 'A palisade segment fell' : `${count.toLocaleString('en-US')} palisade segments fell`),
  },
];

/** A line shows for this long, in milliseconds of wall time, so it can be read at 8×. */
export const LINE_MS = 30_000;
/** At most this many lines show. A later line waits until one of them has shown for `LINE_MS`, except the alarm, which shows at once in place of the oldest. */
export const MOST_LINES = 4;
/** Events of a kind within this many ticks of a line's first join that line, as the settlers who reach the camp over a dusk. */
const JOIN_TICKS = TICKS_PER_DAY / 24;
/** A line names this many settlers at most and counts the rest. */
const NAMED = 8;
/** A line of births names this many children with their parents at most and counts the rest, so it takes no more rows than the longest line before it. */
const NAMED_BIRTHS = 2;
/** A line of new households names this many couples at most and counts the rest, as a line of births does. */
const NAMED_COUPLES = 2;

export interface NewsLine {
  readonly kind: string;
  /** The tick of the line's first event. */
  readonly tick: number;
  readonly ids: number[];
  text: string;
  /** When the line last changed while it showed, or when it first showed, in milliseconds of wall time. */
  changedAt: number;
  /** Whether the line has shown yet. A line waits while `MOST_LINES` older ones show. */
  shown: boolean;
  /** For a line about the settlement, the frame before its first event. */
  readonly first?: Seen;
}

/** "Merek", "Merek and Elsi", up to eight names, or "Merek, Elsi, ... Dorran and 1,493 others". */
export function listNames(names: readonly string[]): string {
  if (names.length === 1) return names[0]!;
  const shown = names.length > NAMED ? names.slice(0, NAMED - 1) : names.slice(0, -1);
  const last = names.length > NAMED ? `${(names.length - shown.length).toLocaleString('en-US')} others` : names.at(-1)!;
  return `${shown.join(', ')} and ${last}`;
}

/** Every kind of line the news can show. */
export const NEWS_KINDS: readonly string[] = [...EVENTS, ...SETTLEMENT_EVENTS].map(({ kind }) => kind);

/**
 * "Tova was born to Ulvar and Ysa", "Tova was born to Ulvar and Ysa, and Bodo
 * to Merek and Elsi", or, past `NAMED_BIRTHS` children, the first of them so
 * and "and 3 others", from each child's name and its parents' names.
 */
function birthWords(names: readonly string[], parents: readonly string[]): string {
  const named = names.length > NAMED_BIRTHS ? NAMED_BIRTHS : names.length;
  const each = names.slice(0, named).map((name, at) => (at === 0 ? `${name} was born to ${parents[at]}` : `${name} to ${parents[at]}`));
  if (names.length > named) each.push(`${(names.length - named).toLocaleString('en-US')} others`);
  return each.length === 1 ? each[0]! : `${each.slice(0, -1).join(', ')}, and ${each.at(-1)!}`;
}

/**
 * "Merek and Elsi formed a household", "Merek and Elsi formed a household, and
 * so did Ulvar and Ysa", or, past `NAMED_COUPLES` couples, the first of them
 * so and "and 3 other couples", from each couple's names and what they did.
 */
function coupleWords(couples: readonly string[], verb: string): string {
  const first = `${couples[0]} ${verb}`;
  if (couples.length === 1) return first;
  const rest = couples.length - NAMED_COUPLES;
  const counted = rest > 0 ? ` and ${rest.toLocaleString('en-US')} other ${rest === 1 ? 'couple' : 'couples'}` : '';
  return `${first}, and so did ${couples[1]}${counted}`;
}

/**
 * The words of a line of `kind` whose first event came at `tick`, naming the
 * settlers in `names`, and for a line of births each child's parents in
 * `parents`. A line of `COUPLE_KINDS` names its couples in `names`, each as
 * "Merek and Elsi", the man first. A line about the settlement names nobody
 * and states `count`, the number of `names` when left out.
 */
export function lineWords(kind: string, tick: number, names: readonly string[], parents: readonly string[] = [], count = names.length): string {
  const { day, minuteOfDay } = dateAt(tick);
  const settlement = SETTLEMENT_EVENTS.find((event) => event.kind === kind);
  if (settlement) return `Day ${day}, ${formatTime(minuteOfDay)}. ${settlement.words(count)}.`;
  const { verb } = EVENTS.find((event) => event.kind === kind)!;
  const words = kind === BORN ? birthWords(names, parents) : COUPLE_KINDS.includes(kind) ? coupleWords(names, verb(1)) : `${listNames(names)} ${verb(names.length)}`;
  return `Day ${day}, ${formatTime(minuteOfDay)}. ${words}.`;
}

function lineText(frame: Seen, line: Pick<NewsLine, 'kind' | 'tick' | 'ids' | 'first'>): string {
  const settlement = SETTLEMENT_EVENTS.find((event) => event.kind === line.kind);
  if (settlement) return lineWords(line.kind, line.tick, [], [], settlement.count(frame, line.first!));
  const name = (id: number) => nameOf(frame.sexes[id] as Sex, frame.names[id]!);
  const parents = line.kind === BORN ? line.ids.map((id) => `${name(frame.fathers[id]!)} and ${name(frame.mothers[id]!)}`) : [];
  const couple = (woman: number) => `${name(frame.couples[frame.households[woman]! * 2]!)} and ${name(woman)}`;
  return lineWords(line.kind, line.tick, line.ids.map(COUPLE_KINDS.includes(line.kind) ? couple : name), parents);
}

/**
 * The settlement's news: who was born and to whom, who formed a household or a couple, who went hungry, who starved, who ate again, who had
 * a cold night, who froze, who died of old age, who was killed by a shambler, who started to work, who took a place at a
 * workplace, who left one, that a shambler comes and from which side, that the first crop of the year is ripe, on the day of the frost, on a map with a field, that it comes tonight, how many tiles it killed, how many palisade segments fell, and, at dusk, the worker at a workshop that did none of its work that day for lack of its input and why, found by comparing each
 * frame with the one before, with the kinds of the buildings in `orders`.
 * The events of a kind close together in time make one line.
 */
export function createNews(orders: Orders) {
  let last: Seen | null = null;
  let lines: NewsLine[] = [];

  return {
    /** Takes in a frame at wall time `now`, in milliseconds, and returns whether the lines changed. */
    hear(frame: Seen, now: number): boolean {
      const before = last;
      last = frame;
      if (!before) return false;
      const tick = Math.max(frame.tick - 1, 0);
      let changed = false;
      const add = (kind: string, ids: readonly number[], at = tick, alone = false, first?: Seen) => {
        const joined = alone ? undefined : lines.findLast((line) => line.kind === kind && at - line.tick < JOIN_TICKS);
        const urgent = !joined && kind === ALARM && lines.length >= MOST_LINES;
        if (urgent) {
          const showing = lines.filter((line) => line.shown);
          if (showing.length >= MOST_LINES) lines.splice(lines.indexOf(showing[0]!), 1);
          const line = { kind, tick: at, ids: [], text: '', changedAt: now, shown: true, first };
          line.text = lineText(frame, line);
          lines.splice(showing.length >= MOST_LINES ? MOST_LINES - 1 : showing.length, 0, line);
          changed = true;
          return;
        }
        const line = joined ?? { kind, tick: at, ids: [], text: '', changedAt: now, shown: lines.length < MOST_LINES, first };
        line.ids.push(...ids);
        line.ids.sort((a, b) => a - b);
        line.text = lineText(frame, line);
        if (line.shown) {
          line.changedAt = now;
          changed = true;
        }
        if (!joined) lines.push(line);
      };
      for (const { kind, befell } of EVENTS) {
        const ids: number[] = [];
        for (let id = 0; id < frame.states.length; id++) if (befell(before, frame, id, orders)) ids.push(id);
        if (ids.length > 0) add(kind, ids);
      }
      for (const { kind, commanded, befell } of SETTLEMENT_EVENTS) if (befell(before, frame)) add(kind, [], commanded ? frame.tick : tick, commanded, before);
      return changed;
    },
    /** Drops the lines that have shown long enough, shows the waiting lines that now have room, and returns whether the shown lines changed. */
    prune(now: number): boolean {
      const kept = lines.filter((line) => !line.shown || now - line.changedAt < LINE_MS);
      let changed = kept.length !== lines.length;
      lines = kept;
      for (const line of lines.slice(0, MOST_LINES)) {
        if (line.shown) continue;
        line.shown = true;
        line.changedAt = now;
        changed = true;
      }
      return changed;
    },
    /** The lines that show, oldest first. */
    lines: (): readonly NewsLine[] => lines.filter((line) => line.shown),
  };
}

/** The log that tells the player who was born and to whom, who formed a household or a couple, who went hungry, who starved, who ate again, who had a cold night, who froze, who died of old age, who was killed by a shambler, who started to work, and who took or left a place at a workplace, by name. */
export function mountNews(root: HTMLElement, orders: Orders) {
  const panel = document.createElement('section');
  panel.className = 'news';
  panel.setAttribute('role', 'log');
  panel.setAttribute('aria-label', 'Settlement news');
  panel.hidden = true;
  root.append(panel);
  const news = createNews(orders);

  const show = () => {
    panel.replaceChildren(
      ...news.lines().map(({ text }) => {
        const line = document.createElement('p');
        line.textContent = text;
        return line;
      }),
    );
    panel.hidden = news.lines().length === 0;
  };
  // The clock stops when the settlement dies out, so the lines go on a timer of their own.
  setInterval(() => {
    if (news.prune(performance.now())) show();
  }, 1000);

  return {
    /** Takes in a frame from the worker. */
    heard(data: SimFrame) {
      if (news.hear(data, performance.now())) show();
    },
  };
}
