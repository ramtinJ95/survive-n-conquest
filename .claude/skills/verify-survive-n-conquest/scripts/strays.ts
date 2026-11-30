// The `strays` scenario's game played in src/sim, so the scenario can check the page against the rules.
// Run from the checkout root: bun .claude/skills/verify-survive-n-conquest/scripts/strays.ts <food> '<stops>'
// It plays seed 7 with <food> food at the camp, as the page's `?seed=7&food=<food>` opens it, and gives at 08:00 on
// day 1 the orders the page gives then: those of `bun scripts/firewood-years.ts near-houses-at-minutes` but the
// woodshed, #30's hut, barn, and lodge, the stockpile, and four houses. The stops are [{ "day": 7, "time": "19:13" },
// ...] in the order the scenario reaches them. It prints JSON: the minute each house was finished and the household
// that lives in it at the dusk of day 7; the first night's stray, its tick and minute out, its tile and side, the
// night's alarm, its turn at dawn, and its fall; and at the first tick of each stop's minute the shambler's state,
// health, and place in tiles, whether it stands on a tile whose next step is the camp's, the place of the settler
// nearest it, the living settlers that stand on the map within the camp's ground, and every settler's health.
import { Building } from '../../../../src/sim/buildings';
import { MINUTES_PER_DAY, OPENING_MINUTE, TICKS_PER_DAY, dateAt } from '../../../../src/sim/calendar';
import { CAMP_GROUND } from '../../../../src/sim/combat';
import { generateMap } from '../../../../src/sim/mapgen';
import { MonsterState } from '../../../../src/sim/monsters';
import { SiteState } from '../../../../src/sim/orders';
import { SETTLERS, applyCommand, createSim, step } from '../../../../src/sim/sim';
import { VillagerState } from '../../../../src/sim/villagerState';
import { SIDE_WORDS } from '../../../../src/ui/news';
import { PLANS, ordersOf } from '../../../../scripts/firewood-years';

const food = Number(process.argv[2]);
const stops: { day: number; time: string }[] = JSON.parse(process.argv[3] ?? '[]');
const minuteOf = (tick: number) => {
  const { day, minuteOfDay } = dateAt(tick);
  return (day - 1) * MINUTES_PER_DAY + minuteOfDay;
};
const clock = (minutes: number) => `day ${Math.floor(minutes / MINUTES_PER_DAY) + 1} ${String(Math.floor((minutes % MINUTES_PER_DAY) / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const tickAt = ({ day, time }: { day: number; time: string }) => {
  const [hours, minutes] = time.split(':').map(Number);
  return Math.ceil((((day - 1) * MINUTES_PER_DAY + hours! * 60 + minutes! - OPENING_MINUTE) * TICKS_PER_DAY) / MINUTES_PER_DAY);
};

const sim = createSim(generateMap(7), { ...SETTLERS, campFood: food });
const orders = ordersOf(PLANS['near-houses-at-minutes']!).filter((order) => !order.label.startsWith('woodshed'));
const late = orders.filter((order) => !order.when.ready(sim)).map(({ label }) => label);
if (late.length > 0) throw new Error(`orders not given at 08:00 on day 1: ${late.join(', ')}`);
for (const order of orders) for (const command of order.give(sim)) applyCommand(sim, command);

const { size } = sim.map;
const { monsters, villagers, households } = sim;
const campX = (sim.flow.goal % size) + 0.5;
const campY = Math.floor(sim.flow.goal / size) + 0.5;
const at = (tick: number) => ({ tick, minute: clock(minuteOf(tick)) });
const duskOfDay7 = tickAt({ day: 7, time: '19:12' });
const houses: { slot: number; finished: string; household?: number }[] = [];
let stray: Record<string, unknown> | null = null;
const read: Record<string, unknown>[] = [];
let row = -1;
let next = 0;
const last = tickAt(stops.at(-1) ?? { day: 1, time: '08:00' });
while (sim.tick <= last && !sim.over) {
  if (sim.tick === duskOfDay7) for (const house of houses) house.household = Array.from(households.home.subarray(0, households.count)).indexOf(house.slot);
  while (next < stops.length && tickAt(stops[next]!) === sim.tick) {
    const living = row >= 0 && monsters.state[row] !== MonsterState.Gone;
    let nearest = -1;
    const atCamp: number[] = [];
    for (let id = 0; id < villagers.count; id++) {
      const state = villagers.state[id];
      if (state === VillagerState.Dead) continue;
      if (state !== VillagerState.Inside && Math.hypot(villagers.x[id]! - campX, villagers.y[id]! - campY) <= CAMP_GROUND) atCamp.push(id);
      if (!living) continue;
      const distance = Math.hypot(villagers.x[id]! - monsters.x[row]!, villagers.y[id]! - monsters.y[row]!);
      if (nearest < 0 || distance < Math.hypot(villagers.x[nearest]! - monsters.x[row]!, villagers.y[nearest]! - monsters.y[row]!)) nearest = id;
    }
    read.push({
      stop: stops[next],
      ...at(sim.tick),
      state: living ? Object.entries(MonsterState).find(([, value]) => value === monsters.state[row])![0] : 'Gone',
      health: living ? monsters.health[row] : 0,
      x: living ? monsters.x[row] : null,
      y: living ? monsters.y[row] : null,
      besideCamp: living && sim.flow.next[Math.floor(monsters.y[row]!) * size + Math.floor(monsters.x[row]!)] === sim.flow.goal,
      settler: nearest < 0 ? null : { id: nearest, x: villagers.x[nearest], y: villagers.y[nearest], state: villagers.state[nearest] },
      atCamp,
      inside: Array.from(villagers.state.subarray(0, villagers.count)).filter((state) => state === VillagerState.Inside).length,
      settlerHealth: Array.from(villagers.health.subarray(0, villagers.count)),
      speed: sim.speed,
    });
    next += 1;
  }
  const before = monsters.state.slice(0, Math.max(monsters.used, 1));
  const alarmBefore = monsters.alarmAt;
  step(sim);
  const tick = sim.tick - 1;
  const { sites } = sim.orders;
  for (let slot = 0; slot < sites.used; slot++) {
    if (sites.kind[slot] === Building.House && sites.state[slot] === SiteState.Built && !houses.some((house) => house.slot === slot)) houses.push({ slot, finished: at(tick).minute });
  }
  if (row < 0 && monsters.used > 0) {
    row = 0;
    const home = monsters.home[row]!;
    stray = { row, out: at(tick), tile: [home % size, Math.floor(home / size)], camp: [sim.flow.goal % size, Math.floor(sim.flow.goal / size)] };
  }
  if (stray && monsters.alarmAt !== alarmBefore && !stray.alarm) stray.alarm = { ...at(tick), side: SIDE_WORDS[monsters.alarmSide] };
  if (stray && before[row] !== MonsterState.Attacking && monsters.state[row] === MonsterState.Attacking && !stray.attacked) stray.attacked = at(tick);
  if (stray && before[row] === MonsterState.Walking && monsters.state[row] === MonsterState.TurningBack) stray.turned = at(tick);
  if (stray && before[row] !== MonsterState.Gone && monsters.state[row] === MonsterState.Gone && !stray.fell) {
    stray.fell = { ...at(tick), x: monsters.x[row], y: monsters.y[row] };
  }
}
console.log(JSON.stringify({ houses, households: households.count, living: sim.living, killed: sim.tally.killed, stray, stops: read }));
