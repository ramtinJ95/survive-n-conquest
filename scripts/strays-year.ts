// The strays of the first year on seed 7, played in `src/sim` with the first-year orders of stage 6 and the farm rule of
// #67, as `scripts/settlement-years.ts` plays them: `bun scripts/strays-year.ts [--food n] [--json]`. `--food n` plays
// instead a game given no orders whose camp starts with n food, as the page's `food` setting starts it. For each night with a stray it
// prints where each came out, its tile, its distance from the camp center in a straight line and along its walk to the
// last tile before the camp's, where it stands, and the side of the camp; the tick of the night's alarm; the tick it
// reaches the camp, or would if nothing stopped it, at `SHAMBLER_STEP` along that walk from its dusk; when it turned back
// and fell; and the seconds from the alarm to that arrival at 1×, and from the start of the game to its fall at 8×.
import { TICKS_PER_SECOND, dayIndexAt, seasonAt } from '../src/sim/calendar';
import { MonsterState, SHAMBLER_STEP, Side, campSide, straysOn } from '../src/sim/monsters';
import { generateMap } from '../src/sim/mapgen';
import { SETTLERS, type Sim, createSim, step } from '../src/sim/sim';
import { play, when, yearsEnd } from './settlement-years';

const SIDE_NAMES: Readonly<Record<Side, string>> = {
  [Side.East]: 'east',
  [Side.NorthEast]: 'north east',
  [Side.North]: 'north',
  [Side.NorthWest]: 'north west',
  [Side.West]: 'west',
  [Side.SouthWest]: 'south west',
  [Side.South]: 'south',
  [Side.SouthEast]: 'south east',
};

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
}

const strays: Stray[] = [];
const nights: { day: number; season: string; drawn: number }[] = [];
let last: Uint8Array | null = null;

const watch = (sim: Sim) => {
  const { monsters, map, flow } = sim;
  const { size } = map;
  const tick = sim.tick - 1;
  if (monsters.duskAt === tick) nights.push({ day: dayIndexAt(tick) + 1, season: seasonAt(tick), drawn: straysOn(sim.seed, dayIndexAt(tick), seasonAt(tick)) });
  const before = last ?? new Uint8Array(monsters.state.length);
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
        wouldArrive: tick + Math.ceil(walk / SHAMBLER_STEP - 1e-9), arrived: -1, alarm: -1, turned: -1, fell: -1, fellAt: -1,
      });
    }
    const stray = strays.findLast((each) => each.row === row && each.fell < 0);
    if (!stray) continue;
    if (stray.arrived < 0 && now === MonsterState.Walking && monsters.x[row] === (stray.end % size) + 0.5 && monsters.y[row] === Math.floor(stray.end / size) + 0.5) stray.arrived = tick;
    if (was === MonsterState.Walking && now === MonsterState.TurningBack) stray.turned = tick;
    if (was !== MonsterState.Gone && now === MonsterState.Gone) {
      stray.fell = tick;
      stray.fellAt = Math.hypot(monsters.x[row]! - ((flow.goal % size) + 0.5), monsters.y[row]! - (Math.floor(flow.goal / size) + 0.5));
    }
  }
  for (const stray of strays) if (stray.alarm < 0 && monsters.alarmAt >= stray.out && stray.turned < 0 && monsters.alarmAt === tick) stray.alarm = tick;
  last = monsters.state.slice();
};

const foodAt = process.argv.indexOf('--food');
const campFood = foodAt < 0 ? null : Number(process.argv[foodAt + 1]);
const sim = (() => {
  if (campFood === null) return play({ hour: 8, ticks: yearsEnd(1), farmsFrom: 2, watch }).sim;
  const game = createSim(generateMap(7), { ...SETTLERS, campFood });
  while (game.tick < yearsEnd(1) && !game.over) {
    step(game);
    watch(game);
  }
  return game;
})();
const seconds = (ticks: number) => (ticks / TICKS_PER_SECOND).toFixed(0);
const at8x = (tick: number) => {
  const real = Math.round(tick / (TICKS_PER_SECOND * 8));
  return `${Math.floor(real / 60)}:${String(real % 60).padStart(2, '0')}`;
};

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ nights, strays }, null, 1));
} else {
  const orders = campFood === null ? 'the first-year orders of stage 6, the farm rule of #67 from year 2' : `no orders and ${campFood} food at the camp`;
  console.log(`The strays of the first year on seed 7, ${orders}. ${sim.living} living ${sim.over ? `when the settlement died out at ${when(sim.tick)}` : "at the year's end"}.`);
  console.log(`Nights drawn from day 4: ${nights.filter(({ drawn }) => drawn > 0).length} of ${nights.filter(({ day }) => day >= 4).length} bring a stray, ${nights.reduce((sum, { drawn }) => sum + drawn, 0)} strays drawn, ${strays.length} came out.`);
  console.log('');
  console.log('| night | out | tile | distance | walk | side | alarm | would reach the camp | turned back | fell | fell, tiles from the camp | alarm to arrival at 1× | fall, from the start at 8× |');
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const stray of strays) {
    const { size } = sim.map;
    const reach = stray.arrived >= 0 ? `${stray.arrived} (${when(stray.arrived)}, reached)` : `${stray.wouldArrive} (${when(stray.wouldArrive)})`;
    const alarm = stray.alarm >= 0 ? `${stray.alarm} (${when(stray.alarm)})` : 'none';
    const warning = stray.alarm >= 0 ? `${seconds((stray.arrived >= 0 ? stray.arrived : stray.wouldArrive) - stray.alarm)} s` : 'no alarm';
    console.log(
      `| day ${dayIndexAt(stray.out) + 1} ${seasonAt(stray.out)} | ${stray.out} (${when(stray.out)}) | (${stray.tile % size}, ${Math.floor(stray.tile / size)}) | ${stray.distance.toFixed(1)} | ${stray.walk.toFixed(1)} | ${SIDE_NAMES[stray.side]} | ${alarm} | ${reach} | ` +
        `${stray.turned >= 0 ? `${stray.turned} (${when(stray.turned)})` : 'no'} | ${stray.fell >= 0 ? `${stray.fell} (${when(stray.fell)})` : 'no'} | ${stray.fellAt >= 0 ? stray.fellAt.toFixed(1) : '-'} | ${warning} | ${stray.fell >= 0 ? at8x(stray.fell) : '-'} |`,
    );
  }
}
