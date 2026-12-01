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
// `--levy` prints the levy instead, and takes no `--food`. It plays the first two years the ways `LEVY_WAYS` states: no
// levy; the bell at each alarm, dismissed at the next dawn; that bell and a spearmaker's hut on the first morning of
// autumn with its own trees and its exemption; and that hut without them. It prints the deaths, wounds, living and spears
// of each way and year, then for each way every night with a stray: where it came out, the alarm, when it reached the
// levy's ground and the camp, the levy's men, spears and gathering, whom it attacked, the wounds, the deaths, the fight
// and how the stray ended. For each year it prints the deaths by cause, the wounds, the levy's man-hours in all and by
// workplace, the work not done in them, the spears made, taken, fallen and carried back, the camp's food and firewood
// for the levy, the work done, and the living. For the hut it prints where each of its logs came from.
import { ageAt } from '../src/sim/aging';
import { BUILDINGS, Building, Job } from '../src/sim/buildings';
import { TICKS_PER_DAY, TICKS_PER_SECOND, dayIndexAt, seasonAt } from '../src/sim/calendar';
import { LEVY_GROUND, VILLAGER_HEALTH } from '../src/sim/combat';
import { isDawn, isNight } from '../src/sim/daylight';
import { GATHERING, LOGS_PER_TREE, STONE_PER_ROCK } from '../src/sim/gathering';
import { Good } from '../src/sim/goods';
import { NO_HOME } from '../src/sim/households';
import { MonsterState, SHAMBLER_STEP, type Side, campSide, straysOn } from '../src/sim/monsters';
import { generateMap } from '../src/sim/mapgen';
import { Sex, nameOf } from '../src/sim/names';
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
import { SiteState, SiteSwitch, switchedOn } from '../src/sim/orders';
import { CAMP_STORE, fireOf } from '../src/sim/stores';
import { SUPPLYING } from '../src/sim/supplying';
import { TASK_KINDS, type TaskKind } from '../src/sim/tasks';
import { WORKSHOP } from '../src/sim/workshops';
import { chopNearest, nearestAnchor, quarryNearest } from './firewood-years';
import { play, table, when, yearsEnd } from './settlement-years';
import { AUTUMN_MORNING, HUT_TREES, placeHut } from './spears-year';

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
  [VillagerState.Marching]: 'marching in the levy',
  [VillagerState.Standing]: 'standing in the levy',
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

/** Every order a way of the levy measurement adds to the first-year orders of stage 6 and the farm rule of #67, as a player gives it. */
interface LevyWayRule {
  readonly title: string;
  readonly rule: string;
  readonly bell: boolean;
  readonly hut: boolean;
  /** Whether the spearmaker's hut is exempted from the levy at the first tick it stands. */
  readonly exempt: boolean;
  /** Whether the trees nearest the camp center are marked for the hut's logs and spears with the hut. */
  readonly trees: boolean;
}

const BELL_RULE =
  "The bell rings once the step of a night's alarm ends, before the next step, and rings again before the step of the next dawn, which dismisses the levy. " +
  'It is never rung at any other tick.';
const HUT_RULE =
  `At ${when(AUTUMN_MORNING)}, the first morning of autumn, a spearmaker's hut is placed on the anchor the rules accept nearest the middle of the camp's stockpile, as \`scripts/spears-year.ts\` places it. ` +
  'Its place is filled as `fillPlaces` fills it when the hut stands.';

const LEVY_WAYS = {
  none: { title: 'no levy', rule: 'The bell is never rung. No spearmaker\'s hut.', bell: false, hut: false, exempt: false, trees: false },
  fists: { title: 'the bell at each alarm', rule: `${BELL_RULE} No spearmaker's hut, so the men fight with fists.`, bell: true, hut: false, exempt: false, trees: false },
  spears: {
    title: 'the bell and spears',
    rule:
      `${BELL_RULE} ${HUT_RULE} At the same minute, chop orders mark the ${HUT_TREES} trees nearest the camp center for its 6 logs and 12 spears, as \`scripts/spears-year.ts\` marks them. ` +
      'At the first tick the hut stands, it is exempted from the levy. No other building is exempt.',
    bell: true,
    hut: true,
    exempt: true,
    trees: true,
  },
  bare: {
    title: 'the bell and spears, no exemption, no chop orders',
    rule: `${BELL_RULE} ${HUT_RULE} No building is exempt and no tree is marked for the hut, so its spearmaker is levied and its logs come off the stockpiles of the year's own chop orders.`,
    bell: true,
    hut: true,
    exempt: false,
    trees: false,
  },
} as const satisfies Record<string, LevyWayRule>;
type LevyWay = keyof typeof LEVY_WAYS;
const WAYS = Object.keys(LEVY_WAYS) as LevyWay[];
const YEAR_ENDS = [yearsEnd(1), yearsEnd(2)] as const;
const yearOf = (tick: number) => (tick < YEAR_ENDS[0] ? 0 : 1);

/** The work counts at the end of a year. */
interface Counts {
  /** By `${slot + 1} ${tally count}`, 0 for settlers without a job: the units its workers brought in or made. */
  readonly units: Map<string, number>;
  readonly tally: Tally;
  readonly living: number;
  readonly hutSpears: number;
  readonly groundSpears: number;
  /** The living, by name, age and job. */
  readonly people: string;
}

/** What one year of one way counts, tick by tick. */
interface LevyYear {
  /** Levied man-ticks, those of them by day, and by the workplace index of each man, slot + 1 or 0 without a job. */
  levy: number;
  levyByDay: number;
  readonly byPlace: Map<number, number>;
  /** Ticks of the night in which a settler not levied held a task of its job's work: what a man at home does by night. */
  nightWork: number;
  /** Shamblers' blows on settlers, those by day, and the settlers they struck. */
  blows: number;
  blowsByDay: number;
  readonly wounded: Set<number>;
  /** Meals levied men ate from the camp's store, and those they missed there. */
  campMeals: number;
  campMissed: number;
  /** Levied men whose night was never judged at the camp by the dawn that dismissed them: a meal and a night with no house and no fire. */
  unjudged: number;
  /** Nights the camp's fire burnt for levied men alone, the firewood it took, and nights levied men shared it with the camp's sleepers. */
  levyFires: number;
  levyFirewood: number;
  sharedFires: number;
  /** Spears levied men took from a hut, and those that fell to the ground with a man who held one. */
  taken: number;
  dropped: number;
}

const emptyYear = (): LevyYear => ({
  levy: 0, levyByDay: 0, byPlace: new Map(), nightWork: 0, blows: 0, blowsByDay: 0, wounded: new Set(), campMeals: 0, campMissed: 0, unjudged: 0, levyFires: 0, levyFirewood: 0, sharedFires: 0, taken: 0, dropped: 0,
});

/** One ringing of the bell that called the levy, and the dawn that dismissed it. */
interface Call {
  readonly alarm: number;
  readonly bell: number;
  readonly men: readonly number[];
  readonly armed: number;
  /** The first tick every living levied man stood or fought at the camp, or -1. */
  assembled: number;
  dawn: number;
  armedAtDawn: number;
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
  readonly way: LevyWay;
  readonly sim: Sim;
  /** When nobody lived any more, or null. The counts of a year it did not reach are those of that moment. */
  readonly over: string | null;
  readonly seen: ReturnType<typeof observe>;
  /** At the end of each year, by `YEAR_ENDS`. */
  readonly counts: readonly Counts[];
  readonly years: readonly LevyYear[];
  readonly calls: readonly Call[];
  readonly hutBuilt: number;
  readonly hutSlot: number;
  /** Each villager who held the hut's place, with the tick it first held it. */
  readonly spearmakers: Map<number, number>;
  /** By stray: the first tick it hunted within `LEVY_GROUND` of the camp center. */
  readonly onGround: Map<Stray, number>;
  readonly hutLogs: readonly HutLog[];
  /** Each tree marked for felling, in the order its mark was given, and the order that marked it. */
  readonly chops: Map<number, { readonly tick: number; readonly order: string }>;
}

const spearsInHuts = (sim: Sim) => sim.stores.held[Good.Spear - 1]!.reduce((total, units) => total + units, 0);
const isHut = (sim: Sim, slot: number) => slot >= 0 && sim.orders.sites.kind[slot] === Building.Spearmaker && sim.orders.sites.state[slot] !== SiteState.Free;
const atCampNow = (state: number) => state === VillagerState.Standing || state === VillagerState.Fighting;
const sleepsAtCamp = (state: number) => state === VillagerState.Settling || state === VillagerState.Fighting || state === VillagerState.Fleeing;

function peopleOf(sim: Sim): string {
  const v = sim.villagers;
  const out: string[] = [];
  for (let id = 0; id < v.count; id++) {
    if (v.state[id] === VillagerState.Dead) continue;
    const slot = v.workplace[id]!;
    out.push(`${who(sim, id, sim.tick)}, ${v.child[id] ? 'a child' : slot < 0 ? 'no job' : BUILDINGS[sim.orders.sites.kind[slot] as Building].name}`);
  }
  return out.join('; ') || 'nobody';
}

function spearsOnGround(sim: Sim): number {
  let units = 0;
  for (let tile = 0; tile < sim.map.stackGood.length; tile++) if (sim.map.stackGood[tile] === Good.Spear) units += sim.map.stackSize[tile]!;
  return units;
}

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

/** Plays the two years one of the levy's ways, and counts each year of it tick by tick. */
function playLevy(way: LevyWay): LevyRun {
  const rule: LevyWayRule = LEVY_WAYS[way];
  const seen = observe();
  const counts: Counts[] = [];
  const years = YEAR_ENDS.map(emptyYear);
  const calls: Call[] = [];
  const spearmakers = new Map<number, number>();
  const onGround = new Map<Stray, number>();
  let hutBuilt = -1;
  let hutSlot = -1;
  let log: readonly string[] = [];
  let last: { readonly state: Uint8Array; readonly judged: Uint8Array; readonly missed: Uint8Array; readonly weapon: Uint8Array } | null = null;
  /** The men the bell dismissed before this step, the step of a dawn. */
  let dismissed: readonly number[] = [];
  /** The night now: the year of its dusk, the settlers not levied and the levied men judged at the camp, and the camp's fire. */
  let night = { year: 0, sleepers: 0, levied: 0, firewood: -1 };
  const closeNight = () => {
    const year = years[night.year]!;
    if (night.firewood >= 0 && night.levied > 0 && night.sleepers === 0) {
      year.levyFires++;
      year.levyFirewood += night.firewood;
    } else if (night.firewood >= 0 && night.levied > 0) year.sharedFires++;
  };
  const probed = probe(() => log);
  const levied = (sim: Sim) => Array.from({ length: sim.villagers.count }, (_, id) => id).filter((id) => sim.villagers.leave[id] === Leave.Levy && sim.villagers.state[id] !== VillagerState.Dead);
  const ring = (sim: Sim) => applyCommand(sim, { kind: 'ringBell' });
  const countNow = (sim: Sim): Counts => ({ units: new Map(probed.units), tally: { ...sim.tally }, living: sim.living, hutSpears: spearsInHuts(sim), groundSpears: spearsOnGround(sim), people: peopleOf(sim) });
  const watch = (sim: Sim) => {
    seen.watch(sim);
    probed.after(sim);
    const tick = sim.tick - 1;
    const year = years[yearOf(tick)]!;
    const dark = isNight(tick);
    const { villagers: v, monsters } = sim;
    if (monsters.duskAt === tick) night = { year: yearOf(tick), sleepers: 0, levied: 0, firewood: -1 };
    for (let row = 0; row < monsters.used; row++) {
      const target = monsters.target[row]!;
      if (monsters.blowAt[row] === tick && target >= 0) {
        year.blows++;
        if (!dark) year.blowsByDay++;
        year.wounded.add(target);
      }
    }
    for (const stray of seen.strays) {
      if (stray.fell >= 0 || onGround.has(stray) || !hunting(monsters.state[stray.row]!)) continue;
      const { size } = sim.map;
      const [cx, cy] = [(sim.flow.goal % size) + 0.5, Math.floor(sim.flow.goal / size) + 0.5];
      if (Math.hypot(monsters.x[stray.row]! - cx, monsters.y[stray.row]! - cy) <= LEVY_GROUND) onGround.set(stray, tick);
    }
    for (let id = 0; id < v.count; id++) {
      if (v.state[id] === VillagerState.Dead) {
        if (last && last.state[id] !== VillagerState.Dead && last.weapon[id] === Good.Spear) year.dropped++;
        continue;
      }
      const inLevy = v.leave[id] === Leave.Levy;
      if (inLevy) {
        year.levy++;
        if (!dark) year.levyByDay++;
        year.byPlace.set(v.workplace[id]! + 1, (year.byPlace.get(v.workplace[id]! + 1) ?? 0) + 1);
      } else if (dark && workOf(sim, id)) year.nightWork++;
      if (hutSlot >= 0 && v.workplace[id] === hutSlot && !spearmakers.has(id)) spearmakers.set(id, tick);
      if (!last) continue;
      if (last.weapon[id] !== Good.Spear && v.weapon[id] === Good.Spear) year.taken++;
      if (last.judged[id] === 0 && v.judged[id] === 1) {
        if (inLevy) {
          night.levied++;
          if (v.missedMeals[id]! > last.missed[id]!) year.campMissed++;
          else year.campMeals++;
        } else if (sleepsAtCamp(v.state[id]!)) night.sleepers++;
      }
      if (dismissed.includes(id) && v.missedMeals[id]! < last.missed[id]!) year.campMeals++;
    }
    if (night.firewood < 0 && sim.stores.burning[CAMP_STORE] === 1) night.firewood = fireOf(sim.orders, CAMP_STORE);
    const { sites } = sim.orders;
    for (let slot = 0; slot < sites.used && hutSlot < 0; slot++) if (isHut(sim, slot)) hutSlot = slot;
    if (hutBuilt < 0 && hutSlot >= 0 && sites.state[hutSlot] === SiteState.Built) {
      hutBuilt = tick;
      for (let id = 0; id < v.count; id++) if (v.workplace[id] === hutSlot) spearmakers.set(id, tick);
      if (rule.exempt) {
        applyCommand(sim, { kind: 'setSwitch', slot: hutSlot, switch: SiteSwitch.Exempt, on: true });
        if (!switchedOn(sim.orders, hutSlot, SiteSwitch.Exempt)) throw new Error(`the exemption was refused at ${sim.tick}`);
      }
    }
    const end = YEAR_ENDS.indexOf(sim.tick as (typeof YEAR_ENDS)[number]);
    if (end >= 0) counts[end] = countNow(sim);
    const dawn = isDawn(sim.tick);
    if (dawn) closeNight();
    dismissed = [];
    if (rule.bell) {
      if (dawn && sim.levy.stands) {
        const men = levied(sim);
        Object.assign(calls.at(-1)!, { dawn: sim.tick, armedAtDawn: sim.levy.armed });
        years[yearOf(sim.tick)]!.unjudged += men.filter((id) => v.judged[id] === 0).length;
        dismissed = men;
        ring(sim);
      } else if (monsters.alarmAt === tick && !sim.levy.stands) {
        ring(sim);
        calls.push({ alarm: tick, bell: sim.tick, men: levied(sim), armed: sim.levy.armed, assembled: -1, dawn: -1, armedAtDawn: 0 });
      }
      const call = calls.at(-1);
      if (sim.levy.stands && call && call.assembled < 0) {
        const men = levied(sim);
        if (men.length > 0 && men.every((id) => atCampNow(v.state[id]!))) call.assembled = sim.tick;
      }
    }
    last = { state: v.state.slice(), judged: v.judged.slice(), missed: v.missedMeals.slice(), weapon: v.weapon.slice() };
  };
  const extra = rule.hut ? [{ at: AUTUMN_MORNING, label: "spearmaker's hut", give: (sim: Sim) => [...placeHut(sim), ...(rule.trees ? chopNearest(HUT_TREES)(sim) : [])] }] : [];
  let sim: Sim;
  try {
    const run = play({ hour: 8, ticks: YEAR_ENDS[1], farmsFrom: 2, watch, extra, log: true });
    sim = run.sim;
    log = run.log;
  } finally {
    probed.restore();
  }
  if (night.firewood >= 0) closeNight();
  for (let i = 0; i < YEAR_ENDS.length; i++) counts[i] ??= countNow(sim);
  return { way, sim, over: sim.over ? when(sim.tick) : null, seen, counts, years, calls, hutBuilt, hutSlot, spearmakers, onGround, hutLogs: probed.hutLogs, chops: probed.chops() };
}

const hours = (ticks: number) => ((ticks * 24) / TICKS_PER_DAY).toFixed(1);
const named = (sim: Sim, id: number) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!);
const clockOf = (tick: number) => when(tick).split(' ')[2]!;
const nightName = (night: Night) => `${when(night.dusk).split(' ').slice(0, 2).join(' ')} ${night.season.toLowerCase()}`;

/** How a stray ended, with the blow that killed it. */
function strayEnd(sim: Sim, stray: Stray, night: Night): string {
  if (stray.killed) {
    const blow = night.blows.find((b) => b.onShambler && b.shambler === stray.row && b.healthAfter === 0 && b.tick === stray.fell);
    const by = blow ? `${named(sim, blow.villager)}, ${blow.levied ? 'levied' : 'not levied'}, with ${blow.spear ? 'a spear' : 'fists'}` : 'a blow the night did not record';
    return `killed at ${when(stray.fell)}, ${stray.fellAt.toFixed(1)} tiles from the center, by ${by}`;
  }
  if (stray.turned >= 0 && stray.fell >= 0) return `turned back at ${clockOf(stray.turned)}, fell in the daylight at ${clockOf(stray.fell)}`;
  if (stray.turned >= 0) return `turned back at ${clockOf(stray.turned)}, out at the run's end`;
  return "out at the run's end";
}

function killsOf(night: Night): string {
  const kills = night.blows.filter((b) => b.onShambler && b.healthAfter === 0);
  if (kills.length === 0) return '0';
  const spear = kills.filter((b) => b.spear).length;
  const levy = kills.filter((b) => b.levied).length;
  return `${kills.length}: ${levy} by levied men, ${spear} with a spear`;
}

function woundsOf(sim: Sim, night: Night): string {
  const struck = new Map<number, number>();
  for (const b of night.blows) if (!b.onShambler) struck.set(b.villager, Math.min(struck.get(b.villager) ?? VILLAGER_HEALTH, b.healthAfter));
  return [...struck].map(([id, health]) => `${named(sim, id)} to ${health}`).join(', ') || 'none';
}

function attackedOf(sim: Sim, night: Night): string {
  const seen = new Set<number>();
  const out: string[] = [];
  for (const a of night.attacks) {
    if (seen.has(a.victim)) continue;
    seen.add(a.victim);
    out.push(`${named(sim, a.victim)} (${DOING_WORDS[a.doing]})`);
  }
  return out.join(', ') || 'nobody';
}

/** The night's fight: the blows from the first to the last, how long that takes at 1×, and how long after the alarm it starts. */
function fightOf(night: Night, alarm: number): string {
  if (night.blows.length === 0) return 'none';
  const first = night.blows[0]!.tick;
  const lastBlow = night.blows.at(-1)!.tick;
  const after = alarm >= 0 ? `, ${seconds(first - alarm)} s after the alarm` : '';
  return `${night.blows.length} blows (${night.blows.filter((b) => !b.onShambler).length} by shamblers), ${clockOf(first)} to ${clockOf(lastBlow)}: ${seconds(lastBlow - first)} s at 1×${after}`;
}

function nightsTable(run: LevyRun): string[] {
  const { sim, seen } = run;
  const { size } = sim.map;
  const rows: (string | number)[][] = [];
  for (const night of seen.nights) {
    const strays = strayOf(seen.strays, night);
    if (strays.length === 0) continue;
    const alarm = strays.find((s) => s.alarm >= 0)?.alarm ?? -1;
    const dawn = night.dawn >= 0 ? night.dawn : YEAR_ENDS[1];
    const call = run.calls.find((c) => c.alarm >= night.dusk && c.alarm < dawn);
    const reach = (s: Stray) => {
      const ground = run.onGround.get(s);
      const camp = s.arrived >= 0 ? `at the camp ${clockOf(s.arrived)}` : `would reach the camp ${clockOf(s.wouldArrive)}`;
      return `${ground !== undefined ? `on the ground ${clockOf(ground)}` : 'never on the ground'}, ${camp}`;
    };
    const levy = call
      ? `bell ${clockOf(call.bell)}, ${call.men.length} men, ${call.armed} / ${call.armedAtDawn} spears at the bell / dawn, ${call.assembled >= 0 ? `all at the camp ${clockOf(call.assembled)}` : 'never all at the camp'}`
      : '-';
    rows.push([
      nightName(night),
      strays.map((s) => `${SIDE_WORDS[s.side]}, (${s.tile % size}, ${Math.floor(s.tile / size)}), ${s.distance.toFixed(1)} tiles`).join('; '),
      alarm >= 0 ? `${alarm} (${clockOf(alarm)})` : 'none',
      strays.map(reach).join('; '),
      alarm >= 0 ? `${seconds(Math.min(...strays.map((s) => (s.arrived >= 0 ? s.arrived : s.wouldArrive))) - alarm)} s / ${seconds(dawn - alarm)} s` : '-',
      levy,
      attackedOf(sim, night),
      woundsOf(sim, night),
      night.deaths.map((d) => `${named(sim, d.id)}, ${CAUSE_WORDS[d.cause]}`).join('; ') || 'none',
      killsOf(night),
      fightOf(night, alarm),
      strays.map((s) => strayEnd(sim, s, night)).join('; '),
    ]);
  }
  return table(
    ['night', 'stray: side, tile, distance', 'alarm', 'the stray on the levy\'s ground / at the camp', 'alarm to the camp / to the dawn, at 1×', 'the levy', 'attacked (doing on the tick before)', 'wounded, to health', 'died, dusk to dawn', 'shamblers killed', 'the fight', 'how the stray ended'],
    rows,
  );
}

const placeName = (sim: Sim, index: number) => (index === 0 ? 'without a job' : `${BUILDINGS[sim.orders.sites.kind[index - 1] as Building].name} ${index - 1}`);
const jobAtIndex = (sim: Sim, index: number) => (index === 0 ? Job.None : BUILDINGS[sim.orders.sites.kind[index - 1] as Building].job);

/** The units of work done from one count to the next, by the words of `JOB_WORK`, over every workplace. */
function unitsBetween(sim: Sim, from: Counts | null, to: Counts): Map<string, number> {
  const out = new Map<string, number>();
  for (const [key, n] of to.units) {
    const index = Number(key.split(' ')[0]);
    const count = key.slice(key.indexOf(' ') + 1);
    const word = JOB_WORK[jobAtIndex(sim, index)].units.find(([c]) => c === count)?.[1] ?? count;
    out.set(word, (out.get(word) ?? 0) + n - (from?.units.get(key) ?? 0));
  }
  return out;
}

const unitWords = (units: Map<string, number>) => [...units].filter(([, n]) => n !== 0).map(([word, n]) => `${n} ${word}`).join(', ') || '0';

function spearsMade(sim: Sim, from: Counts | null, to: Counts): number {
  let made = 0;
  for (const [key, n] of to.units) if (key.endsWith(' made') && jobAtIndex(sim, Number(key.split(' ')[0])) === Job.Spearmaker) made += n - (from?.units.get(key) ?? 0);
  return made;
}

function yearTable(run: LevyRun): string[] {
  const { sim } = run;
  const columns = YEAR_ENDS.map((_, i) => {
    const y = run.years[i]!;
    const from = i === 0 ? null : run.counts[i - 1]!;
    const to = run.counts[i]!;
    const t0 = from?.tally;
    const delta = (count: keyof Tally) => to.tally[count] - (t0 ? t0[count] : 0);
    const made = spearsMade(sim, from, to);
    const carriedBack = to.hutSpears - (from?.hutSpears ?? 0) - made + y.taken;
    const byPlace = [...y.byPlace].sort(([a], [b]) => a - b).map(([index, ticks]) => `${placeName(sim, index)} ${hours(ticks)}`).join(', ') || '-';
    const lost = y.levyByDay === 0 && y.nightWork === 0
      ? '0: the levy stood only by night, and no settler at home held a task of its work by night'
      : `by day ${hours(y.levyByDay)} levied man-hours; settlers at home held a task of their work in ${y.nightWork} night ticks`;
    return [
      delta('starved'), delta('froze'), delta('oldAge'), delta('killed'),
      `${y.wounded.size} settlers, ${y.blows} blows${y.blowsByDay ? `, ${y.blowsByDay} of them by day` : ', none by day'}`,
      to.living,
      `${hours(y.levy)}, ${hours(y.levyByDay)} of them by day`,
      byPlace,
      lost,
      made,
      `${y.taken} / ${y.dropped} / ${carriedBack}`,
      `${to.hutSpears} / ${to.groundSpears}`,
      `${y.campMeals} food, ${y.campMissed} meals missed there; ${y.unjudged} levied men never judged at the camp by the dawn`,
      `${y.levyFirewood} firewood on ${y.levyFires} nights for the levy alone; ${y.sharedFires} nights shared with the camp's sleepers`,
      unitWords(unitsBetween(sim, from, to)),
      to.people,
    ];
  });
  const labels = [
    'starved', 'froze', 'old age', 'killed by a shambler', 'wounded: settlers struck, shamblers\' blows', 'living at the year\'s end', "levy's man-hours", "levy's man-hours by the man's workplace",
    'work not done in those hours', 'spears made', 'spears taken from the huts / fallen with a dead man / carried back to a hut', 'spears in the huts / on the ground at the end', "the camp's food to the levy", "the camp's firewood to the levy", 'units of work done in the year, every workplace', "the living at the year's end",
  ];
  return table(['', 'year 1', 'year 2'], labels.map((label, i) => [label, ...columns.map((c) => c[i]!)]));
}

function logsReport(run: LevyRun): string[] {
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
  return [
    `The hut took ${run.hutLogs.length} logs, ${run.hutLogs.filter((l) => l.use === 'build').length} to build it and ${run.hutLogs.filter((l) => l.use === 'spear').length} for spears.`,
    '',
    ...table(
      ['for', 'logs', 'taken from', 'felled from the trees', 'marked by the order', 'reached the hut'],
      [...groups.values()].map((g) => [g.use === 'build' ? 'its building' : 'spears', g.trees.length, g.from, [...new Set(g.trees)].map(tree).join(', '), g.order, g.ticks.map(when).join(', ')]),
    ),
  ];
}

function summaryTable(runs: Record<LevyWay, LevyRun>): string[] {
  const rows = WAYS.flatMap((way) =>
    YEAR_ENDS.map((_, i) => {
      const run = runs[way];
      const from = i === 0 ? null : run.counts[i - 1]!;
      const to = run.counts[i]!;
      const delta = (count: keyof Tally) => to.tally[count] - (from ? from.tally[count] : 0);
      const y = run.years[i]!;
      return [LEVY_WAYS[way].title, i + 1, delta('starved'), delta('froze'), delta('oldAge'), delta('killed'), y.wounded.size, to.living, hours(y.levy), hours(y.levyByDay), spearsMade(run.sim, from, to), delta('shamblersKilled')];
    }),
  );
  return table(['way', 'year', 'starved', 'froze', 'old age', 'killed by a shambler', 'settlers wounded', "living at the year's end", "levy's man-hours", 'by day', 'spears made', 'shamblers killed'], rows);
}

function levyReport(): string[] {
  const runs = Object.fromEntries(WAYS.map((way) => [way, playLevy(way)])) as Record<LevyWay, LevyRun>;
  const out = [
    'The levy in the first two years on seed 7: the first-year orders of stage 6, the farm rule of #67 from year 2, and the rule `settle` from year 2, played four ways. Each way adds only the orders it states.',
    '',
    ...WAYS.map((way, i) => `${i + 1}. **${LEVY_WAYS[way].title}.** ${LEVY_WAYS[way].rule}`),
    '',
    '## The two years, every way',
    '',
    ...summaryTable(runs),
  ];
  for (const way of WAYS) {
    const run = runs[way];
    out.push('', `## ${LEVY_WAYS[way].title}`, '', run.over ? `Nobody lived from ${run.over}.` : `${run.sim.living} living at the end of year 2.`, '');
    if (LEVY_WAYS[way].hut) {
      const makers = [...run.spearmakers].map(([id, tick]) => `${named(run.sim, id)} (${run.sim.villagers.sex[id] === Sex.Man ? 'a man' : 'a woman'}) from ${when(tick)}`).join(', ') || 'nobody';
      out.push(`The hut stood in slot ${run.hutSlot} at ${run.hutBuilt >= 0 ? when(run.hutBuilt) : 'never'}${LEVY_WAYS[way].exempt ? ', exempt from that tick' : ''}. Its spearmakers: ${makers}.`, '');
    }
    out.push('### The nights with a stray', '', ...nightsTable(run), '', '### The years', '', ...yearTable(run));
    if (LEVY_WAYS[way].hut) out.push('', "### Where the hut's logs came from", '', ...logsReport(run));
  }
  return out;
}


if (LEVY) {
  console.log(levyReport().join('\n'));
} else {
  const seen = observe();
  const sim = game(seen.watch);
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ nights: seen.nights.map((n) => ({ ...n, camp: [...n.camp] })), strays: seen.strays }, null, 1));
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
}
