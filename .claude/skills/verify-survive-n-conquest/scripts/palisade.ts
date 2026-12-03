// The `palisade` scenario's game played in src/sim, so the scenario can check the page against the rules.
// Run from the checkout root: bun .claude/skills/verify-survive-n-conquest/scripts/palisade.ts <food> '<orders>' '<stops>'
// It plays seed 7 with the 8 settlers and <food> food at the camp, as the page's `?seed=7&food=<food>` opens it, and
// gives at 08:00 on day 1 the orders, in their order: { "chop": [x0, y0, x1, y1] } is a Chop drag and
// { "palisade": [x0, y0, x1, y1] } a drag of the Palisade tool. The stops are [{ "day": 1, "time": "12:00" }, ...] in
// the order the scenario reaches them. A stop with "remove": [x, y] takes down the finished segment on that tile at
// its tick, as the page's panel does, and one with "preview": [x0, y0, x1, y1] reads that drag's line as the preview
// reads it there, before a release that never comes. It prints JSON: each order's outcome, and for a palisade line each of its
// tiles in line order with the reason it refuses a segment, or null where one fits, as the preview reads them before
// the release; the tile and the finish minute of each segment; the first night's stray, its tile and minute out,
// its alarm and side, the tiles of its walk in order, whether it ever stood on a segment, the segment it first broke at
// and the minute it started, the minute that segment fell, and its turn at dawn; and at the first tick of each stop's
// minute the segments standing and their sites left, each standing segment below full health with its health, the
// stray's state, health, and place, and the logs, work, builders, and health of the segment the stop names with
// "site": [x, y].
import { BUILDING, arrived } from '../../../../src/sim/building';
import { BUILDINGS, Building, SEGMENT_HEALTH } from '../../../../src/sim/buildings';
import { MINUTES_PER_DAY, OPENING_MINUTE, TICKS_PER_DAY, dateAt } from '../../../../src/sim/calendar';
import { Good } from '../../../../src/sim/goods';
import { snapLine } from '../../../../src/sim/line';
import { TileKind, tileAt } from '../../../../src/sim/map';
import { generateMap } from '../../../../src/sim/mapgen';
import { MonsterState, nextTileIn } from '../../../../src/sim/monsters';
import { type OrderCommand, type Refusal, SiteState, lineEffect } from '../../../../src/sim/orders';
import { SETTLERS, applyCommand, createSim, step } from '../../../../src/sim/sim';
import { TASK_KINDS } from '../../../../src/sim/tasks';
import { SIDE_WORDS } from '../../../../src/ui/news';

type Area = [number, number, number, number];
type Order = { readonly chop: Area } | { readonly palisade: Area };
type Stop = { readonly day: number; readonly time: string; readonly remove?: [number, number]; readonly site?: [number, number]; readonly preview?: Area };

const food = Number(process.argv[2]);
const orders: Order[] = JSON.parse(process.argv[3] ?? '[]');
const stops: Stop[] = JSON.parse(process.argv[4] ?? '[]');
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
const BUILD = TASK_KINDS.indexOf(BUILDING) + 1;

const sim = createSim(generateMap(7), { ...SETTLERS, campFood: food });
const { size } = sim.map;
const { monsters, villagers } = sim;
const { sites } = sim.orders;
const tileOf = (tile: number) => [tile % size, Math.floor(tile / size)];

const lineOf = ([x0, y0, x1, y1]: Area) => {
  const line: [number, number, Refusal | null][] = [];
  lineEffect(sim.map, sim.orders, snapLine(x0, y0, x1, y1), (tile, refusal) => line.push([...tileOf(tile), refusal] as [number, number, Refusal | null]));
  return line;
};

const given = orders.map((order) => {
  if ('chop' in order) {
    const [x0, y0, x1, y1] = order.chop;
    return { order, outcome: applyCommand(sim, { kind: 'markArea', order: 'chop', area: { x0, y0, x1, y1 } }) };
  }
  const [x0, y0, x1, y1] = order.palisade;
  const line = lineOf(order.palisade);
  const command: OrderCommand = { kind: 'palisade', x0, y0, x1, y1 };
  return { order, line, outcome: applyCommand(sim, command) };
});

const segments = () => {
  let standing = 0;
  let unfinished = 0;
  const damaged: [number, number, number][] = [];
  for (let slot = 0; slot < sites.used; slot++) {
    if (sites.kind[slot] !== Building.Palisade) continue;
    if (sites.state[slot] === SiteState.Built) standing++;
    else if (sites.state[slot] === SiteState.Site) unfinished++;
    if (sites.state[slot] === SiteState.Built && sites.health[slot]! < SEGMENT_HEALTH) damaged.push([sites.x[slot]!, sites.y[slot]!, sites.health[slot]!]);
  }
  return { standing, unfinished, damaged };
};
const siteOn = ([x, y]: [number, number]) => {
  const slot = sim.orders.siteOf[y * size + x]!;
  if (slot < 0) return { slot, state: 'Free' };
  const anchor = y * size + x;
  let builders = 0;
  for (let id = 0; id < villagers.count; id++) if (villagers.task[id] === BUILD && villagers.taskTile[id] === anchor) builders++;
  return {
    slot,
    state: sites.state[slot] === SiteState.Built ? 'Built' : 'Site',
    logs: arrived(sim.map, sim.orders, slot, Good.Log),
    work: sites.work[slot],
    workTicks: BUILDINGS[Building.Palisade].workTicks,
    builders,
    health: sites.health[slot],
  };
};

const finished: { tile: [number, number]; minute: string }[] = [];
const seen = new Uint8Array(1024);
let stray: Record<string, unknown> | null = null;
const walk: [number, number][] = [];
let onSegment = false;
const read: Record<string, unknown>[] = [];
let next = 0;
const last = tickAt(stops.at(-1) ?? { day: 1, time: '08:00' });
while (sim.tick <= last && !sim.over) {
  while (next < stops.length && tickAt(stops[next]!) === sim.tick) {
    const stop = stops[next]!;
    const living = stray !== null && monsters.state[0] !== MonsterState.Gone;
    read.push({
      stop,
      ...at(sim.tick),
      ...segments(),
      site: stop.site ? siteOn(stop.site) : null,
      preview: stop.preview ? lineOf(stop.preview) : null,
      stray: living ? { state: Object.entries(MonsterState).find(([, value]) => value === monsters.state[0])![0], health: monsters.health[0], x: monsters.x[0], y: monsters.y[0] } : null,
    });
    if (stop.remove) applyCommand(sim, { kind: 'removeSegment', slot: sim.orders.siteOf[stop.remove[1] * size + stop.remove[0]]! });
    next += 1;
  }
  const alarmBefore = monsters.alarmAt;
  const before = monsters.state[0];
  const fallenBefore = sim.tally.segmentsFallen;
  step(sim);
  const tick = sim.tick - 1;
  for (let slot = 0; slot < sites.used; slot++) {
    if (sites.kind[slot] !== Building.Palisade || sites.state[slot] !== SiteState.Built || seen[slot]) continue;
    seen[slot] = 1;
    finished.push({ tile: [sites.x[slot]!, sites.y[slot]!], minute: at(tick).minute });
  }
  if (stray === null && monsters.used > 0) {
    const home = monsters.home[0]!;
    stray = { out: at(tick), tile: tileOf(home) };
  }
  if (stray === null || monsters.state[0] === MonsterState.Gone) continue;
  const here = tileAt(sim.map, monsters.x[0]!, monsters.y[0]!);
  const [x, y] = tileOf(here) as [number, number];
  if (walk.length === 0 || walk.at(-1)![0] !== x || walk.at(-1)![1] !== y) walk.push([x, y]);
  if (sim.map.kinds[here] === TileKind.Built) onSegment = true;
  if (monsters.alarmAt !== alarmBefore && !stray.alarm) stray.alarm = { ...at(tick), side: SIDE_WORDS[monsters.alarmSide] };
  if (before === MonsterState.Walking && monsters.state[0] === MonsterState.TurningBack) stray.turned = at(tick);
  if (monsters.state[0] === MonsterState.Breaking && !stray.breaking) stray.breaking = { ...at(tick), segment: tileOf(nextTileIn(sim, 0)) };
  if (sim.tally.segmentsFallen > fallenBefore && stray.breaking && !stray.fell) stray.fell = at(tick);
  if (before === MonsterState.Walking && monsters.state[0] === MonsterState.Attacking && !stray.attacked) stray.attacked = at(tick);
}
console.log(JSON.stringify({ given, finished, stray: stray && { ...stray, walk, onSegment }, camp: tileOf(sim.flow.goal), living: sim.living, stops: read }));
