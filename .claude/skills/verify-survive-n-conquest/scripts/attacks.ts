// The `attacks` scenario's game played in src/sim, so the scenario can check the page against the rules.
// Run from the checkout root: bun .claude/skills/verify-survive-n-conquest/scripts/attacks.ts '<settlers>' <food> '<stops>'
// It plays seed 7 with the `settlers` setting, <food> food at the camp, and no orders, as the page's
// `?seed=7&food=<food>&settlers=<settlers>` opens it. The stops are [{ "day": 8, "time": "01:00" }, ...] in the order
// the scenario reaches them. It prints JSON: the camp's center and the radius of its disc; each stray's minute out and
// its fall, at the camp at night or in daylight; each minute the camp woke and went back to sleep; each blow on a
// settler with its health after; each death with its name, cause, and age; each dawn's heals; and at the first tick of
// each stop's minute every living shambler's state, health, place, and target, and every settler's name, state, health,
// age, place, and distance from the camp's center.
import { ageAt } from '../../../../src/sim/aging';
import { MINUTES_PER_DAY, OPENING_MINUTE, TICKS_PER_DAY, dateAt } from '../../../../src/sim/calendar';
import { CAMP_RADIUS } from '../../../../src/sim/camp';
import { isNight } from '../../../../src/sim/daylight';
import { generateMap } from '../../../../src/sim/mapgen';
import { MonsterState } from '../../../../src/sim/monsters';
import { type Sex, nameOf } from '../../../../src/sim/names';
import { createSim, parseSettlers, populationFor, step } from '../../../../src/sim/sim';
import { Cause, VillagerState } from '../../../../src/sim/villagerState';

const [settlers, food, stopsText] = process.argv.slice(2);
const stated = parseSettlers(settlers ?? null);
if (!stated) throw new Error(`the settlers setting "${settlers}" does not parse`);
const stops: { day: number; time: string }[] = JSON.parse(stopsText ?? '[]');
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
const stateName = (table: Record<string, number>, value: number) => Object.entries(table).find(([, v]) => v === value)![0];

const sim = createSim(generateMap(7), populationFor(null, food ?? null, null, stated));
const { size } = sim.map;
const { monsters, villagers } = sim;
const name = (id: number) => nameOf(villagers.sex[id] as Sex, villagers.name[id]!);
const camp = { x: (sim.flow.goal % size) + 0.5, y: Math.floor(sim.flow.goal / size) + 0.5, radius: CAMP_RADIUS };
const strays: Record<string, unknown>[] = [];
const woke: { tick: number; minute: string; awake: boolean }[] = [];
const blows: Record<string, unknown>[] = [];
const deaths: Record<string, unknown>[] = [];
const heals: Record<string, unknown>[] = [];
const read: Record<string, unknown>[] = [];
let next = 0;
let awake = false;
const last = tickAt(stops.at(-1) ?? { day: 9, time: '05:00' });
while (sim.tick <= last && !sim.over) {
  while (next < stops.length && tickAt(stops[next]!) === sim.tick) {
    const shamblers = [];
    for (let row = 0; row < monsters.used; row++) {
      if (monsters.state[row] === MonsterState.Gone) continue;
      shamblers.push({ row, state: stateName(MonsterState, monsters.state[row]!), health: monsters.health[row], x: monsters.x[row], y: monsters.y[row], target: monsters.target[row] });
    }
    const people = Array.from({ length: villagers.count }, (_, id) => ({
      id,
      name: name(id),
      state: stateName(VillagerState, villagers.state[id]!),
      health: villagers.health[id],
      age: Math.floor(ageAt(villagers, id, sim.tick)),
      x: villagers.x[id],
      y: villagers.y[id],
      fromCamp: Math.hypot(villagers.x[id]! - camp.x, villagers.y[id]! - camp.y),
    }));
    read.push({ stop: stops[next], ...at(sim.tick), awake: monsters.campAwake, shamblers, settlers: people });
    next += 1;
  }
  const before = { states: monsters.state.slice(0, monsters.used + 2), health: villagers.health.slice(0, villagers.count), alive: villagers.state.slice(0, villagers.count) };
  const where = { x: monsters.x.slice(0, monsters.used + 2), y: monsters.y.slice(0, monsters.used + 2) };
  const night = isNight(sim.tick);
  step(sim);
  const tick = sim.tick - 1;
  for (let row = 0; row < monsters.used; row++) {
    const was = before.states[row] ?? MonsterState.Gone;
    if (was === MonsterState.Gone && monsters.state[row] !== MonsterState.Gone) strays.push({ row, out: at(tick), x: monsters.x[row], y: monsters.y[row] });
    if (was !== MonsterState.Gone && monsters.state[row] === MonsterState.Gone) {
      const stray = strays.findLast((entry) => entry.row === row && !entry.fell)!;
      stray.fell = { ...at(tick), x: where.x[row], y: where.y[row], atNight: night, killed: was === MonsterState.Attacking || was === MonsterState.Walking };
    }
  }
  if (monsters.campAwake !== awake) {
    awake = monsters.campAwake;
    woke.push({ ...at(tick), awake });
  }
  for (let id = 0; id < villagers.count; id++) {
    const was = before.health[id] ?? villagers.health[id]!;
    const now = villagers.health[id]!;
    if (now < was) blows.push({ ...at(tick), id, health: now });
    if (now > was) heals.push({ ...at(tick), id, from: was, to: now });
    if (before.alive[id] !== VillagerState.Dead && villagers.state[id] === VillagerState.Dead) {
      deaths.push({ ...at(tick), id, name: name(id), cause: stateName(Cause, villagers.cause[id]!), age: Math.floor(ageAt(villagers, id, tick)) });
    }
  }
}
console.log(JSON.stringify({ camp, strays, woke, blows, deaths, heals, stops: read }));
