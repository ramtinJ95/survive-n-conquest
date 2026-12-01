// The strays of the first year on seed 7, played in `src/sim` with the first-year orders of stage 6 and the farm rule of
// #67, as `scripts/settlement-years.ts` plays them: `bun scripts/strays-year.ts [--food n] [--house] [--levy] [--json]`. `--food n` plays
// instead a game given no orders whose camp starts with n food, as the page's `food` setting starts it. For each night with a stray it
// prints where each came out, its tile, its distance from the camp center in a straight line and along its walk to the
// last tile before the camp's, where it stands, and the side of the camp; the tick of the night's alarm; the tick it
// reaches the camp, or would if nothing stopped it, at `SHAMBLER_STEP` along that walk from its dusk; when it turned back
// and fell; and the seconds from the alarm to that arrival at 1×, and from the start of the game to its fall at 8×.
// Then, for each such night, whom the strays attacked, every blow, the wounds at dawn, the deaths, how each stray ended,
// and who slept at the camp; and the year's deaths and wounds. `--house` plays the first night a stray attacked a
// household that slept at the camp twice, as it fell and with that household given a house by an extra order.
// `--levy` prints the levy instead, and takes no `--food`. It plays the year three ways: as ordered; with a spearmaker's
// hut ordered as `scripts/spears-year.ts` orders it, at 08:00 on day 7 by the camp's stockpile; and with that hut and the
// bell, rung before the step after each night's alarm and again before the step of the next dawn to dismiss the levy.
// The first table gives each night with a stray in each way: the alarm, the bell, the men called, the spears they held
// at the bell and at the dawn, the spears in the huts, the levied men at the camp at the dawn, the shamblers killed and
// by whom, the wounds, the deaths, and how each stray ended. The second gives the work the levy costs. Each day from the
// first dawn after the hut stands in the way with the hut and no bell is played again from that dawn with the bell rung
// at the dawn and at the next dawn, and for each workplace it prints the ticks its workers held a task of their job's
// work and the units that work brought in or made, both ways. Then, for each bell of the third way, the called men's
// worker ticks from the bell to the dawn and on the day after, and how long after the dawn each began work, against the
// same men in the way with no bell. The third gives each log the hut took, the stockpile or ground it came off, the tree
// it was felled from and the order that marked that tree, with the hut and no bell and with the bell. The last gives the
// year's totals in each way: deaths by cause, wounds, shamblers killed, spears and firewood made, and the levy's man-hours.
import { ageAt } from '../src/sim/aging';
import { BUILDINGS, Building, Job } from '../src/sim/buildings';
import { MINUTES_PER_DAY, TICKS_PER_DAY, TICKS_PER_SECOND, dayIndexAt, seasonAt } from '../src/sim/calendar';
import { VILLAGER_HEALTH } from '../src/sim/combat';
import { isDawn, isNight } from '../src/sim/daylight';
import { GATHERING, LOGS_PER_TREE, STONE_PER_ROCK } from '../src/sim/gathering';
import { Good } from '../src/sim/goods';
import { NO_HOME } from '../src/sim/households';
import { MonsterState, SHAMBLER_STEP, type Side, campSide, straysOn } from '../src/sim/monsters';
import { generateMap } from '../src/sim/mapgen';
import { type Sex, nameOf } from '../src/sim/names';
import { type Command, SETTLERS, type Sim, type Tally, applyCommand, createSim, step } from '../src/sim/sim';
import { Cause, Leave, NO_TASK, VILLAGER_ROWS, VillagerState } from '../src/sim/villagerState';
import { SIDE_WORDS } from '../src/ui/news';
import { BUILDING } from '../src/sim/building';
import { CARRYING } from '../src/sim/carrying';
import { Claim } from '../src/sim/claims';
import { SOWING } from '../src/sim/fields';
import { CUTTING, FETCHING_CROP } from '../src/sim/harvest';
import { FETCHING_KILL, HUNTING } from '../src/sim/hunting';
import { FORAGING } from '../src/sim/foraging';
import { jobOf } from '../src/sim/jobs';
import { tileAt } from '../src/sim/map';
import { MAX_SITES, SiteState } from '../src/sim/orders';
import { SUPPLYING } from '../src/sim/supplying';
import { TASK_KINDS, type TaskKind } from '../src/sim/tasks';
import { WORKSHOP } from '../src/sim/workshops';
import { chopNearest, nearestAnchor, quarryNearest } from './firewood-years';
import { play, table, when, yearsEnd } from './settlement-years';
import { AUTUMN_MORNING, placeHut } from './spears-year';

interface Stray {
  readonly row: number;
  readonly out: number;
  readonly tile: number;
  /** The last tile of its walk, beside the camp's. */
  readonly end: number;
  readonly distance: number;
  readonly walk: number;
  readonly side: Side;
  /** The tick it would reach the camp from its dusk with nothing in its way. */
  readonly wouldArrive: number;
  arrived: number;
  alarm: number;
  turned: number;
  fell: number;
  fellAt: number;
  /** Whether it was gone while it hunted, killed by fists, rather than fallen in the daylight. */
  killed: boolean;
}

/** A villager a shambler took as its target. */
interface Attack {
  readonly tick: number;
  readonly row: number;
  readonly victim: number;
  /** What the victim did on the tick before. */
  readonly doing: VillagerState;
}

/** A blow that landed: a shambler's on a villager, or a villager's fists on a shambler. */
interface Landed {
  readonly tick: number;
  readonly shambler: number;
  /** The villager struck, or the one that struck the shambler. */
  readonly villager: number;
  readonly onShambler: boolean;
  readonly healthAfter: number;
  /** Whether the villager was levied, and held a spear, at the blow. */
  readonly levied: boolean;
  readonly spear: boolean;
}

interface Night {
  readonly day: number;
  readonly season: string;
  readonly drawn: number;
  readonly dusk: number;
  dawn: number;
  readonly attacks: Attack[];
  readonly blows: Landed[];
  readonly deaths: { readonly id: number; readonly tick: number; readonly cause: number }[];
  /** Villagers below full health right before the dawn's healing, and their health. */
  wounds: { readonly id: number; readonly health: number }[];
  /** The households with a member at the camp at any tick of the night. */
  readonly camp: Set<number>;
}

/** A villager's table at a tick, every column the villagers' table holds, for `count` rows. */
type Snapshot = Record<string, number[]>;

const DOING_WORDS: Record<number, string> = {
  [VillagerState.Idle]: 'idle by day',
  [VillagerState.Walking]: 'walking to a task',
  [VillagerState.Working]: 'working',
  [VillagerState.GoingToCamp]: 'walking to the camp',
  [VillagerState.Settling]: 'at its spot at the camp',
  [VillagerState.Waiting]: 'waiting',
  [VillagerState.GoingIn]: 'walking home to its house',
  [VillagerState.Inside]: 'inside',
  [VillagerState.Fighting]: 'fighting at the camp',
  [VillagerState.Fleeing]: 'walking away at the camp',
};
const CAUSE_WORDS: Record<number, string> = { [Cause.Hunger]: 'starved', [Cause.Cold]: 'froze', [Cause.OldAge]: 'old age', [Cause.Shambler]: 'killed by a shambler' };
const hunting = (state: number) => state === MonsterState.Walking || state === MonsterState.Attacking;
const armsOf = ({ villagers }: Sim, id: number) => ({ levied: villagers.leave[id] === Leave.Levy, spear: villagers.weapon[id] === Good.Spear });

/** Watches a game after each step and records its strays, their nights, and every blow. `at` snapshots the villagers' table at the start of that tick. */
function observe(at = -1) {
  const strays: Stray[] = [];
  const nights: Night[] = [];
  const wounded = new Set<number>();
  let snapshot: Snapshot | null = null;
  let last: Uint8Array | null = null;
  let lastTarget: Int32Array | null = null;
  let lastState: Uint8Array | null = null;
  const watch = (sim: Sim) => {
    const { monsters, map, flow, villagers } = sim;
    const { size } = map;
    const tick = sim.tick - 1;
    if (monsters.duskAt === tick) {
      nights.push({
        day: dayIndexAt(tick) + 1, season: seasonAt(tick), drawn: straysOn(sim.seed, dayIndexAt(tick), seasonAt(tick)), dusk: tick, dawn: -1,
        attacks: [], blows: [], deaths: [], wounds: [], camp: new Set(),
      });
    }
    const night = nights.at(-1);
    const open = night !== undefined && night.dawn < 0;
    const before = last ?? new Uint8Array(monsters.state.length);
    const targetBefore = lastTarget ?? new Int32Array(monsters.target.length).fill(-1);
    const stateBefore = lastState ?? villagers.state.slice();
    for (let row = 0; row < monsters.used; row++) {
      const now = monsters.state[row];
      const was = before[row];
      if (was === MonsterState.Gone && now === MonsterState.Walking) {
        const tile = monsters.home[row]!;
        const dx = (tile % size) - (flow.goal % size);
        const dy = Math.floor(tile / size) - Math.floor(flow.goal / size);
        let end = tile;
        while (flow.next[end]! >= 0 && flow.next[end] !== flow.goal) end = flow.next[end]!;
        const walk = flow.walk[tile]! - flow.walk[end]!;
        strays.push({
          row, out: tick, tile, end, distance: Math.hypot(dx, dy), walk, side: campSide(sim, (tile % size) + 0.5, Math.floor(tile / size) + 0.5),
          wouldArrive: tick + Math.ceil(walk / SHAMBLER_STEP - 1e-9), arrived: -1, alarm: -1, turned: -1, fell: -1, fellAt: -1, killed: false,
        });
      }
      const stray = strays.findLast((each) => each.row === row && each.fell < 0);
      if (!stray) continue;
      if (stray.arrived < 0 && now === MonsterState.Walking && monsters.x[row] === (stray.end % size) + 0.5 && monsters.y[row] === Math.floor(stray.end / size) + 0.5) stray.arrived = tick;
      if (hunting(was!) && now === MonsterState.TurningBack) stray.turned = tick;
      if (was !== MonsterState.Gone && now === MonsterState.Gone) {
        stray.fell = tick;
        stray.killed = hunting(was!);
        stray.fellAt = Math.hypot(monsters.x[row]! - ((flow.goal % size) + 0.5), monsters.y[row]! - (Math.floor(flow.goal / size) + 0.5));
      }
      if (!open) continue;
      const target = monsters.target[row]!;
      if (target >= 0 && target !== targetBefore[row]) night.attacks.push({ tick, row, victim: target, doing: stateBefore[target] as VillagerState });
      if (monsters.blowAt[row] === tick && target >= 0) {
        night.blows.push({ tick, shambler: row, villager: target, onShambler: false, healthAfter: villagers.health[target]!, ...armsOf(sim, target) });
        wounded.add(target);
      }
    }
    for (const stray of strays) if (stray.alarm < 0 && monsters.alarmAt >= stray.out && stray.turned < 0 && monsters.alarmAt === tick) stray.alarm = tick;
    if (open) {
      for (let id = 0; id < villagers.count; id++) {
        const state = villagers.state[id];
        if (villagers.blowAt[id] === tick) night.blows.push({ tick, shambler: villagers.foe[id]!, villager: id, onShambler: true, healthAfter: monsters.health[villagers.foe[id]!]!, ...armsOf(sim, id) });
        if (state === VillagerState.Settling || state === VillagerState.Fighting || state === VillagerState.Fleeing) night.camp.add(villagers.household[id]!);
        if (state === VillagerState.Dead && stateBefore[id] !== VillagerState.Dead) night.deaths.push({ id, tick, cause: villagers.cause[id]! });
      }
      if (isDawn(sim.tick)) {
        night.dawn = sim.tick;
        night.wounds = [];
        for (let id = 0; id < villagers.count; id++) {
          if (villagers.state[id] !== VillagerState.Dead && villagers.health[id]! < VILLAGER_HEALTH) night.wounds.push({ id, health: villagers.health[id]! });
        }
      }
    } else if (night && night.dawn === tick) {
      for (let id = 0; id < villagers.count; id++) if (villagers.state[id] === VillagerState.Dead && stateBefore[id] !== VillagerState.Dead) night.deaths.push({ id, tick, cause: villagers.cause[id]! });
    }
    if (sim.tick === at) snapshot = snapshotOf(sim);
    last = monsters.state.slice();
    lastTarget = monsters.target.slice();
    lastState = villagers.state.slice();
  };
  return { watch, strays, nights, wounded, snapshot: () => snapshot };
}

function snapshotOf(sim: Sim): Snapshot {
  const out: Snapshot = {};
  const { villagers } = sim;
  for (const [name, column] of Object.entries(villagers)) {
    if (!ArrayBuffer.isView(column)) continue;
    const typed = column as unknown as Float32Array;
    const width = typed.length / villagers.state.length;
    out[name] = Array.from(typed.subarray(0, villagers.count * width));
  }
  return out;
}

const SEED = 7;
const foodAt = process.argv.indexOf('--food');
const campFood = foodAt < 0 ? null : Number(process.argv[foodAt + 1]);
const LEVY = process.argv.includes('--levy');
if (LEVY && campFood !== null) throw new Error('--levy plays the ordered game, so it takes no --food');

/** Plays the first year, or to `until`, calling `watch` after each step. */
function game(watch: (sim: Sim) => void, until = yearsEnd(1)): Sim {
  if (campFood === null) return play({ hour: 8, ticks: until, farmsFrom: 2, watch }).sim;
  const sim = createSim(generateMap(SEED), { ...SETTLERS, campFood });
  while (sim.tick < until && !sim.over) {
    step(sim);
    watch(sim);
  }
  return sim;
}

const seconds = (ticks: number) => (ticks / TICKS_PER_SECOND).toFixed(0);
const at8x = (tick: number) => {
  const real = Math.round(tick / (TICKS_PER_SECOND * 8));
  return `${Math.floor(real / 60)}:${String(real % 60).padStart(2, '0')}`;
};
const at = (tick: number) => `${tick} (${when(tick)})`;

function who(sim: Sim, id: number, tick: number): string {
  const v = sim.villagers;
  return `${nameOf(v.sex[id] as Sex, v.name[id]!)}, ${ageAt(v, id, tick)}, household ${v.household[id]}`;
}

function couple(sim: Sim, n: number): string {
  const { households: h, villagers: v } = sim;
  const named = (id: number) => (id >= 0 ? nameOf(v.sex[id] as Sex, v.name[id]!) : '-');
  return `${named(h.man[n]!)} and ${named(h.woman[n]!)}`;
}

const households = (sim: Sim, set: Set<number>) => [...set].sort((a, b) => a - b).map((n) => `${n} (${couple(sim, n)})`).join(', ') || 'none';

const strayOf = (strays: Stray[], night: Night) => strays.filter((s) => s.out === night.dusk);

function ending(stray: Stray): string {
  if (stray.killed) return `killed at the camp by fists at tick ${at(stray.fell)}, ${stray.fellAt.toFixed(1)} tiles from the center`;
  if (stray.turned >= 0 && stray.fell >= 0) return `turned back at ${at(stray.turned)} and fell at ${at(stray.fell)}`;
  if (stray.turned >= 0) return `turned back at ${at(stray.turned)}, still out when the run ended`;
  return 'still out when the run ended';
}

const deathWords = (night: Night) => {
  const counts = new Map<number, number>();
  for (const { cause } of night.deaths) counts.set(cause, (counts.get(cause) ?? 0) + 1);
  return [...counts].map(([cause, n]) => `${CAUSE_WORDS[cause]} ${n}`).join(', ') || 'none';
};

/** Every line measurement 1 prints for one night with a stray. */
function nightReport(sim: Sim, strays: Stray[], night: Night): string[] {
  const { size } = sim.map;
  const out = [`### Night of day ${night.day}, ${night.season}: dusk ${at(night.dusk)}, dawn ${night.dawn >= 0 ? at(night.dawn) : 'after the run'}`, ''];
  for (const stray of strayOf(strays, night)) out.push(`- Stray in row ${stray.row} came out at ${at(stray.out)} on (${stray.tile % size}, ${Math.floor(stray.tile / size)}), ${stray.distance.toFixed(1)} tiles from the camp: ${ending(stray)}.`);
  out.push(`- Slept at the camp: households ${households(sim, night.camp)}.`, '');
  if (night.attacks.length === 0) out.push('No villager attacked.');
  else {
    out.push(
      ...table(
        ['attacked at', 'by row', 'villager', 'its household slept at the camp', 'doing on the tick before'],
        night.attacks.map((a) => [at(a.tick), a.row, who(sim, a.victim, a.tick), night.camp.has(sim.villagers.household[a.victim]!) ? 'yes' : 'no', DOING_WORDS[a.doing]!]),
      ),
    );
  }
  if (night.blows.length > 0) {
    out.push(
      '',
      ...table(
        ['tick', 'time', 'struck by', 'struck', 'health after'],
        night.blows.map((b) =>
          b.onShambler
            ? [b.tick, when(b.tick), who(sim, b.villager, b.tick), `shambler in row ${b.shambler}`, b.healthAfter]
            : [b.tick, when(b.tick), `shambler in row ${b.shambler}`, who(sim, b.villager, b.tick), b.healthAfter],
        ),
      ),
    );
  }
  out.push('', `- Wounded at dawn, health before the dawn's healing: ${night.wounds.map((w) => `${who(sim, w.id, night.dawn)} at ${w.health}`).join('; ') || 'nobody'}.`);
  out.push(`- Deaths from dusk to dawn: ${deathWords(night)}${night.deaths.length ? ` (${night.deaths.map((d) => `${who(sim, d.id, d.tick)}, ${CAUSE_WORDS[d.cause]} at ${at(d.tick)}`).join('; ')})` : ''}.`, '');
  return out;
}

function strayTable(sim: Sim, strays: Stray[]): string[] {
  const out = [
    '| night | out | tile | distance | walk | side | alarm | would reach the camp | turned back | fell | fell, tiles from the camp | alarm to arrival at 1× | fall, from the start at 8× |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  const { size } = sim.map;
  for (const stray of strays) {
    const reach = stray.arrived >= 0 ? `${stray.arrived} (${when(stray.arrived)}, reached)` : `${stray.wouldArrive} (${when(stray.wouldArrive)})`;
    const alarm = stray.alarm >= 0 ? `${stray.alarm} (${when(stray.alarm)})` : 'none';
    const warning = stray.alarm >= 0 ? `${seconds((stray.arrived >= 0 ? stray.arrived : stray.wouldArrive) - stray.alarm)} s` : 'no alarm';
    out.push(
      `| day ${dayIndexAt(stray.out) + 1} ${seasonAt(stray.out)} | ${stray.out} (${when(stray.out)}) | (${stray.tile % size}, ${Math.floor(stray.tile / size)}) | ${stray.distance.toFixed(1)} | ${stray.walk.toFixed(1)} | ${SIDE_WORDS[stray.side]} | ${alarm} | ${reach} | ` +
        `${stray.turned >= 0 ? `${stray.turned} (${when(stray.turned)})` : 'no'} | ${stray.fell >= 0 ? `${stray.fell} (${when(stray.fell)})` : 'no'} | ${stray.fellAt >= 0 ? stray.fellAt.toFixed(1) : '-'} | ${warning} | ${stray.fell >= 0 ? at8x(stray.fell) : '-'} |`,
    );
  }
  return out;
}

/** Each night a stray attacked a villager whose household slept at the camp, with that household, in the order they came. */
function campAttacks(sim: Sim, nights: Night[]): { night: Night; household: number }[] {
  const out: { night: Night; household: number }[] = [];
  for (const night of nights) {
    for (const a of night.attacks) {
      const household = sim.villagers.household[a.victim]!;
      if (night.camp.has(household) && !out.some((o) => o.night === night && o.household === household)) out.push({ night, household });
    }
  }
  return out;
}

/** A house on the nearest place to the camp, with the nearest trees and rock for what it needs, as `settle` orders one. */
function houseOrder(sim: Sim): Command[] {
  const [x, y] = nearestAnchor(sim, Building.House);
  const needs = BUILDINGS[Building.House].needs;
  return [{ kind: 'place', building: Building.House, x, y }, ...chopNearest(Math.ceil(needs[Good.Log]! / LOGS_PER_TREE))(sim), ...quarryNearest(Math.ceil(needs[Good.Stone]! / STONE_PER_ROCK))(sim)];
}

/**
 * Plays the game with an extra house ordered at 08:00 of each day in turn, from day 2 to the day of the night, and
 * keeps the first day whose house the household lives in at that night's dusk.
 */
function withHouse(household: number, night: Night) {
  for (let day = 1; day <= dayIndexAt(night.dusk); day++) {
    const orderAt = day * TICKS_PER_DAY;
    let given: Command[] = [];
    let slot = -1;
    let finished = -1;
    let to = -1;
    const seen = observe(night.dusk);
    const watch = (sim: Sim) => {
      seen.watch(sim);
      if (sim.tick === orderAt) {
        given = houseOrder(sim);
        for (const command of given) if (!applyCommand(sim, command)?.ok) throw new Error(`refused at ${sim.tick}: ${JSON.stringify(command)}`);
        slot = sim.orders.sites.used - 1;
      }
      if (slot >= 0 && finished < 0 && sim.households.householdIn[slot]! >= 0) {
        finished = sim.tick;
        to = sim.households.householdIn[slot]!;
      }
    };
    const sim = game(watch, night.dawn + 1);
    if (sim.households.home[household] !== NO_HOME && sim.households.home[household] === slot && finished >= 0 && finished <= night.dusk) {
      return { sim, seen, day, orderAt, given, slot, finished, to };
    }
  }
  return null;
}

function differences(a: Snapshot, b: Snapshot): string[] {
  const out: string[] = [];
  for (const name of Object.keys(a)) {
    const x = a[name]!;
    const y = b[name]!;
    let rows = 0;
    for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) rows++;
    if (rows > 0) out.push(`${name} ${rows}`);
  }
  return out;
}

function houseReport(sim: Sim, seen: ReturnType<typeof observe>): string[] {
  const out = ['## With and without a house', ''];
  const attacked = campAttacks(sim, seen.nights);
  if (attacked.length === 0) return [...out, 'No stray attacked a household that slept at the camp this year.'];
  let found: { night: Night; household: number; housed: NonNullable<ReturnType<typeof withHouse>> } | null = null;
  for (const { night, household } of attacked) {
    const housed = withHouse(household, night);
    if (housed) {
      found = { night, household, housed };
      break;
    }
    out.push(`- Night of day ${night.day}, household ${household}: no single house ordered at 08:00 on days 2 to ${night.day} goes to it by that dusk.`);
  }
  if (!found) return out;
  if (out.length > 2) out.push('');
  const { night, household, housed } = found;
  const plain = observe(night.dusk);
  const without = game(plain.watch, night.dawn + 1);
  const other = housed.seen.nights.find((n) => n.dusk === night.dusk);
  const place = housed.given[0]!;
  out.push(
    `The night of day ${night.day}, ${night.season}, dusk ${at(night.dusk)}: a stray attacked household ${household} (${couple(sim, household)}), which slept at the camp.`,
    `The house: one extra order at ${at(housed.orderAt)}, day ${housed.day + 1}, the earliest 08:00 whose house goes to household ${household} and stands by that dusk: ` +
      `a house on (${place.kind === 'place' ? `${place.x}, ${place.y}` : '?'}), the place nearest the camp, with chop orders on the ${housed.given.filter((c) => c.kind === 'markArea' && c.order === 'chop').length} trees and quarry orders on the ` +
      `${housed.given.filter((c) => c.kind === 'markArea' && c.order === 'quarry').length} rock tile nearest the camp. It stood and household ${housed.to} moved in at ${at(housed.finished)}.`,
    '',
  );
  const row = (label: string, f: (s: Sim, n: Night | undefined, st: Stray[]) => string) => [label, f(without, plain.nights.find((n) => n.dusk === night.dusk), plain.strays), f(housed.sim, other, housed.seen.strays)];
  const attacks = (s: Sim, n: Night | undefined) => n?.attacks.map((a) => `${who(s, a.victim, a.tick)} at ${a.tick}, ${DOING_WORDS[a.doing]}`).join('; ') || 'none';
  const blows = (s: Sim, n: Night | undefined) => {
    if (!n) return '-';
    const on = n.blows.filter((b) => !b.onShambler);
    return `${on.length} by shamblers (${on.map((b) => `${b.tick} on ${nameOf(s.villagers.sex[b.villager] as Sex, s.villagers.name[b.villager]!)} to ${b.healthAfter}`).join(', ') || '-'}), ${n.blows.length - on.length} by fists`;
  };
  out.push(
    ...table(
      ['', 'without the house', `with the house for household ${household}`],
      [
        row('strays out', (s, n, st) => (n ? strayOf(st, n).map((x) => `row ${x.row} on (${x.tile % s.map.size}, ${Math.floor(x.tile / s.map.size)})`).join(', ') : '-')),
        row('slept at the camp', (s, n) => (n ? households(s, n.camp) : '-')),
        row('attacked', attacks),
        row('blows', blows),
        row('wounded at dawn', (s, n) => n?.wounds.map((w) => `${who(s, w.id, n.dawn)} at ${w.health}`).join('; ') || 'nobody'),
        row('deaths from dusk to dawn', (s, n) => (n ? `${deathWords(n)}${n.deaths.map((d) => `; ${who(s, d.id, d.tick)} at ${d.tick}`).join('')}` : '-')),
        row('how each stray ended', (_s, n, st) => (n ? strayOf(st, n).map(ending).join('; ') : '-')),
      ],
    ),
  );
  const a = plain.snapshot()!;
  const b = housed.seen.snapshot()!;
  const differ = differences(a, b);
  out.push(
    '',
    `Before that night, at its dusk, the villagers' tables of the two games differ in ${differ.length} columns, by rows (a vector column counts each value): ${differ.join(', ') || 'none'}. ` +
      `Villagers ${without.villagers.count} and ${housed.sim.villagers.count}; at the dusk ${a.state!.filter((s) => s !== VillagerState.Dead).length} and ${b.state!.filter((s) => s !== VillagerState.Dead).length} living.`,
  );
  const health = a.health!.flatMap((h, id) => (h === b.health![id] ? [] : [`${who(without, id, night.dusk)} ${h} without, ${b.health![id]} with`]));
  out.push(`Health at that dusk where it differs: ${health.join('; ') || 'nowhere'}.`);
  return out;
}

/** What a job's workers do: the task kinds that are its work, and the tally counts that are what that work brings in or makes, with their words. */
interface JobWork {
  readonly kinds: readonly TaskKind[];
  readonly units: readonly (readonly [keyof Tally, string])[];
}

const JOB_WORK: Record<Job, JobWork> = {
  [Job.None]: { kinds: [BUILDING, SUPPLYING, CARRYING, GATHERING], units: [['felled', 'trees felled'], ['quarried', 'stone quarried'], ['stocked', 'units stocked'], ['delivered', 'units delivered to sites'], ['built', 'buildings finished']] },
  [Job.Forager]: { kinds: [FORAGING], units: [['foragedIn', 'food foraged in']] },
  [Job.Hunter]: { kinds: [HUNTING, FETCHING_KILL], units: [['huntedIn', 'food hunted in']] },
  [Job.Woodcutter]: { kinds: [WORKSHOP], units: [['made', 'firewood made']] },
  [Job.Tailor]: { kinds: [WORKSHOP], units: [['made', 'clothing made']] },
  [Job.Farmer]: { kinds: [SOWING, CUTTING, FETCHING_CROP], units: [['reaped', 'food cut'], ['reapedIn', 'food carried in']] },
  [Job.Spearmaker]: { kinds: [WORKSHOP], units: [['made', 'spears made']] },
};

/** The three ways the levy measurement plays the year. */
const LEVY_WAYS = {
  none: { title: 'as ordered', hut: false, bell: false },
  hut: { title: "the spearmaker's hut, no bell", hut: true, bell: false },
  bell: { title: "the hut and the bell at each night's alarm", hut: true, bell: true },
} as const;
type LevyWay = keyof typeof LEVY_WAYS;

/** The work counts of a run at the start of a tick, before its step. Each counts from the first tick. */
interface Counts {
  /** By site slot + 1, 0 for settlers without a job: the ticks a worker held a task of its job's work. */
  readonly ticks: Float64Array;
  /** By `${slot + 1} ${tally count}`: the units its workers brought in or made. */
  readonly units: Map<string, number>;
  /** By villager: the ticks it held a task of its job's work. */
  readonly byMan: Int32Array;
  readonly tally: Tally;
  /** Man-ticks of levied men, and those of them by day. */
  readonly levy: number;
  readonly levyByDay: number;
}

/** One ringing of the bell that called the levy, and the dawn that dismissed it. */
interface Call {
  readonly alarm: number;
  readonly bell: number;
  readonly men: readonly number[];
  readonly armed: number;
  readonly hutSpears: number;
  dawn: number;
  /** At the dawn, before the bell dismissed it: the levy's own count of spears, the levied men who hold one, and those standing or fighting at the camp. */
  armedAtDawn: number;
  spearsAtDawn: number;
  atCampAtDawn: number;
  hutSpearsAtDawn: number;
  menAtDawn: readonly number[];
}

/** A log that reached the spearmaker's hut: for its building or for a spear. */
interface HutLog {
  readonly tick: number;
  readonly use: 'build' | 'spear';
  readonly from: string;
  /** The tree it was felled from, or -1 when it lay there from the start. */
  readonly tree: number;
}

interface LevyRun {
  readonly sim: Sim;
  readonly seen: ReturnType<typeof observe>;
  readonly counts: Map<number, Counts>;
  readonly dawns: readonly number[];
  readonly hutBuilt: number;
  readonly hutSlot: number;
  readonly calls: readonly Call[];
  /** By dawn tick: the first tick each villager held a task of its job's work from that dawn, or -1. */
  readonly firstWork: Map<number, Int32Array>;
  /** The spears in the spearmaker's huts at the start of each bell tick, the tick after an alarm, and of each dawn. */
  readonly hutSpears: Map<number, number>;
  readonly hutLogs: readonly HutLog[];
  /** Each tree marked for felling, in the order its mark was given, and the order that marked it. */
  readonly chops: Map<number, { readonly tick: number; readonly order: string }>;
}

const spearsInHuts = (sim: Sim) => sim.stores.held[Good.Spear - 1]!.reduce((total, units) => total + units, 0);
const isHut = (sim: Sim, slot: number) => slot >= 0 && sim.orders.sites.kind[slot] === Building.Spearmaker && sim.orders.sites.state[slot] !== SiteState.Free;
const atCampNow = (state: number) => state === VillagerState.Standing || state === VillagerState.Fighting;

function workOf(sim: Sim, id: number): JobWork | null {
  const task = sim.villagers.task[id]!;
  if (task === NO_TASK) return null;
  const work = JOB_WORK[jobOf(sim, id)];
  return work.kinds.includes(TASK_KINDS[task - 1]!) ? work : null;
}

/** The stockpile around a tile, as the box of the stockpile tiles joined to it side by side, or the bare tile. */
function placeOf(sim: Sim, tile: number): string {
  const { size } = sim.map;
  const { claims } = sim.orders;
  if (claims[tile] !== Claim.Stockpile) return `the ground at (${tile % size}, ${Math.floor(tile / size)})`;
  const seen = new Set([tile]);
  const queue = [tile];
  let [x0, y0, x1, y1] = [size, size, 0, 0];
  while (queue.length > 0) {
    const t = queue.pop()!;
    const [x, y] = [t % size, Math.floor(t / size)];
    [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
    for (const next of [t - 1, t + 1, t - size, t + size]) {
      if (next < 0 || next >= claims.length || seen.has(next) || claims[next] !== Claim.Stockpile) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return `the stockpile (${x0}, ${y0}) to (${x1}, ${y1})`;
}

/**
 * Wraps every task kind's work and the gathering kind's refresh for one run, to see each log from its tree to the
 * spearmaker's hut and to credit what each worker brings in or makes to its workplace. Logs on a tile are told
 * apart first in, first out, and a log off a stockpile or a carrier's hands comes from the felled tree nearest it.
 */
function probe(log: () => readonly string[]) {
  const units = new Map<string, number>();
  const lying = new Map<number, number[]>();
  const carried = new Int32Array(VILLAGER_ROWS).fill(-1);
  const carriedFrom: string[] = [];
  const handled = new Uint8Array(VILLAGER_ROWS);
  let lastCarried = new Uint8Array(VILLAGER_ROWS);
  const felled: number[] = [];
  const marks: { readonly tile: number; readonly tick: number }[] = [];
  const hutLogs: HutLog[] = [];
  const restore: (() => void)[] = [];
  const lay = (tile: number, tree: number) => (lying.get(tile) ?? lying.set(tile, []).get(tile)!).push(tree);
  const pick = (sim: Sim, tile: number) => {
    const tree = lying.get(tile)?.shift();
    if (tree !== undefined) return tree;
    const { size } = sim.map;
    let best = -1;
    let bestDistance = 4.5 ** 2;
    for (const t of felled) {
      const distance = ((t % size) - (tile % size)) ** 2 + (Math.floor(t / size) - Math.floor(tile / size)) ** 2;
      if (distance <= bestDistance) [best, bestDistance] = [t, distance];
    }
    return best;
  };
  for (const kind of TASK_KINDS) {
    const mutable = kind as { work: TaskKind['work']; refresh: TaskKind['refresh'] };
    const { work, refresh } = mutable;
    restore.push(() => Object.assign(mutable, { work, refresh }));
    mutable.work = (sim, id) => {
      const v = sim.villagers;
      const slot = v.workplace[id]!;
      const job = JOB_WORK[jobOf(sim, id)];
      const [held, from, to, store] = [v.carried[id]!, v.taskTile[id]!, v.destination[id]!, v.toStore[id]!];
      const before = job.units.map(([count]) => sim.tally[count]);
      const fell = sim.tally.felled;
      const done = work(sim, id);
      job.units.forEach(([count], i) => {
        const gained = sim.tally[count] - before[i]!;
        if (gained !== 0) units.set(`${slot + 1} ${count}`, (units.get(`${slot + 1} ${count}`) ?? 0) + gained);
      });
      if (sim.tally.felled > fell) felled.push(from);
      if (held === Good.None && v.carried[id] === Good.Log) {
        carried[id] = pick(sim, from);
        carriedFrom[id] = placeOf(sim, from);
      } else if (held === Good.Log && v.carried[id] !== Good.Log) {
        handled[id] = 1;
        const use = kind === SUPPLYING && isHut(sim, sim.orders.siteOf[to]!) ? 'build' : kind === WORKSHOP && isHut(sim, store) ? 'spear' : null;
        if (use) hutLogs.push({ tick: sim.tick, use, from: carriedFrom[id]!, tree: carried[id]! });
        else if (kind === CARRYING) lay(to, carried[id]!);
      }
      return done;
    };
    if (kind !== GATHERING) continue;
    mutable.refresh = (sim, tile) => {
      if (sim.orders.claims[tile] === Claim.Chop && sim.map.trees[tile] === 1 && !marks.some((m) => m.tile === tile)) marks.push({ tile, tick: sim.tick });
      refresh(sim, tile);
    };
  }
  /** After each step: a log put down outside a task's work, as at a call to the levy, lies where its carrier stands. */
  const after = (sim: Sim) => {
    const v = sim.villagers;
    for (let id = 0; id < v.count; id++) if (lastCarried[id] === Good.Log && v.carried[id] !== Good.Log && handled[id] === 0) lay(tileAt(sim.map, v.x[id]!, v.y[id]!), carried[id]!);
    handled.fill(0);
    lastCarried = v.carried.slice();
  };
  /** Gives each marked tree the order that marked it: the orders of a tick took their trees in the log's order. */
  const chops = () => {
    const out = new Map<number, { tick: number; order: string }>();
    const lines = log();
    let i = 0;
    while (i < marks.length) {
      const tick = marks[i]!.tick;
      const prefix = `${when(tick)} `;
      for (const line of lines) {
        const trees = line.startsWith(prefix) ? Number(/chop (\d+) trees/.exec(line)?.[1] ?? 0) : 0;
        const order = line.slice(prefix.length, line.indexOf(': ', prefix.length));
        for (let n = 0; n < trees && i < marks.length && marks[i]!.tick === tick; n++) out.set(marks[i++]!.tile, { tick, order });
      }
      for (; i < marks.length && marks[i]!.tick === tick; i++) out.set(marks[i]!.tile, { tick, order: `an order at ${when(tick)} the log does not count` });
    }
    return out;
  };
  return { units, hutLogs, after, chops, restore: () => restore.forEach((r) => r()) };
}

/**
 * Plays the year one of the levy's ways. With the bell, it rings before the step after each alarm and again before
 * the step of the next dawn. With `standFrom`, the dawn of a measured day, it also rings before that dawn's step, or
 * the levy stands on from the night before, and is dismissed at the next dawn. `marks` are further ticks to count at.
 */
function playLevy(way: LevyWay, { standFrom = -1, until = yearsEnd(1), marks = [] as readonly number[] } = {}): LevyRun {
  const { hut, bell } = LEVY_WAYS[way];
  const seen = observe();
  const counts = new Map<number, Counts>();
  const marked = new Set([...marks, until]);
  const dawns: number[] = [];
  const firstWork = new Map<number, Int32Array>();
  const hutSpears = new Map<number, number>();
  const calls: Call[] = [];
  const ticks = new Float64Array(MAX_SITES + 1);
  const byMan = new Int32Array(VILLAGER_ROWS);
  let first: Int32Array | null = null;
  let levy = 0;
  let levyByDay = 0;
  let hutBuilt = -1;
  let hutSlot = -1;
  let log: readonly string[] = [];
  const probed = probe(() => log);
  const ring = (sim: Sim) => applyCommand(sim, { kind: 'ringBell' });
  const watch = (sim: Sim) => {
    seen.watch(sim);
    probed.after(sim);
    const tick = sim.tick - 1;
    const v = sim.villagers;
    for (let id = 0; id < v.count; id++) {
      if (v.state[id] === VillagerState.Dead) continue;
      if (v.leave[id] === Leave.Levy) {
        levy++;
        if (!isNight(tick)) levyByDay++;
      }
      if (!workOf(sim, id)) continue;
      ticks[v.workplace[id]! + 1]! += 1;
      byMan[id]! += 1;
      if (first && first[id]! < 0) first[id] = tick;
    }
    const { sites } = sim.orders;
    for (let slot = 0; slot < sites.used && hutSlot < 0; slot++) if (isHut(sim, slot)) hutSlot = slot;
    if (hutBuilt < 0 && hutSlot >= 0 && sites.state[hutSlot] === SiteState.Built) hutBuilt = tick;
    const dawn = isDawn(sim.tick);
    if (dawn) {
      dawns.push(sim.tick);
      first = new Int32Array(VILLAGER_ROWS).fill(-1);
      firstWork.set(sim.tick, first);
    }
    const alarmed = sim.monsters.alarmAt === tick;
    if (dawn || (isNight(sim.tick) && !isNight(tick)) || marked.has(sim.tick) || (bell && alarmed)) {
      counts.set(sim.tick, { ticks: ticks.slice(), units: new Map(probed.units), byMan: byMan.slice(), tally: { ...sim.tally }, levy, levyByDay });
    }
    if (alarmed || dawn) hutSpears.set(sim.tick, spearsInHuts(sim));
    if (!bell && standFrom < 0) return;
    const levied = () => Array.from({ length: v.count }, (_, id) => id).filter((id) => v.leave[id] === Leave.Levy && v.state[id] !== VillagerState.Dead);
    const call = (alarm: number) => {
      ring(sim);
      calls.push({ alarm, bell: sim.tick, men: levied(), armed: sim.levy.armed, hutSpears: spearsInHuts(sim), dawn: -1, armedAtDawn: 0, spearsAtDawn: 0, atCampAtDawn: 0, hutSpearsAtDawn: 0, menAtDawn: [] });
    };
    if (sim.tick === standFrom) {
      if (!sim.levy.stands) call(-1);
    } else if (dawn && sim.levy.stands) {
      const last = calls.at(-1)!;
      const men = levied();
      Object.assign(last, {
        dawn: sim.tick, armedAtDawn: sim.levy.armed, spearsAtDawn: men.filter((id) => v.weapon[id] === Good.Spear).length, atCampAtDawn: men.filter((id) => atCampNow(v.state[id]!)).length, hutSpearsAtDawn: spearsInHuts(sim), menAtDawn: men,
      });
      ring(sim);
    } else if (bell && alarmed && !sim.levy.stands) call(tick);
  };
  const extra = hut ? [{ at: AUTUMN_MORNING, label: "spearmaker's hut", give: placeHut }] : [];
  let sim: Sim;
  try {
    const run = play({ hour: 8, ticks: until, farmsFrom: 2, watch, extra, log: true });
    sim = run.sim;
    log = run.log;
  } finally {
    probed.restore();
  }
  return { sim, seen, counts, dawns, hutBuilt, hutSlot, calls, firstWork, hutSpears, hutLogs: probed.hutLogs, chops: probed.chops() };
}

const hours = (ticks: number) => ((ticks * 24) / TICKS_PER_DAY).toFixed(1);
const minutes = (ticks: number) => Math.round((ticks * MINUTES_PER_DAY) / TICKS_PER_DAY);
const named = (sim: Sim, id: number) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!);
const nightOf = (run: LevyRun, dusk: number) => run.seen.nights.find((n) => n.dusk === dusk);
/** The first tick of the night after a tick of the day. */
const duskAfter = (tick: number) => {
  let t = tick;
  while (!isNight(t)) t++;
  return t;
};

/** How a stray ended, with the blow that killed it. */
function strayEnd(sim: Sim, stray: Stray, night: Night): string {
  if (stray.killed) {
    const blow = night.blows.find((b) => b.onShambler && b.shambler === stray.row && b.healthAfter === 0 && b.tick === stray.fell);
    const by = blow ? `${named(sim, blow.villager)}, ${blow.levied ? 'levied' : 'not levied'}, with ${blow.spear ? 'a spear' : 'fists'}` : 'a blow the night did not record';
    return `killed at ${when(stray.fell)}, ${stray.fellAt.toFixed(1)} tiles from the center, by ${by}`;
  }
  if (stray.turned >= 0 && stray.fell >= 0) return `turned back at ${when(stray.turned)}, fell in the daylight at ${when(stray.fell)}`;
  if (stray.turned >= 0) return `turned back at ${when(stray.turned)}, out at the run's end`;
  return "out at the run's end";
}

function killsOf(night: Night): string {
  const kills = night.blows.filter((b) => b.onShambler && b.healthAfter === 0);
  if (kills.length === 0) return '0';
  const spear = kills.filter((b) => b.levied && b.spear).length;
  const fists = kills.filter((b) => b.levied && !b.spear).length;
  return `${kills.length}: ${spear} by levied men with a spear, ${fists} by levied men with fists, ${kills.length - spear - fists} by others`;
}

function woundsOf(sim: Sim, night: Night): string {
  const struck = new Map<number, number>();
  for (const b of night.blows) if (!b.onShambler) struck.set(b.villager, Math.min(struck.get(b.villager) ?? VILLAGER_HEALTH, b.healthAfter));
  return [...struck].map(([id, health]) => `${named(sim, id)} to ${health}`).join(', ') || 'none';
}

function nightsTable(runs: Record<LevyWay, LevyRun>): string[] {
  const nights = runs.bell.seen.nights.filter((n) => strayOf(runs.bell.seen.strays, n).length > 0);
  const rows: (string | number)[][] = [];
  for (const each of nights) {
    for (const way of Object.keys(LEVY_WAYS) as LevyWay[]) {
      const run = runs[way];
      const night = nightOf(run, each.dusk);
      if (!night) continue;
      const strays = strayOf(run.seen.strays, night);
      const alarm = strays.find((s) => s.alarm >= 0)?.alarm ?? -1;
      const call = run.calls.find((c) => c.alarm >= night.dusk && c.alarm < (night.dawn >= 0 ? night.dawn : Infinity));
      const spearsInHut = (tick: number) => (LEVY_WAYS[way].hut ? (run.hutSpears.get(tick) ?? '-') : '-');
      const killed = night.deaths.filter((d) => d.cause === Cause.Shambler);
      rows.push([
        `day ${night.day} ${night.season}`,
        LEVY_WAYS[way].title,
        alarm >= 0 ? at(alarm) : 'none',
        call ? at(call.bell) : '-',
        call ? call.men.length : '-',
        call ? `${call.armed} / ${call.armedAtDawn} (${call.spearsAtDawn} levied men hold one)` : '-',
        `${alarm >= 0 ? spearsInHut(alarm + 1) : '-'} / ${night.dawn >= 0 ? spearsInHut(night.dawn) : '-'}`,
        call ? `${call.atCampAtDawn} of ${call.menAtDawn.length}` : '-',
        killsOf(night),
        woundsOf(run.sim, night),
        killed.map((d) => named(run.sim, d.id)).join(', ') || 'none',
        deathWords(night),
        strays.map((s) => strayEnd(run.sim, s, night)).join('; '),
      ]);
    }
  }
  return table(
    ['night', 'way', 'alarm', 'bell', 'men called', 'spears held at the bell / at the dawn', 'spears in the huts at the bell / at the dawn', 'levied men at the camp at the dawn', 'shamblers killed', 'wounded, to health', 'killed by a shambler', 'deaths, dusk to dawn', 'how the stray ended'],
    rows,
  );
}

/** Every workplace slot that stands at `tick` in either run, and 0 for the settlers without a job, as `Counts` indexes them. */
function workplacesAt(runs: readonly Sim[]): number[] {
  const slots = new Set<number>([0]);
  for (const sim of runs) {
    const { sites } = sim.orders;
    for (let slot = 0; slot < sites.used; slot++) if (sites.state[slot] === SiteState.Built && BUILDINGS[sites.kind[slot] as Building].places > 0) slots.add(slot + 1);
  }
  return [...slots].sort((a, b) => a - b);
}

const placeName = (sim: Sim, index: number) => (index === 0 ? 'settlers without a job' : `${BUILDINGS[sim.orders.sites.kind[index - 1] as Building].name} ${index - 1}`);
const jobAtIndex = (sim: Sim, index: number) => (index === 0 ? Job.None : BUILDINGS[sim.orders.sites.kind[index - 1] as Building].job);

function unitsIn(sim: Sim, index: number, from: Counts, to: Counts): Map<string, number> {
  const out = new Map<string, number>();
  for (const [count, word] of JOB_WORK[jobAtIndex(sim, index)].units) out.set(word, (to.units.get(`${index} ${count}`) ?? 0) - (from.units.get(`${index} ${count}`) ?? 0));
  return out;
}

const unitWords = (units: Map<string, number>) => [...units].filter(([, n]) => n !== 0).map(([word, n]) => `${n} ${word}`).join(', ') || '0';

/**
 * The measured days: each day from the first dawn after the spearmaker's hut stands in the run with the hut and no
 * bell to the year's end. A day runs from its dawn to the next dawn, or to the year's end on the last day.
 */
function measuredDays(run: LevyRun): { readonly dawn: number; readonly end: number }[] {
  const end = yearsEnd(1);
  return run.dawns.filter((dawn) => dawn > run.hutBuilt && dawn < end).map((dawn) => ({ dawn, end: run.dawns.find((d) => d > dawn) ?? end }));
}

function dayReport(hut: LevyRun, day: { readonly dawn: number; readonly end: number }): { lines: string[]; ticksLost: number; units: Map<string, number> } {
  const stood = playLevy('hut', { standFrom: day.dawn, until: day.end, marks: [day.end] });
  const [a0, a1] = [stood.counts.get(day.dawn)!, stood.counts.get(day.end)!];
  const [b0, b1] = [hut.counts.get(day.dawn)!, hut.counts.get(day.end)!];
  const sims = [hut.sim, stood.sim];
  let ticksLost = 0;
  const lost = new Map<string, number>();
  const rows = workplacesAt(sims).map((index) => {
    const without = b1.ticks[index]! - b0.ticks[index]!;
    const withLevy = a1.ticks[index]! - a0.ticks[index]!;
    ticksLost += without - withLevy;
    const ub = unitsIn(hut.sim, index, b0, b1);
    const ua = unitsIn(stood.sim, index, a0, a1);
    const diff = new Map([...ub].map(([word, n]) => [word, n - (ua.get(word) ?? 0)]));
    for (const [word, n] of diff) lost.set(word, (lost.get(word) ?? 0) + n);
    return [placeName(stood.sim, index), without, withLevy, without - withLevy, unitWords(ub), unitWords(ua), unitWords(diff)];
  });
  const call = stood.calls.find((c) => c.bell === day.dawn);
  const delta = (c0: Counts, c1: Counts, count: keyof Tally) => c1.tally[count] - c0.tally[count];
  const lines = [
    `### Day ${dayIndexAt(day.dawn) + 1}, ${seasonAt(day.dawn)}: ${at(day.dawn)} to ${at(day.end)}`,
    '',
    `The bell at the dawn called ${call!.men.length} men (${call!.men.map((id) => named(stood.sim, id)).join(', ') || 'none'}), ${call!.armed} of them with a spear, with ${call!.hutSpears} spears in the huts. ` +
      `Levied man-hours that day: ${hours(a1.levy - a0.levy)}, ${hours(a1.levyByDay - a0.levyByDay)} of them by day. ${call!.dawn >= 0 ? `At the next dawn ${call!.atCampAtDawn} of ${call!.menAtDawn.length} levied men stood at the camp, ${call!.spearsAtDawn} with a spear.` : 'The year ended with the levy standing.'}`,
    '',
    ...table(['workplace', 'worker ticks, no bell', 'levy standing all day', 'lost', 'units, no bell', 'levy standing all day', 'lost'], rows),
    '',
    `Across the day, the levy standing all day against no bell: deaths ${delta(a0, a1, 'died')} and ${delta(b0, b1, 'died')}, shamblers killed ${delta(a0, a1, 'shamblersKilled')} and ${delta(b0, b1, 'shamblersKilled')}, ` +
      `meals ${delta(a0, a1, 'meals')} and ${delta(b0, b1, 'meals')}, missed ${delta(a0, a1, 'missed')} and ${delta(b0, b1, 'missed')}, cold nights ${delta(a0, a1, 'coldNights')} and ${delta(b0, b1, 'coldNights')}.`,
    '',
  ];
  return { lines, ticksLost, units: lost };
}

/** The levied men's work between the bell and the dawn and on the day after, against the same men in the run without the bell. */
function playedTable(bell: LevyRun, hut: LevyRun): string[] {
  const rows = bell.calls.filter((c) => c.dawn >= 0).map((c) => {
    const dusk = duskAfter(c.dawn);
    const sum = (run: LevyRun, from: number, to: number) => {
      const [c0, c1] = [run.counts.get(from), run.counts.get(to)];
      return c0 && c1 ? (from === c.bell ? c.men : c.menAtDawn).reduce((total, id) => total + c1.byMan[id]! - c0.byMan[id]!, 0) : '-';
    };
    const late = (run: LevyRun) => {
      const first = run.firstWork.get(c.dawn);
      if (!first) return '-';
      const started = c.menAtDawn.filter((id) => first[id]! >= 0 && first[id]! < dusk).map((id) => first[id]! - c.dawn);
      const mean = started.length ? minutes(started.reduce((a, b) => a + b, 0) / started.length) : '-';
      return `${mean} (${started.length ? minutes(Math.max(...started)) : '-'}), ${c.menAtDawn.length - started.length} never by dusk`;
    };
    return [at(c.bell), at(c.dawn), c.men.length, c.menAtDawn.length, sum(bell, c.bell, c.dawn), sum(hut, c.bell, c.dawn), sum(bell, c.dawn, dusk), sum(hut, c.dawn, dusk), late(bell), late(hut)];
  });
  return table(
    ['bell', 'dismissed at the dawn', 'men called', 'alive at the dawn', 'worker ticks of the men called, bell to dawn, with the bell', 'without', 'of the men alive at the dawn, dawn to dusk, with the bell', 'without', "minutes from the dawn to each one's first work, mean (latest), with the bell", 'without'],
    rows,
  );
}

function logsReport(runs: readonly LevyRun[], ways: readonly LevyWay[]): string[] {
  const out: string[] = [];
  const keyed = runs.map((run) => run.hutLogs.map((l) => `${l.use} ${l.from} ${l.tree}`).join('\n'));
  runs.forEach((run, i) => {
    const { size } = run.sim.map;
    const tree = (t: number) => (t < 0 ? 'none: it lay there from the start' : `(${t % size}, ${Math.floor(t / size)})`);
    const order = (t: number) => (t < 0 ? '-' : (run.chops.get(t)?.order ?? 'no order: never marked'));
    const groups = new Map<string, { use: string; from: string; order: string; trees: number[]; ticks: number[] }>();
    for (const l of run.hutLogs) {
      const key = `${l.use}|${l.from}|${order(l.tree)}`;
      const group = groups.get(key) ?? groups.set(key, { use: l.use, from: l.from, order: order(l.tree), trees: [], ticks: [] }).get(key)!;
      group.trees.push(l.tree);
      group.ticks.push(l.tick);
    }
    out.push(
      `${LEVY_WAYS[ways[i]!].title}: the hut in slot ${run.hutSlot}, finished ${run.hutBuilt >= 0 ? at(run.hutBuilt) : 'never'}, took ${run.hutLogs.length} logs, ` +
        `${run.hutLogs.filter((l) => l.use === 'build').length} to build it and ${run.hutLogs.filter((l) => l.use === 'spear').length} for spears.`,
      '',
      ...table(
        ['for', 'logs', 'taken from', 'felled from the trees', 'marked by the order', 'reached the hut'],
        [...groups.values()].map((g) => [g.use === 'build' ? 'its building' : 'spears', g.trees.length, g.from, [...new Set(g.trees)].map(tree).join(', '), g.order, g.ticks.map(when).join(', ')]),
      ),
      '',
    );
  });
  out.push(keyed[0] === keyed[1] ? 'The bell changes none of it: the same logs, from the same places and trees, in both runs.' : 'The bell changes where the logs come from: the two tables differ.');
  return out;
}

function yearTable(runs: Record<LevyWay, LevyRun>): string[] {
  return table(
    ['way', 'starved', 'froze', 'old age', 'killed by a shambler', 'settlers wounded at least once', 'shamblers killed', 'by levied men', 'spears made', 'spears in the huts / in hand at the end', 'firewood made', "levy's man-hours, all / by day", 'living at the end'],
    (Object.keys(LEVY_WAYS) as LevyWay[]).map((way) => {
      const { sim, seen, counts } = runs[way];
      const t = sim.tally;
      const end = counts.get(yearsEnd(1))!;
      const made = (job: Job) => [...end.units].filter(([key]) => key.endsWith(' made') && jobAtIndex(sim, Number(key.split(' ')[0])) === job).reduce((total, [, n]) => total + n, 0);
      const byLevy = seen.nights.flatMap((n) => n.blows).filter((b) => b.onShambler && b.healthAfter === 0 && b.levied).length;
      let inHand = 0;
      for (let id = 0; id < sim.villagers.count; id++) if (sim.villagers.state[id] !== VillagerState.Dead && sim.villagers.weapon[id] === Good.Spear) inHand++;
      return [
        LEVY_WAYS[way].title, t.starved, t.froze, t.oldAge, t.killed, seen.wounded.size, t.shamblersKilled, byLevy, made(Job.Spearmaker), `${spearsInHuts(sim)} / ${inHand}`, made(Job.Woodcutter),
        `${hours(end.levy)} / ${hours(end.levyByDay)}`, sim.living,
      ];
    }),
  );
}

function levyReport(): string[] {
  const bell = playLevy('bell');
  const marks = bell.calls.flatMap((c) => [c.bell, c.dawn]);
  const runs: Record<LevyWay, LevyRun> = { none: playLevy('none', { marks }), hut: playLevy('hut', { marks }), bell };
  const out = [
    `The levy in the first year on seed 7, the first-year orders of stage 6, the farm rule of #67 from year 2, played three ways: ${Object.values(LEVY_WAYS).map((w) => w.title).join('; ')}.`,
    `The hut is ordered at ${when(AUTUMN_MORNING)}, the first morning of autumn, on the anchor the rules accept nearest the camp's stockpile, as \`scripts/spears-year.ts\` orders it. ` +
      'The bell rings before the step after each alarm and again before the step of the next dawn, which dismisses the levy.',
    '',
    '## The nights with a stray',
    '',
    ...nightsTable(runs),
    '',
    '## The work the levy costs',
    '',
    'Each measured day is played twice from the same state, the run with the hut and no bell, in which no man is lost to the levy: once as it is, and once with the bell rung before the step of its dawn and rung again before the step of the next dawn, which dismisses the levy. ' +
      "A workplace's worker ticks are the ticks in which one of its workers held a task of its job's work. Its units are the tally counts its workers' work added: food foraged or hunted into a store, food cut and carried in, firewood, clothing and spears made, and for the settlers without a job trees felled, stone quarried, units stocked and delivered to sites, and buildings finished.",
    "The measured days: each day from the first dawn after the spearmaker's hut stands in the run with the hut and no bell to the year's end. A day runs from its dawn to the next dawn, or to the year's end on the last day.",
    '',
  ];
  const days = measuredDays(runs.hut).map((day) => ({ day, ...dayReport(runs.hut, day) }));
  for (const { lines } of days) out.push(...lines);
  out.push(
    ...table(
      ['day', 'worker ticks lost', 'units lost'],
      days.map(({ day, ticksLost, units }) => [`day ${dayIndexAt(day.dawn) + 1} ${seasonAt(day.dawn)}`, ticksLost, unitWords(units)]),
    ),
    '',
    '### The levy as it plays: the bell at the alarm, dismissed at the dawn',
    '',
    "The levied men's worker ticks from the bell to the dawn, then from the dawn to the next dusk, against the same men in the run with the hut and no bell, which plays the same year until the first bell.",
    '',
    ...playedTable(bell, runs.hut),
    '',
    "## Where the spearmaker's hut's logs come from",
    '',
    ...logsReport([runs.hut, bell], ['hut', 'bell']),
    '',
    '## The year',
    '',
    ...yearTable(runs),
  );
  return out;
}

const seen = observe();
const sim = game(seen.watch);

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ nights: seen.nights.map((n) => ({ ...n, camp: [...n.camp] })), strays: seen.strays }, null, 1));
} else if (LEVY) {
  console.log(levyReport().join('\n'));
} else {
  const orders = campFood === null ? 'the first-year orders of stage 6, the farm rule of #67 from year 2' : `no orders and ${campFood} food at the camp`;
  const { nights, strays } = seen;
  console.log(`The strays of the first year on seed 7, ${orders}. ${sim.living} living ${sim.over ? `when the settlement died out at ${when(sim.tick)}` : "at the year's end"}.`);
  console.log(`Nights drawn from day 4: ${nights.filter(({ drawn }) => drawn > 0).length} of ${nights.filter(({ day }) => day >= 4).length} bring a stray, ${nights.reduce((sum, { drawn }) => sum + drawn, 0)} strays drawn, ${strays.length} came out.`);
  console.log('');
  console.log(strayTable(sim, strays).join('\n'));
  console.log(['', '## The nights with a stray', '', ...nights.filter((n) => strayOf(strays, n).length > 0).flatMap((n) => nightReport(sim, strays, n))].join('\n'));
  const t = sim.tally;
  console.log(
    [
      '## The year',
      '',
      ...table(
        ['starved', 'froze', 'old age', 'killed by a shambler', 'settlers wounded at least once', 'shamblers killed by fists', 'living at the end'],
        [[t.starved, t.froze, t.oldAge, t.killed, seen.wounded.size, t.shamblersKilled, sim.living]],
      ),
    ].join('\n'),
  );
  if (process.argv.includes('--house')) console.log(['', ...houseReport(sim, seen)].join('\n'));
}
