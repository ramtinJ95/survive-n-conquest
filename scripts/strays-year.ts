// The strays of the first year on seed 7, played in `src/sim` with the first-year orders of stage 6 and the farm rule of
// #67, as `scripts/settlement-years.ts` plays them: `bun scripts/strays-year.ts [--food n] [--house] [--json]`. `--food n` plays
// instead a game given no orders whose camp starts with n food, as the page's `food` setting starts it. For each night with a stray it
// prints where each came out, its tile, its distance from the camp center in a straight line and along its walk to the
// last tile before the camp's, where it stands, and the side of the camp; the tick of the night's alarm; the tick it
// reaches the camp, or would if nothing stopped it, at `SHAMBLER_STEP` along that walk from its dusk; when it turned back
// and fell; and the seconds from the alarm to that arrival at 1×, and from the start of the game to its fall at 8×.
// Then, for each such night, whom the strays attacked, every blow, the wounds at dawn, the deaths, how each stray ended,
// and who slept at the camp; and the year's deaths and wounds. `--house` plays the first night a stray attacked a
// household that slept at the camp twice, as it fell and with that household given a house by an extra order.
import { ageAt } from '../src/sim/aging';
import { BUILDINGS, Building } from '../src/sim/buildings';
import { TICKS_PER_DAY, TICKS_PER_SECOND, dayIndexAt, seasonAt } from '../src/sim/calendar';
import { VILLAGER_HEALTH } from '../src/sim/combat';
import { isDawn } from '../src/sim/daylight';
import { LOGS_PER_TREE, STONE_PER_ROCK } from '../src/sim/gathering';
import { Good } from '../src/sim/goods';
import { NO_HOME } from '../src/sim/households';
import { MonsterState, SHAMBLER_STEP, type Side, campSide, straysOn } from '../src/sim/monsters';
import { generateMap } from '../src/sim/mapgen';
import { type Sex, nameOf } from '../src/sim/names';
import { type Command, SETTLERS, type Sim, applyCommand, createSim, step } from '../src/sim/sim';
import { Cause, VillagerState } from '../src/sim/villagerState';
import { SIDE_WORDS } from '../src/ui/news';
import { chopNearest, nearestAnchor, quarryNearest } from './firewood-years';
import { play, table, when, yearsEnd } from './settlement-years';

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
        night.blows.push({ tick, shambler: row, villager: target, onShambler: false, healthAfter: villagers.health[target]! });
        wounded.add(target);
      }
    }
    for (const stray of strays) if (stray.alarm < 0 && monsters.alarmAt >= stray.out && stray.turned < 0 && monsters.alarmAt === tick) stray.alarm = tick;
    if (open) {
      for (let id = 0; id < villagers.count; id++) {
        const state = villagers.state[id];
        if (villagers.blowAt[id] === tick) night.blows.push({ tick, shambler: villagers.foe[id]!, villager: id, onShambler: true, healthAfter: monsters.health[villagers.foe[id]!]! });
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
