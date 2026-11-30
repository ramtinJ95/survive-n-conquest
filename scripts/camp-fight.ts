// The camp's fight with fists against one shambler, at 8, 6, 3, and 1 adults of 16 or more, played in `src/sim` on the
// open 40 by 40 grass map of `src/sim/combat.test.ts`: `bun scripts/camp-fight.ts`. As in that test the settlers rest at
// their spots 100 ticks into the summer night of day 5, and one shambler comes out walking toward the camp, here
// `FROM` tiles east of the center, beyond its sight, so it walks in and picks its victim among the sleepers itself.
// For each camp it prints every blow from the first, who died when, and the stage 7 brief's estimate beside it.
import { TICKS_PER_DAY, firstTickOf, seasonAt } from '../src/sim/calendar';
import { BLOWS, SIGHT, VILLAGER_HEALTH } from '../src/sim/combat';
import { dawnTick } from '../src/sim/daylight';
import { MonsterState, SHAMBLER_HEALTH } from '../src/sim/monsters';
import { Sex, nameOf } from '../src/sim/names';
import { NO_STRAYS, type Sim, type StartingHousehold, createSim, step } from '../src/sim/sim';
import { mapFrom } from '../src/sim/testMaps';
import { VillagerState } from '../src/sim/villagerState';
import { table } from './settlement-years';

const SIZE = 40;
const FROM = SIGHT + 4;
/** Ticks after the first blow the fight is watched for at most. */
const WATCH = 600;
const man = { sex: Sex.Man, age: 30 };
const woman = { sex: Sex.Woman, age: 28 };
const couple: StartingHousehold = { members: [man, woman] };
const single: StartingHousehold = { members: [man] };

interface Camp {
  readonly adults: number;
  readonly households: readonly StartingHousehold[];
  /** The brief's estimate, or null where it gives none. */
  readonly estimate: string | null;
}

const CAMPS: readonly Camp[] = [
  { adults: 8, households: [couple, couple, couple, couple], estimate: null },
  { adults: 6, households: [couple, couple, couple], estimate: 'the shambler dies at 60; the one attacked is left with 2' },
  { adults: 3, households: [couple, single], estimate: 'the one attacked dies at 80; the shambler dies at 150; the second attacked takes 6' },
  { adults: 1, households: [single], estimate: null },
];

interface Blow {
  readonly tick: number;
  readonly by: string;
  readonly on: string;
  readonly healthAfter: number;
}

const duskOf = (day: number) => {
  const start = firstTickOf(day);
  return start + TICKS_PER_DAY - dawnTick(seasonAt(start));
};

function fight(households: readonly StartingHousehold[]) {
  const villagers = households.reduce((sum, { members }) => sum + members.length, 0);
  const sim: Sim = createSim(mapFrom(Array.from({ length: SIZE }, () => '.'.repeat(SIZE))), {
    villagers, monsters: 0, animals: false, campFood: 1000, settlers: households, strayNight: NO_STRAYS,
  });
  sim.tick = duskOf(4) - 1;
  for (let tick = 0; tick < 100; tick++) step(sim);
  const { monsters } = sim;
  const cx = (sim.flow.goal % SIZE) + 0.5;
  const cy = Math.floor(sim.flow.goal / SIZE) + 0.5;
  const tile = Math.floor(cy) * SIZE + Math.floor(cx + FROM);
  monsters.state[0] = MonsterState.Walking;
  monsters.x[0] = cx + FROM;
  monsters.y[0] = cy;
  monsters.health[0] = SHAMBLER_HEALTH;
  monsters.home[0] = tile;
  monsters.trail[0] = tile;
  monsters.trailLength[0] = 1;
  monsters.used = 1;
  const v = sim.villagers;
  const name = (id: number) => `${nameOf(v.sex[id] as Sex, v.name[id]!)} (${id})`;
  const blows: Blow[] = [];
  const deaths: { tick: number; who: string }[] = [];
  const firstFists = new Map<number, number>();
  let first = -1;
  let shamblerDied = -1;
  let awake = -1;
  while (shamblerDied < 0 && (first < 0 || sim.tick - first < WATCH) && !sim.over && sim.tick < duskOf(5)) {
    const states = v.state.slice(0, v.count);
    step(sim);
    const tick = sim.tick - 1;
    if (awake < 0 && monsters.campAwake) awake = tick;
    const struck = monsters.blowAt[0] === tick;
    const fists: number[] = [];
    for (let id = 0; id < v.count; id++) if (v.blowAt[id] === tick) fists.push(id);
    if (first < 0 && (struck || fists.length > 0)) first = tick;
    const t = tick - first;
    if (struck) blows.push({ tick: t, by: 'shambler', on: name(monsters.target[0]!), healthAfter: v.health[monsters.target[0]!]! });
    for (const id of fists) {
      blows.push({ tick: t, by: name(id), on: 'shambler', healthAfter: monsters.health[0]! });
      if (!firstFists.has(id)) firstFists.set(id, t);
    }
    for (let id = 0; id < v.count; id++) if (v.state[id] === VillagerState.Dead && states[id] !== VillagerState.Dead) deaths.push({ tick: t, who: name(id) });
    if (monsters.state[0] === MonsterState.Gone) {
      shamblerDied = t;
      deaths.push({ tick: t, who: 'shambler' });
    }
  }
  const attacked = [...new Set(blows.filter((b) => b.by === 'shambler').map((b) => b.on))];
  const taken = attacked.map((who) => {
    const id = Number(/\((\d+)\)$/.exec(who)![1]);
    return { who, health: v.health[id]!, dead: v.state[id] === VillagerState.Dead };
  });
  return { sim, blows, deaths, shamblerDied, firstFists, attacked: taken, awakeBefore: awake >= 0 && first >= 0 ? first - awake : -1 };
}

const fistsBy = (blows: Blow[], tick: number) => blows.filter((b) => b.on === 'shambler' && b.tick <= tick).length;

for (const camp of CAMPS) {
  const { blows, deaths, shamblerDied, firstFists, attacked, awakeBefore } = fight(camp.households);
  const adults = `${camp.adults} adult${camp.adults === 1 ? '' : 's'}`;
  console.log(`## ${adults} against one shambler\n`);
  console.log(table(['fight tick', 'struck by', 'struck', 'health after'], blows.map((b) => [b.tick, b.by, b.on, b.healthAfter])).join('\n'));
  console.log('');
  const outcome = [
    `deaths: ${deaths.map((d) => `${d.who} at ${d.tick}`).join(', ') || 'none'}${shamblerDied < 0 ? `; the shambler lives ${WATCH} ticks after the first blow` : ''}`,
    `attacked: ${attacked.map((a) => (a.dead ? `${a.who} killed` : `${a.who} took ${VILLAGER_HEALTH - a.health}, left with ${a.health}`)).join('; ')}`,
  ];
  console.log(table(['', 'measured', "the brief's estimate"], [[adults, outcome.join('. '), camp.estimate ?? 'none: the brief gives no estimate for this camp']]).join('\n'));
  const starts = [...firstFists.values()].sort((x, y) => x - y);
  const fists = blows.filter((b) => b.on === 'shambler');
  const last = fists.length >= SHAMBLER_HEALTH ? `the ${SHAMBLER_HEALTH}th lands at fight tick ${fists[SHAMBLER_HEALTH - 1]!.tick}` : `only ${fists.length} land`;
  const counts = `${fistsBy(blows, 0)}, ${fistsBy(blows, 30)}, and ${fistsBy(blows, 60)} fists landed by fight ticks 0, 30, and 60`;
  const shambler = blows.filter((b) => b.by === 'shambler').map((b) => b.tick).join(', ');
  const why = camp.estimate
    ? [
        `Why it differs: the estimate has all ${camp.adults} adults strike at once at fight ticks 0, 30, and 60, ${camp.adults}, ${2 * camp.adults}, and ${3 * camp.adults} fists.`,
        `Here only the one attacked strikes at 0. The others woke ${awakeBefore} ticks before the first blow and walk from their spots until their reach of ${BLOWS.fists.reach} touches the shambler, so their first blows fall at fight ticks ${starts.join(', ')}:`,
        `${counts}, and ${last}. The shambler's blows fall at ${shambler}, every ${BLOWS.shambler.every} ticks as the estimate has them.`,
      ]
    : [`No estimate to differ from. The adults' first blows fall at fight ticks ${starts.join(', ')}; ${counts}, and ${last}. The shambler's blows fall at ${shambler}.`];
  console.log(`\n${why.join(' ')}\n`);
}
