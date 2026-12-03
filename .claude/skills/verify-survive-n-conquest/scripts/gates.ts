// The `gates` scenario's game played in src/sim, so the scenario can check the page against the rules.
// Run from the checkout root: bun .claude/skills/verify-survive-n-conquest/scripts/gates.ts <food> '<orders>' '<stops>'
// It plays seed 7 with the 8 settlers and <food> food at the camp, as the page's `?seed=7&food=<food>` opens it, and
// gives at 08:00 on day 1 the orders, in their order: { "chop": [x0, y0, x1, y1] } is a Chop drag,
// { "stockpile": [x0, y0, x1, y1] } a Stockpile drag, and { "palisade": [x0, y0, x1, y1] } a drag of the Palisade tool.
// The stops are [{ "day": 1, "time": "12:00" }, ...] in the order the scenario reaches them. At its tick a stop reads
// the game, then gives its acts as the page does: "gate": [x, y] presses the Make button of the segment on that tile,
// "close": [x, y] its Close button and "open": [x, y] its Open button, "preview": [x0, y0, x1, y1] reads that drag's
// line as the preview reads it before a release, and "palisade": [x0, y0, x1, y1] is a drag of the Palisade tool there.
// It prints JSON: each order's outcome, and for a palisade line each of its tiles in line order with the reason it
// refuses a segment, or null where one fits; the tile and finish minute of each segment; every gate's crossings, the
// minute and settler of each step onto its tile; every stray's tile, minute out, alarm, the segment it first struck and
// the minute, the minute that segment fell, its attack and its turn at dawn; each segment's fall, its site's finish
// again, and each repair, with the settler and the minute he took it, picked up its log, started its work and ended;
// and at the first tick of each stop's minute the segments standing, unfinished and damaged, each gate's tile, switches
// and kind, the settlers on a gate's tile, every settler's name, state, task, carried good and place, the strays, and
// the logs, work, builders and health of the segment the stop names with "site": [x, y], and each act's outcome.
import { Vector3 } from 'three';
import { CameraRig } from '../../../../src/render/cameraRig';
import { type Selection, pickSelection } from '../../../../src/render/pickSelection';
import { TALLEST_TREE } from '../../../../src/render/scenery';
import { BUILDING, arrived } from '../../../../src/sim/building';
import { BUILDINGS, Building, SEGMENT_HEALTH } from '../../../../src/sim/buildings';
import { MINUTES_PER_DAY, OPENING_MINUTE, TICKS_PER_DAY, dateAt } from '../../../../src/sim/calendar';
import { Good } from '../../../../src/sim/goods';
import { snapLine } from '../../../../src/sim/line';
import { TileKind, WATER_LEVEL, heightAt, tileAt } from '../../../../src/sim/map';
import { generateMap } from '../../../../src/sim/mapgen';
import { MonsterState, nextTileIn } from '../../../../src/sim/monsters';
import { Sex, nameOf } from '../../../../src/sim/names';
import { type OrderCommand, type Refusal, SiteState, SiteSwitch, lineEffect, switchedOn } from '../../../../src/sim/orders';
import { REPAIRING } from '../../../../src/sim/repairing';
import { SETTLERS, applyCommand, createSim, step } from '../../../../src/sim/sim';
import { TASK_KINDS } from '../../../../src/sim/tasks';
import { Cause, VillagerState } from '../../../../src/sim/villagerState';
import { SIDE_WORDS } from '../../../../src/ui/news';

type Area = [number, number, number, number];
type Tile = [number, number];
type Order = { readonly chop: Area } | { readonly stockpile: Area } | { readonly palisade: Area };
type Stop = {
  readonly day: number;
  readonly time: string;
  readonly site?: Tile;
  readonly gate?: Tile;
  readonly close?: Tile;
  readonly open?: Tile;
  readonly remove?: Tile;
  readonly preview?: Area;
  readonly palisade?: Area;
  readonly pick?: (string | Tile)[];
};

const food = Number(process.argv[2]);
const orders: Order[] = JSON.parse(process.argv[3] ?? '[]');
const stops: Stop[] = JSON.parse(process.argv[4] ?? '[]');
const view = process.argv[5] ? JSON.parse(process.argv[5]) : null;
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
const REPAIR = TASK_KINDS.indexOf(REPAIRING) + 1;
const named = (table: Record<string, number>, value: number) => Object.entries(table).find(([, v]) => v === value)?.[0] ?? String(value);

const sim = createSim(generateMap(7), { ...SETTLERS, campFood: food });
const { size } = sim.map;
const { monsters, villagers } = sim;
const { sites } = sim.orders;
const tileOf = (tile: number): Tile => [tile % size, Math.floor(tile / size)];
const name = (id: number) => nameOf(villagers.sex[id] as Sex, villagers.name[id]!);
const slotOn = ([x, y]: Tile) => sim.orders.siteOf[y * size + x]!;

const WIDTH = 960;
const HEIGHT = 540;
/**
 * The camera of `view` on a 960 by 540 page, reached from the opening view as `aim.ts` reaches it: the wheel, then the
 * right drag, then the pan, or the pan that brings the look-at point over `target`.
 */
function cameraOf(view: { wheel: number; turn: { x: number; y: number }; pan?: { x: number; y: number }; target?: Tile }) {
  const half = size / 2;
  const rig = new CameraRig((x, z) => Math.max(heightAt(sim.map, x + half, z + half), WATER_LEVEL), { reach: half - 1, minDistance: 14, maxDistance: size * 0.95, clearance: TALLEST_TREE + 1 });
  rig.camera.aspect = WIDTH / HEIGHT;
  rig.camera.updateProjectionMatrix();
  const settle = () => {
    for (let at = 0; at < 4; at++) rig.update(100);
    rig.camera.updateMatrixWorld();
  };
  settle();
  rig.zoom(Math.exp(view.wheel * 0.0015));
  settle();
  rig.rotate(-view.turn.x * 0.005, view.turn.y * 0.005);
  settle();
  const { across, into } = rig.groundPerPixel(HEIGHT);
  let pan = view.pan;
  if (!pan) {
    const yaw = Math.atan2(rig.camera.position.x - rig.target.x, rig.camera.position.z - rig.target.z);
    const east = view.target![0] - half - rig.target.x;
    const south = view.target![1] - half - rig.target.z;
    pan = { x: Math.round(-(east * Math.cos(yaw) - south * Math.sin(yaw)) / across), y: Math.round((-east * Math.sin(yaw) - south * Math.cos(yaw)) / into) };
  }
  rig.pan(-pan.x * across, pan.y * into);
  settle();
  return rig.camera;
}
const camera = view ? cameraOf(view) : null;
/** How far from a unit's middle a click may aim, in pixels, and how far round the click the picker must take the same unit. */
const AIM_REACH = 30;
const AIM_MARGIN = 2;
const same = (a: Selection | null, b: Selection) =>
  a !== null && a.kind === b.kind && (a.kind === 'villager' ? a.id === (b as typeof a).id : a.kind === 'shambler' ? a.row === (b as typeof a).row : a.kind === 'building' ? a.slot === (b as typeof a).slot : true);
/**
 * The pixel nearest a unit's middle, or a segment's, where the game's picker takes it, and takes it too 2 pixels to each
 * side, above and below, at the stop's tick; or null when no pixel within 30 does. A settler is named, "stray" is the
 * first shambler on the map, and a tile is the segment on it.
 */
function aimAt(target: string | Tile) {
  const scene = {
    map: sim.map,
    orders: sim.orders,
    camp: sim.flow.goal,
    villagers: new Float32Array(villagers.count * 2).map((_, at) => (at % 2 === 0 ? villagers.x[at >> 1]! : villagers.y[at >> 1]!)),
    states: villagers.state.slice(0, villagers.count),
    monsters: new Float32Array(monsters.used * 2).map((_, at) => (at % 2 === 0 ? monsters.x[at >> 1]! : monsters.y[at >> 1]!)),
    monsterStates: monsters.state.slice(0, monsters.used),
  };
  let wanted: Selection;
  let point: [number, number, number];
  if (Array.isArray(target)) {
    wanted = { kind: 'building', slot: slotOn(target), anchor: target[1] * size + target[0] };
    point = [target[0] + 0.5, target[1] + 0.5, 0.75];
  } else if (target === 'stray') {
    const row = scene.monsterStates.findIndex((state) => state !== MonsterState.Gone);
    wanted = { kind: 'shambler', row };
    point = [monsters.x[row]!, monsters.y[row]!, 0.75];
  } else {
    let id = 0;
    while (id < villagers.count && (name(id) !== target || villagers.state[id] === VillagerState.Dead)) id++;
    wanted = { kind: 'villager', id };
    point = [villagers.x[id]!, villagers.y[id]!, 0.55];
  }
  const half = size / 2;
  const projected = new Vector3(point[0] - half, heightAt(sim.map, point[0], point[1]) + point[2], point[1] - half).project(camera!);
  const x0 = Math.round(((projected.x + 1) / 2) * WIDTH);
  const y0 = Math.round(((1 - projected.y) / 2) * HEIGHT);
  const takes = (x: number, y: number) => same(pickSelection(scene, camera!, x, y, WIDTH, HEIGHT), wanted);
  for (let ring = 0; ring <= AIM_REACH; ring++) {
    for (let dy = -ring; dy <= ring; dy++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        const x = x0 + dx;
        const y = y0 + dy;
        if (takes(x, y) && takes(x - AIM_MARGIN, y) && takes(x + AIM_MARGIN, y) && takes(x, y - AIM_MARGIN) && takes(x, y + AIM_MARGIN)) return { x, y };
      }
    }
  }
  return null;
}

const lineOf = ([x0, y0, x1, y1]: Area) => {
  const line: [number, number, Refusal | null][] = [];
  lineEffect(sim.map, sim.orders, snapLine(x0, y0, x1, y1), (tile, refusal) => line.push([...tileOf(tile), refusal] as [number, number, Refusal | null]));
  return line;
};
const drawLine = (area: Area) => {
  const line = lineOf(area);
  const [x0, y0, x1, y1] = area;
  const command: OrderCommand = { kind: 'palisade', x0, y0, x1, y1 };
  return { line, outcome: applyCommand(sim, command) };
};

const given = orders.map((order) => {
  if ('palisade' in order) return { order, ...drawLine(order.palisade) };
  const kind = 'chop' in order ? 'chop' : 'stockpile';
  const [x0, y0, x1, y1] = 'chop' in order ? order.chop : order.stockpile;
  return { order, outcome: applyCommand(sim, { kind: 'markArea', order: kind, area: { x0, y0, x1, y1 } }) };
});

const isSegment = (slot: number) => sites.kind[slot] === Building.Palisade;
const segments = () => {
  let standing = 0;
  let unfinished = 0;
  let gateCount = 0;
  const damaged: [number, number, number][] = [];
  for (let slot = 0; slot < sites.used; slot++) {
    if (!isSegment(slot)) continue;
    if (sites.state[slot] === SiteState.Built) standing++;
    else if (sites.state[slot] === SiteState.Site) unfinished++;
    if (sites.state[slot] === SiteState.Built && switchedOn(sim.orders, slot, SiteSwitch.Gate)) gateCount++;
    if (sites.state[slot] === SiteState.Built && sites.health[slot]! < SEGMENT_HEALTH) damaged.push([sites.x[slot]!, sites.y[slot]!, sites.health[slot]!]);
  }
  return { standing, unfinished, gateCount, damaged };
};
/** The gate's state as its panel reads it: Open, Closing or Closed, from its switches and its tile. */
const gateState = (slot: number) => {
  const passable = sim.map.kinds[sites.y[slot]! * size + sites.x[slot]!] === TileKind.Gate;
  if (!switchedOn(sim.orders, slot, SiteSwitch.Gate)) return passable ? 'Closing' : 'None';
  if (!switchedOn(sim.orders, slot, SiteSwitch.Closed)) return 'Open';
  return passable ? 'Closing' : 'Closed';
};
const gateSlots = new Set<number>();
const standingOn = (tile: number) => {
  const on: string[] = [];
  for (let id = 0; id < villagers.count; id++) if (villagers.state[id] !== VillagerState.Dead && tileAt(sim.map, villagers.x[id]!, villagers.y[id]!) === tile) on.push(name(id));
  return on;
};
const gatesNow = () =>
  [...gateSlots].map((slot) => ({ tile: [sites.x[slot]!, sites.y[slot]!], state: gateState(slot), health: sites.health[slot], on: standingOn(sites.y[slot]! * size + sites.x[slot]!) }));
const siteOn = (tile: Tile) => {
  const slot = slotOn(tile);
  if (slot < 0) return { slot, state: 'Free' };
  const anchor = tile[1] * size + tile[0];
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
    gate: sites.state[slot] === SiteState.Built ? gateState(slot) : 'None',
    repairWork: sim.repairs.work[slot],
  };
};
const settlers = () => {
  const all = [];
  for (let id = 0; id < villagers.count; id++) {
    if (villagers.state[id] === VillagerState.Dead) continue;
    all.push({
      id,
      name: name(id),
      state: named(VillagerState, villagers.state[id]!),
      task: villagers.task[id] === 0 ? null : TASK_KINDS[villagers.task[id]! - 1] === REPAIRING ? 'repairing' : villagers.task[id],
      carried: villagers.carried[id],
      health: villagers.health[id],
      x: villagers.x[id],
      y: villagers.y[id],
    });
  }
  return all;
};
const strayNow = () => {
  const all = [];
  for (let row = 0; row < monsters.used; row++) {
    if (monsters.state[row] === MonsterState.Gone) continue;
    all.push({ row, state: named(MonsterState, monsters.state[row]!), health: monsters.health[row], x: monsters.x[row], y: monsters.y[row] });
  }
  return all;
};

const finished: { tile: Tile; tick: number; minute: string; again?: boolean }[] = [];
const built = new Uint8Array(1024);
const strays: Record<string, unknown>[] = [];
const strayOf: number[] = [];
const crossings: { gate: Tile; minute: string; tick: number; name: string; id: number }[] = [];
const onGate = new Int32Array(4096).fill(-1);
const falls: { tile: Tile; minute: string; tick: number }[] = [];
const repairs: Record<string, unknown>[] = [];
const repairing = new Map<number, Record<string, unknown>>();
const read: Record<string, unknown>[] = [];
let next = 0;
const last = tickAt(stops.at(-1) ?? { day: 1, time: '08:00' });
while (sim.tick <= last && !sim.over) {
  while (next < stops.length && tickAt(stops[next]!) === sim.tick) {
    const stop = stops[next]!;
    const acts: Record<string, unknown> = {};
    const reading = {
      stop,
      ...at(sim.tick),
      ...segments(),
      gates: gatesNow(),
      site: stop.site ? siteOn(stop.site) : null,
      preview: stop.preview ? lineOf(stop.preview) : null,
      strays: strayNow(),
      settlers: settlers(),
      living: sim.living,
      aims: Object.fromEntries((stop.pick ?? []).map((target) => [String(target), aimAt(target)])),
      acts,
    };
    if (stop.gate) {
      const slot = slotOn(stop.gate);
      applyCommand(sim, { kind: 'setSwitch', slot, switch: SiteSwitch.Gate, on: true });
      gateSlots.add(slot);
      acts.gate = siteOn(stop.gate);
    }
    if (stop.close) {
      applyCommand(sim, { kind: 'setSwitch', slot: slotOn(stop.close), switch: SiteSwitch.Closed, on: true });
      acts.close = siteOn(stop.close);
    }
    if (stop.open) {
      applyCommand(sim, { kind: 'setSwitch', slot: slotOn(stop.open), switch: SiteSwitch.Closed, on: false });
      acts.open = siteOn(stop.open);
    }
    if (stop.remove) {
      applyCommand(sim, { kind: 'removeSegment', slot: slotOn(stop.remove) });
      acts.remove = siteOn(stop.remove);
    }
    if (stop.palisade) acts.palisade = drawLine(stop.palisade);
    read.push(reading);
    next += 1;
  }
  const fallenBefore = sim.tally.segmentsFallen;
  const alarmBefore = monsters.alarmAt;
  const repairedBefore = sim.tally.segmentsRepaired;
  const states = Array.from(monsters.state.subarray(0, monsters.used));
  const health = Array.from(sites.health.subarray(0, sites.used));
  const siteStates = Array.from(sites.state.subarray(0, sites.used));
  step(sim);
  const tick = sim.tick - 1;
  for (let slot = 0; slot < sites.used; slot++) {
    if (!isSegment(slot)) continue;
    if (sites.state[slot] === SiteState.Built && siteStates[slot] !== SiteState.Built) {
      finished.push({ tile: [sites.x[slot]!, sites.y[slot]!], ...at(tick), ...(built[slot] ? { again: true } : {}) });
      built[slot] = 1;
    }
    if (siteStates[slot] === SiteState.Built && sites.state[slot] !== SiteState.Built) falls.push({ tile: [sites.x[slot]!, sites.y[slot]!], ...at(tick) });
  }
  for (const slot of gateSlots) {
    const tile = sites.y[slot]! * size + sites.x[slot]!;
    for (let id = 0; id < villagers.count; id++) {
      const here = villagers.state[id] !== VillagerState.Dead && tileAt(sim.map, villagers.x[id]!, villagers.y[id]!) === tile;
      if (here && onGate[id] !== slot) crossings.push({ gate: [sites.x[slot]!, sites.y[slot]!], ...at(tick), name: name(id), id });
      if (here) onGate[id] = slot;
      else if (onGate[id] === slot) onGate[id] = -1;
    }
  }
  for (let id = 0; id < villagers.count; id++) {
    const taking = villagers.task[id] === REPAIR;
    const job = repairing.get(id);
    if (taking && !job) {
      const anchor = villagers.destination[id]!;
      const entry = { name: name(id), segment: tileOf(anchor), health: sites.health[sim.orders.siteOf[anchor]!], took: at(tick) } as Record<string, unknown>;
      repairing.set(id, entry);
      repairs.push(entry);
    }
    if (taking && job && !job.carrying && villagers.carried[id] === Good.Log) job.carrying = at(tick);
    const working = villagers.state[id] === VillagerState.Working && tileAt(sim.map, villagers.x[id]!, villagers.y[id]!) !== villagers.taskTile[id];
    if (taking && job && !job.working && villagers.carried[id] === Good.Log && working) job.working = at(tick);
    if (!taking && job) {
      job.ended = at(tick);
      repairing.delete(id);
    }
  }
  if (sim.tally.segmentsRepaired > repairedBefore) {
    for (let slot = 0; slot < sites.used; slot++) {
      if (isSegment(slot) && health[slot]! < SEGMENT_HEALTH && sites.health[slot] === SEGMENT_HEALTH && siteStates[slot] === SiteState.Built) {
        const entry = repairs.findLast((r) => (r.segment as Tile).join() === `${sites.x[slot]},${sites.y[slot]}`);
        if (entry) entry.repaired = at(tick);
      }
    }
  }
  for (let row = 0; row < monsters.used; row++) {
    const was = states[row] ?? MonsterState.Gone;
    if (monsters.state[row] === MonsterState.Gone) {
      if (was !== MonsterState.Gone) strays[strayOf[row]!]!.gone = at(tick);
      continue;
    }
    if (was === MonsterState.Gone) {
      strayOf[row] = strays.length;
      strays.push({ row, out: at(tick), tile: tileOf(monsters.home[row]!) });
    }
    const stray = strays[strayOf[row]!]!;
    if (monsters.alarmAt !== alarmBefore && !stray.alarm) stray.alarm = { ...at(tick), side: SIDE_WORDS[monsters.alarmSide] };
    if (monsters.state[row] === MonsterState.Breaking && was !== MonsterState.Breaking) {
      const blows = (stray.breaking as unknown[] | undefined) ?? [];
      blows.push({ ...at(tick), segment: tileOf(nextTileIn(sim, row)) });
      stray.breaking = blows;
    }
    if (monsters.state[row] === MonsterState.Attacking && was !== MonsterState.Attacking && !stray.attacked) stray.attacked = at(tick);
    if (monsters.state[row] === MonsterState.TurningBack && was !== MonsterState.TurningBack) stray.turned = at(tick);
  }
  if (sim.tally.segmentsFallen > fallenBefore) for (const stray of strays) if (stray.breaking && !stray.gone && !stray.fell) stray.fell = at(tick);
}
const deaths = [];
for (let id = 0; id < villagers.count; id++) if (villagers.cause[id] !== Cause.None) deaths.push({ name: name(id), cause: named(Cause, villagers.cause[id]!), ...at(villagers.diedAt[id]!) });
console.log(JSON.stringify({ given, finished, crossings, strays, falls, repairs, deaths, camp: tileOf(sim.flow.goal), living: sim.living, stops: read }));
