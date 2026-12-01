// The `levy` scenario's game played in src/sim, so the scenario can check the page against the rules.
// Run from the checkout root: bun .claude/skills/verify-survive-n-conquest/scripts/levy.ts <food> '<stops>'
// It plays seed 7 with <food> food at the camp, as the page's `?seed=7&food=<food>` opens it, and gives at 08:00 on
// day 1 the orders `LEVY_ORDERS` names, which the page gives through the toolbar then. The stops are
// [{ "day": 7, "time": "21:12", "act": "bell" }, ...] in the order the scenario reaches them, and a stop's `act` is
// what the page does there before it steps on: `exempt` turns the farm's exemption on, and `bell` rings the bell. It
// prints JSON: each order's outcome, the minute each building stands and who took its places, the first night's
// stray, its tile, its alarm and side, and its fall, at night or in daylight, killed by a blow or by the light; each
// levied man's spear taken, his arrival at the camp, and his blows; and at the first tick of each stop's minute
// whether the levy stands, its men, the spears in the hut, every shambler, and every settler's name, sex, state,
// leave, weapon, task, job, health, and place.
import { ageAt } from '../../../../src/sim/aging';
import { BUILDINGS, Building, Job } from '../../../../src/sim/buildings';
import { MINUTES_PER_DAY, OPENING_MINUTE, TICKS_PER_DAY, dateAt } from '../../../../src/sim/calendar';
import { CAMP_GROUND, LEVY_GROUND } from '../../../../src/sim/combat';
import { isNight } from '../../../../src/sim/daylight';
import { Good } from '../../../../src/sim/goods';
import { jobOf } from '../../../../src/sim/jobs';
import { generateMap } from '../../../../src/sim/mapgen';
import { MonsterState } from '../../../../src/sim/monsters';
import { Sex, nameOf } from '../../../../src/sim/names';
import { SiteState, SiteSwitch, type TileArea } from '../../../../src/sim/orders';
import { type Command, SETTLERS, applyCommand, createSim, step } from '../../../../src/sim/sim';
import { ARMING_TASK } from '../../../../src/sim/tasks';
import { Leave, NO_TASK, VillagerState } from '../../../../src/sim/villagerState';
import { SIDE_WORDS } from '../../../../src/ui/news';

const tile = (x: number, y: number): TileArea => ({ x0: x, y0: y, x1: x, y1: y });
/**
 * The page's orders at 08:00 on day 1, in the order it gives them: the `spears` scenario's five Chop clicks, its
 * stockpile, and its spearmaker's hut, its Chop drag of six trees more, and `sowing`'s field with a farm beside it.
 */
export const LEVY_ORDERS: Record<string, Command> = {
  tree1: { kind: 'markArea', order: 'chop', area: tile(137, 129) },
  tree2: { kind: 'markArea', order: 'chop', area: tile(138, 130) },
  tree3: { kind: 'markArea', order: 'chop', area: tile(134, 131) },
  tree4: { kind: 'markArea', order: 'chop', area: tile(135, 134) },
  tree5: { kind: 'markArea', order: 'chop', area: tile(139, 130) },
  stockpile: { kind: 'markArea', order: 'stockpile', area: { x0: 131, y0: 131, x1: 132, y1: 132 } },
  spearmaker: { kind: 'place', building: Building.Spearmaker, x: 136, y: 127 },
  more: { kind: 'markArea', order: 'chop', area: { x0: 138, y0: 129, x1: 142, y1: 133 } },
  field: { kind: 'markArea', order: 'field', area: { x0: 129, y0: 122, x1: 134, y1: 125 } },
  farm: { kind: 'place', building: Building.Farm, x: 133, y: 127 },
};

const food = Number(process.argv[2]);
const stops: { day: number; time: string; act?: 'exempt' | 'bell' }[] = JSON.parse(process.argv[3] ?? '[]');
const minuteOf = (tick: number) => {
  const { day, minuteOfDay } = dateAt(tick);
  return (day - 1) * MINUTES_PER_DAY + minuteOfDay;
};
const clock = (minutes: number) => `day ${Math.floor(minutes / MINUTES_PER_DAY) + 1} ${String(Math.floor((minutes % MINUTES_PER_DAY) / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const tickAt = ({ day, time }: { day: number; time: string }) => {
  const [hours, minutes] = time.split(':').map(Number);
  return Math.ceil((((day - 1) * MINUTES_PER_DAY + hours! * 60 + minutes! - OPENING_MINUTE) * TICKS_PER_DAY) / MINUTES_PER_DAY);
};
const at = (tick: number) => ({ tick, minute: clock(minuteOf(tick)) });
const nameOfState = (table: Record<string, number>, value: number) => Object.entries(table).find(([, v]) => v === value)?.[0] ?? String(value);

const sim = createSim(generateMap(7), { ...SETTLERS, campFood: food });
const outcomes = Object.fromEntries(Object.entries(LEVY_ORDERS).map(([label, command]) => [label, applyCommand(sim, command)]));
const { size } = sim.map;
const { villagers, monsters, stores } = sim;
const slotAt = (x: number, y: number) => sim.orders.siteOf[y * size + x]!;
const slots = { spearmaker: slotAt(136, 127), farm: slotAt(133, 127) };
const camp = { x: (sim.flow.goal % size) + 0.5, y: Math.floor(sim.flow.goal / size) + 0.5 };
const name = (id: number) => nameOf(villagers.sex[id] as Sex, villagers.name[id]!);
const fromCamp = (x: number, y: number) => Math.hypot(x - camp.x, y - camp.y);

const built: Record<string, { minute: string; workers: string[] }> = {};
const strays: Record<string, unknown>[] = [];
let alarm: Record<string, unknown> | null = null;
const levied: Record<number, Record<string, unknown>> = {};
const read: Record<string, unknown>[] = [];
let next = 0;
const last = tickAt(stops.at(-1) ?? { day: 1, time: '08:00' });
while (sim.tick <= last && !sim.over) {
  while (next < stops.length && tickAt(stops[next]!) === sim.tick) {
    const stop = stops[next]!;
    const shamblers = [];
    for (let row = 0; row < monsters.used; row++) {
      if (monsters.state[row] === MonsterState.Gone) continue;
      shamblers.push({ row, state: nameOfState(MonsterState, monsters.state[row]!), health: monsters.health[row], x: monsters.x[row], y: monsters.y[row], fromCamp: fromCamp(monsters.x[row]!, monsters.y[row]!) });
    }
    const people = Array.from({ length: villagers.count }, (_, id) => ({
      id,
      name: name(id),
      sex: villagers.sex[id] === Sex.Man ? 'man' : 'woman',
      age: Math.floor(ageAt(villagers, id, sim.tick)),
      state: nameOfState(VillagerState, villagers.state[id]!),
      levied: villagers.leave[id] === Leave.Levy,
      spear: villagers.weapon[id] === Good.Spear,
      arming: villagers.task[id] === ARMING_TASK,
      task: villagers.task[id] === NO_TASK ? null : villagers.task[id],
      job: nameOfState(Job, jobOf(sim, id)),
      workplace: villagers.workplace[id],
      carried: villagers.carried[id],
      health: villagers.health[id],
      x: villagers.x[id],
      y: villagers.y[id],
      fromCamp: fromCamp(villagers.x[id]!, villagers.y[id]!),
    }));
    read.push({ stop, ...at(sim.tick), levy: { ...sim.levy }, spears: stores.held[Good.Spear - 1]![slots.spearmaker], logs: null, shamblers, settlers: people });
    if (stop.act === 'exempt') applyCommand(sim, { kind: 'setSwitch', slot: slots.farm, switch: SiteSwitch.Exempt, on: true });
    if (stop.act === 'bell') applyCommand(sim, { kind: 'ringBell' });
    next += 1;
  }
  const before = {
    states: monsters.state.slice(0, monsters.used + 2),
    health: monsters.health.slice(0, monsters.used + 2),
    x: monsters.x.slice(0, monsters.used + 2),
    y: monsters.y.slice(0, monsters.used + 2),
    weapon: villagers.weapon.slice(0, villagers.count),
    vstate: villagers.state.slice(0, villagers.count),
    alarmAt: monsters.alarmAt,
  };
  const night = isNight(sim.tick);
  step(sim);
  const tick = sim.tick - 1;
  for (const [label, slot] of Object.entries(slots)) {
    if (!built[label] && sim.orders.sites.state[slot] === SiteState.Built) {
      const workers = [];
      for (let id = 0; id < villagers.count; id++) if (villagers.workplace[id] === slot) workers.push(`${name(id)} (${villagers.sex[id] === Sex.Man ? 'man' : 'woman'})`);
      built[label] = { ...at(tick), workers };
    }
  }
  if (monsters.alarmAt !== before.alarmAt && !alarm) alarm = { ...at(tick), side: SIDE_WORDS[monsters.alarmSide] };
  for (let row = 0; row < monsters.used; row++) {
    const was = before.states[row] ?? MonsterState.Gone;
    if (was === MonsterState.Gone && monsters.state[row] !== MonsterState.Gone) strays.push({ row, out: at(tick), x: monsters.x[row], y: monsters.y[row], fromCamp: fromCamp(monsters.x[row]!, monsters.y[row]!) });
    if (was !== MonsterState.Gone && monsters.state[row] === MonsterState.Gone) {
      const stray = strays.findLast((entry) => entry.row === row && !entry.fell)!;
      stray.fell = { ...at(tick), x: before.x[row], y: before.y[row], fromCamp: fromCamp(before.x[row]!, before.y[row]!), atNight: night, health: before.health[row], struck: was === MonsterState.Attacking || was === MonsterState.Walking };
    }
  }
  for (let id = 0; id < villagers.count; id++) {
    if (villagers.leave[id] === Leave.Levy) {
      const man = (levied[id] ??= { name: name(id), called: at(tick) });
      if (before.weapon[id] !== Good.Spear && villagers.weapon[id] === Good.Spear) man.spear = { ...at(tick), x: villagers.x[id], y: villagers.y[id] };
      if (!man.atCamp && villagers.state[id] === VillagerState.Standing) man.atCamp = at(tick);
      if (before.vstate[id] !== VillagerState.Fighting && villagers.state[id] === VillagerState.Fighting) ((man.fights ??= []) as unknown[]).push(at(tick));
    }
  }
}
const workplaces = Object.fromEntries(Object.entries(slots).map(([label, slot]) => [label, { slot, places: BUILDINGS[sim.orders.sites.kind[slot] as Building].places }]));
console.log(JSON.stringify({ outcomes, camp, campGround: CAMP_GROUND, levyGround: LEVY_GROUND, workplaces, built, alarm, strays, levied, living: sim.living, killed: sim.tally.killed, stops: read }));
