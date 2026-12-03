// The strays of a closed ring with one gate, played in `src/sim` on seed 7's 256 map: `bun scripts/gate-strays.ts [nights]`.
// At 08:00 on day 1 the 8 settlers of a new game, with food for the year at the camp and `LOGS` logs and `FIREWOOD`
// firewood on the ground beside it, so they can build again what falls, stand inside a square palisade ring
// `RING` tiles from the camp, its tiles cleared of trees and every segment finished at once, as the bench's warm-up
// finishes its ring. The segment at the middle of the west side is a gate, and the player closes it at once, so the ring
// stays closed. The game runs until `nights` nights with a stray have passed, 6 unless given. For each stray it prints
// a markdown table row: its night, the tile it came out on and its side of the camp, the segment or gate it first struck
// and the tick it started, how long from its coming out to that blow, how its night ended (the segment fell and it
// walked in, or it stood at dawn and daylight killed it), and the ticks from its first blow to the fall. No house
// stands, so the settlers sleep at the camp and freeze on the winter nights from day 10: the script measures the strays.
import { finishBuilding } from '../src/sim/building';
import { Good, STACK_LIMIT, refreshStack } from '../src/sim/goods';
import { Building } from '../src/sim/buildings';
import { MINUTES_PER_DAY, OPENING_MINUTE, TICKS_PER_DAY, dateAt } from '../src/sim/calendar';
import { isDawn, isNight } from '../src/sim/daylight';
import { generateMap } from '../src/sim/mapgen';
import { MonsterState, campSide, nextTileIn } from '../src/sim/monsters';
import { SiteState, SiteSwitch } from '../src/sim/orders';
import { SETTLERS, type Sim, applyCommand, createSim, step } from '../src/sim/sim';
import { Cause } from '../src/sim/villagerState';
import { SIDE_WORDS } from '../src/ui/news';

const SEED = 7;
const SIZE = 256;
const RING = 10;
const NIGHTS = Number(process.argv[2] ?? 6);
const LAST_DAY = 60;
const LOGS = 20;
const FIREWOOD = 60;

const xy = (tile: number) => `(${tile % SIZE}, ${Math.floor(tile / SIZE)})`;
const clock = (tick: number) => {
  const { day, minuteOfDay } = dateAt(tick);
  return `day ${day} ${String(Math.floor(minuteOfDay / 60)).padStart(2, '0')}:${String(minuteOfDay % 60).padStart(2, '0')}`;
};

interface Stray {
  readonly row: number;
  readonly out: number;
  readonly tile: number;
  readonly side: string;
  struck: number;
  firstBlow: number;
  fell: number;
  walkedIn: boolean;
  end: number;
  ended: string;
}

function ringed(): { sim: Sim; gate: number; segments: number; gaps: number } {
  const map = generateMap(SEED, SIZE);
  const sim0 = createSim(generateMap(SEED, SIZE), { ...SETTLERS, campFood: 4000 });
  const cx = sim0.camp % SIZE;
  const cy = Math.floor(sim0.camp / SIZE);
  for (let y = cy - RING; y <= cy + RING; y++) {
    for (let x = cx - RING; x <= cx + RING; x++) if (Math.max(Math.abs(x - cx), Math.abs(y - cy)) === RING) map.trees[y * SIZE + x] = 0;
  }
  const sim = createSim(map, { ...SETTLERS, campFood: 4000 });
  const [x0, y0, x1, y1] = [cx - RING, cy - RING, cx + RING, cy + RING];
  const lines = [
    [x0, y0, x1, y0],
    [x1, y0 + 1, x1, y1],
    [x1 - 1, y1, x0, y1],
    [x0, y1 - 1, x0, cy],
    [x0, cy - 1, x0, y0 + 2],
  ] as const;
  let segments = 0;
  let tiles = 0;
  const finishAll = () => {
    for (let slot = 0; slot < sim.orders.sites.used; slot++) {
      if (sim.orders.sites.kind[slot] === Building.Palisade && sim.orders.sites.state[slot] === SiteState.Site) finishBuilding(sim, slot);
    }
  };
  for (const [ax, ay, bx, by] of lines) {
    const outcome = applyCommand(sim, { kind: 'palisade', x0: ax, y0: ay, x1: bx, y1: by })!;
    tiles += Math.max(Math.abs(bx - ax), Math.abs(by - ay)) + 1;
    if (outcome.ok) segments += outcome.tiles;
    finishAll();
  }
  const gate = sim.orders.siteOf[cy * SIZE + x0]!;
  applyCommand(sim, { kind: 'setSwitch', slot: gate, switch: SiteSwitch.Gate, on: true });
  const last = applyCommand(sim, { kind: 'palisade', x0, y0: y0 + 1, x1: x0, y1: y0 + 1 })!;
  tiles += 1;
  if (last.ok) segments += last.tiles;
  finishAll();
  applyCommand(sim, { kind: 'setSwitch', slot: gate, switch: SiteSwitch.Closed, on: true });
  let tile = (cy + 4) * SIZE + cx - 4;
  for (const [good, units] of [
    [Good.Log, LOGS],
    [Good.Firewood, FIREWOOD],
  ] as const) {
    for (let left = units; left > 0; tile++) {
      sim.map.stackGood[tile] = good;
      sim.map.stackSize[tile] = Math.min(left, STACK_LIMIT);
      left -= STACK_LIMIT;
      refreshStack(sim, tile);
    }
  }
  return { sim, gate, segments, gaps: tiles - segments };
}

const { sim, gate, segments, gaps } = ringed();
const builtAtStart = sim.tally.built;
const { monsters, tally } = sim;
const gateTile = sim.orders.sites.y[gate]! * SIZE + sim.orders.sites.x[gate]!;
const cx = sim.camp % SIZE;
const cy = Math.floor(sim.camp / SIZE);
const inside = (x: number, y: number) => Math.abs(x - cx - 0.5) < RING && Math.abs(y - cy - 0.5) < RING;
const strays: Stray[] = [];
const live = new Map<number, Stray>();
let nights = 0;
let duskTick = -1;
let strayThisNight = false;
for (let tick = 0; tick < LAST_DAY * TICKS_PER_DAY && nights < NIGHTS; tick++) {
  const dusk = isNight(sim.tick) && !isNight(sim.tick - 1);
  if (dusk) {
    duskTick = sim.tick;
    strayThisNight = false;
  }
  if (isDawn(sim.tick) && strayThisNight) nights++;
  const fallen = tally.segmentsFallen;
  step(sim);
  const ran = sim.tick - 1;
  for (let row = 0; row < monsters.used; row++) {
    const state = monsters.state[row];
    const known = live.get(row);
    if (state === MonsterState.Gone || state === MonsterState.Looping) {
      if (known) {
        known.end = ran;
        known.ended ||= isNight(ran) ? 'killed in the night' : 'fell in the daylight';
        live.delete(row);
      }
      continue;
    }
    if (!known) {
      const stray: Stray = { row, out: ran, tile: monsters.home[row]!, side: SIDE_WORDS[campSide(sim, monsters.x[row]!, monsters.y[row]!)], struck: -1, firstBlow: -1, fell: -1, walkedIn: false, end: -1, ended: '' };
      strays.push(stray);
      live.set(row, stray);
      strayThisNight = true;
      continue;
    }
    if (state === MonsterState.Breaking && known.struck < 0) {
      known.struck = nextTileIn(sim, row);
      known.firstBlow = ran;
    }
    if (inside(monsters.x[row]!, monsters.y[row]!)) known.walkedIn = true;
  }
  if (tally.segmentsFallen > fallen) {
    for (const stray of live.values()) if (stray.struck >= 0 && stray.fell < 0 && sim.orders.sites.state[sim.orders.siteOf[stray.struck]!] !== SiteState.Built) stray.fell = ran;
  }
}

const died = (cause: Cause) => Array.from(sim.villagers.cause.subarray(0, sim.villagers.count)).filter((c) => c === cause).length;
console.log(`seed ${SEED}, ${SIZE} map: a closed ring ${RING} tiles from the camp at ${xy(sim.camp)}, ${segments} segments with ${gaps} of its tiles left as gaps, its one gate on ${xy(gateTile)}, closed from 08:00 on day 1 (minute ${OPENING_MINUTE} of ${MINUTES_PER_DAY}); ${strays.length} strays over ${nights} nights with a stray; ${tally.segmentsFallen} segments fell, ${tally.segmentsRepaired} were repaired, ${tally.built - builtAtStart} were built again, ${sim.living} living at the end, dead of cold ${died(Cause.Cold)}, of hunger ${died(Cause.Hunger)}, killed by shamblers ${died(Cause.Shambler)}, ${clock(sim.tick)}`);
console.log('');
console.log('| Night of | Came out on | Side | Struck | First blow | Out to first blow, ticks | Fell | First blow to fall, ticks | Walked in | Its end |');
console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
for (const s of strays) {
  const struck = s.struck < 0 ? 'nothing' : `${s.struck === gateTile ? 'the gate' : 'a segment'} on ${xy(s.struck)}`;
  console.log(
    `| ${clock(s.out).replace(/ \d\d:\d\d$/, '')} | ${xy(s.tile)} at ${clock(s.out).slice(-5)} | ${s.side} | ${struck} | ${s.firstBlow < 0 ? '-' : clock(s.firstBlow)} | ${s.firstBlow < 0 ? '-' : s.firstBlow - s.out} | ${s.fell < 0 ? 'no' : clock(s.fell)} | ${s.fell < 0 ? '-' : s.fell - s.firstBlow} | ${s.walkedIn ? 'yes' : 'no'} | ${s.ended || 'out at the end'}${s.end >= 0 ? `, ${clock(s.end)}` : ''} |`,
  );
}
void duskTick;
