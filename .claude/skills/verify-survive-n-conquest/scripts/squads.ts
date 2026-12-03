// The `squads` scenario's game played in src/sim, so the scenario can check the page against the rules.
// Run from the checkout root: bun .claude/skills/verify-survive-n-conquest/scripts/squads.ts <food> '<orders>' '<stops>' '<view>'
// It plays seed 7 with the 8 settlers and <food> food at the camp, as the page's `?seed=7&food=<food>` opens it, and
// gives at 08:00 on day 1 the orders, in their order: { "chop": [x0, y0, x1, y1] } is a Chop drag,
// { "stockpile": [x0, y0, x1, y1] } a Stockpile drag, { "spearmaker": [x, y] } a Spearmaker's hut placed there, and
// { "palisade": [x0, y0, x1, y1] } a drag of the Palisade tool. The stops are [{ "day": 1, "time": "12:00" }, ...] in
// the order the scenario reaches them. At its tick a stop reads the game, then gives its acts as the page does:
// "gate": [x, y] presses the Make button of the segment on that tile, "close": [x, y] its Close button and
// "open": [x, y] its Open button, "remove": [x, y] its Remove button, "palisade": [x0, y0, x1, y1] is a drag of the
// Palisade tool, "bell": true rings the bell, and "post": [x, y] right-clicks that tile with the levy's first squad
// selected. "pick" names the settlers, by name, "stray", the first shambler on the map, and segments, by tile, whose
// pixel on a 960 by 540 page at <view> the scenario clicks.
// It prints JSON: each order's outcome; the minute each segment and the hut were finished and who took the hut's place;
// the spears the hut made; every stray's tile, minute out, alarm and side, the segment it first struck and the minute,
// each man's blows on it from that minute, its end, and whether that segment fell; each bell's men; and at the first
// tick of each stop's minute the segments standing, the gate's state and health, the hut's spears, whether the levy
// stands with its men and spears, the squads as the frame carries them, with each place's man and tile, every settler's
// name, state, squad, spear, health, place and tile, the strays, the pixel where the game's picker takes each unit the
// stop picks, and each act's outcome.
import { Vector3 } from 'three';
import { frameOf } from '../../../../src/frame';
import { CameraRig } from '../../../../src/render/cameraRig';
import { type Selection, pickSelection } from '../../../../src/render/pickSelection';
import { TALLEST_TREE } from '../../../../src/render/scenery';
import { Building, Job } from '../../../../src/sim/buildings';
import { jobOf } from '../../../../src/sim/jobs';
import { MINUTES_PER_DAY, OPENING_MINUTE, TICKS_PER_DAY, dateAt } from '../../../../src/sim/calendar';
import { isNight } from '../../../../src/sim/daylight';
import { Good } from '../../../../src/sim/goods';
import { TileKind, WATER_LEVEL, heightAt, tileAt } from '../../../../src/sim/map';
import { generateMap } from '../../../../src/sim/mapgen';
import { MonsterState, nextTileIn } from '../../../../src/sim/monsters';
import { Sex, nameOf } from '../../../../src/sim/names';
import { type OrderCommand, SiteState, SiteSwitch, switchedOn } from '../../../../src/sim/orders';
import { SETTLERS, applyCommand, createSim, step } from '../../../../src/sim/sim';
import { PostKind, SQUAD_MEN, SquadKind } from '../../../../src/sim/squads';
import { Cause, Leave, VillagerState } from '../../../../src/sim/villagerState';
import { SIDE_WORDS } from '../../../../src/ui/news';

type Area = [number, number, number, number];
type Tile = [number, number];
type Order = { readonly chop: Area } | { readonly stockpile: Area } | { readonly spearmaker: Tile } | { readonly palisade: Area };
type Stop = {
  readonly day: number;
  readonly time: string;
  readonly gate?: Tile;
  readonly close?: Tile;
  readonly open?: Tile;
  readonly remove?: Tile;
  readonly palisade?: Area;
  readonly bell?: boolean;
  readonly post?: Tile;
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
const named = (table: Record<string, number>, value: number) => Object.entries(table).find(([, v]) => v === value)?.[0] ?? String(value);

const sim = createSim(generateMap(7), { ...SETTLERS, campFood: food });
const { size } = sim.map;
const { monsters, villagers, stores } = sim;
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
    if (row < 0) return null;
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

const given = orders.map((order) => {
  let command: OrderCommand;
  if ('palisade' in order) {
    const [x0, y0, x1, y1] = order.palisade;
    command = { kind: 'palisade', x0, y0, x1, y1 };
  } else if ('spearmaker' in order) {
    const [x, y] = order.spearmaker;
    command = { kind: 'place', building: Building.Spearmaker, x, y };
  } else {
    const kind = 'chop' in order ? 'chop' : 'stockpile';
    const [x0, y0, x1, y1] = 'chop' in order ? order.chop : order.stockpile;
    command = { kind: 'markArea', order: kind, area: { x0, y0, x1, y1 } };
  }
  return { order, outcome: applyCommand(sim, command) };
});
const hutOrder = orders.find((order): order is { spearmaker: Tile } => 'spearmaker' in order);
const hut = hutOrder ? slotOn(hutOrder.spearmaker) : -1;

const isSegment = (slot: number) => sites.kind[slot] === Building.Palisade;
const standing = () => {
  let count = 0;
  for (let slot = 0; slot < sites.used; slot++) if (isSegment(slot) && sites.state[slot] === SiteState.Built) count++;
  return count;
};
let gateSlot = -1;
/** The gate's state as its panel reads it, Open, Closing or Closed, its tile and its health, or null before it is made. */
const gateNow = () => {
  if (gateSlot < 0) return null;
  const tile = sites.y[gateSlot]! * size + sites.x[gateSlot]!;
  const built = sites.state[gateSlot] === SiteState.Built;
  const passable = sim.map.kinds[tile] === TileKind.Gate;
  const state = !built ? 'Site' : !switchedOn(sim.orders, gateSlot, SiteSwitch.Closed) ? 'Open' : passable ? 'Closing' : 'Closed';
  return { tile: tileOf(tile), state, health: sites.health[gateSlot] };
};
const hutSpears = () => (hut < 0 ? 0 : stores.held[Good.Spear - 1]![hut]!);
const settlers = () => {
  const all = [];
  for (let id = 0; id < villagers.count; id++) {
    if (villagers.state[id] === VillagerState.Dead) continue;
    all.push({
      id,
      name: name(id),
      sex: villagers.sex[id] === Sex.Man ? 'man' : 'woman',
      state: named(VillagerState, villagers.state[id]!),
      levied: villagers.leave[id] === Leave.Levy,
      squad: villagers.squad[id],
      spear: villagers.weapon[id] === Good.Spear,
      health: villagers.health[id],
      x: villagers.x[id],
      y: villagers.y[id],
      tile: tileOf(tileAt(sim.map, villagers.x[id]!, villagers.y[id]!)),
    });
  }
  return all;
};
/** The squads as the worker's frame carries them to the page: each row's kind, number, post, and each place's man and tile. */
const squadsNow = () => {
  const { frame } = frameOf(sim);
  return Array.from(frame.squadKinds, (kind, row) => ({
    row,
    kind: named(SquadKind, kind),
    number: frame.squadNumbers[row],
    post: named(PostKind, frame.squadPosts[row]!),
    places: Array.from({ length: SQUAD_MEN }, (_, place) => {
      const man = frame.squadMen[row * SQUAD_MEN + place]!;
      const tile = frame.squadTiles[row * SQUAD_MEN + place]!;
      const on = man >= 0 && tile >= 0 && villagers.state[man] === VillagerState.Standing && tileAt(sim.map, villagers.x[man]!, villagers.y[man]!) === tile;
      return { man: man < 0 ? null : name(man), tile: tile < 0 ? null : tileOf(tile), on };
    }).filter(({ man, tile }) => man !== null || tile !== null),
  })).filter(({ kind }) => kind !== 'Free');
};
const strayNow = () => {
  const all = [];
  for (let row = 0; row < monsters.used; row++) {
    if (monsters.state[row] === MonsterState.Gone) continue;
    all.push({ row, state: named(MonsterState, monsters.state[row]!), health: monsters.health[row], x: monsters.x[row], y: monsters.y[row] });
  }
  return all;
};
const firstLevyRow = () => {
  for (let row = 0; row < sim.squads.kind.length; row++) if (sim.squads.kind[row] === SquadKind.Levy && sim.squads.number[row] === 1) return row;
  return -1;
};

const finished: { tile: Tile; tick: number; minute: string }[] = [];
let hutBuilt: Record<string, unknown> | null = null;
const spearsMade: { tick: number; minute: string }[] = [];
const strays: Record<string, unknown>[] = [];
const strayOf: number[] = [];
const bells: Record<string, unknown>[] = [];
const read: Record<string, unknown>[] = [];
let next = 0;
const last = tickAt(stops.at(-1) ?? { day: 1, time: '08:00' });
while (sim.tick <= last && !sim.over) {
  while (next < stops.length && tickAt(stops[next]!) === sim.tick) {
    const stop = stops[next]!;
    const acts: Record<string, unknown> = {};
    read.push({
      stop,
      ...at(sim.tick),
      standing: standing(),
      gate: gateNow(),
      spears: hutSpears(),
      levy: { stands: sim.levy.stands, men: sim.levy.men, armed: sim.levy.armed },
      squads: squadsNow(),
      settlers: settlers(),
      strays: strayNow(),
      living: sim.living,
      aims: Object.fromEntries((stop.pick ?? []).map((target) => [String(target), aimAt(target)])),
      acts,
    });
    if (stop.gate) {
      gateSlot = slotOn(stop.gate);
      applyCommand(sim, { kind: 'setSwitch', slot: gateSlot, switch: SiteSwitch.Gate, on: true });
      acts.gate = gateNow();
    }
    if (stop.palisade) {
      const [x0, y0, x1, y1] = stop.palisade;
      acts.palisade = applyCommand(sim, { kind: 'palisade', x0, y0, x1, y1 });
    }
    if (stop.close) {
      applyCommand(sim, { kind: 'setSwitch', slot: slotOn(stop.close), switch: SiteSwitch.Closed, on: true });
      acts.close = gateNow();
    }
    if (stop.open) {
      applyCommand(sim, { kind: 'setSwitch', slot: slotOn(stop.open), switch: SiteSwitch.Closed, on: false });
      acts.open = gateNow();
    }
    if (stop.remove) acts.remove = applyCommand(sim, { kind: 'removeSegment', slot: slotOn(stop.remove) });
    if (stop.bell) {
      applyCommand(sim, { kind: 'ringBell' });
      acts.bell = { ...at(sim.tick), stands: sim.levy.stands, men: sim.levy.men, squads: squadsNow() };
      bells.push(acts.bell as Record<string, unknown>);
    }
    if (stop.post) acts.post = { ...applyCommand(sim, { kind: 'postSquad', squad: firstLevyRow(), x: stop.post[0], y: stop.post[1] }), squads: squadsNow() };
    next += 1;
  }
  const fallenBefore = sim.tally.segmentsFallen;
  const alarmBefore = monsters.alarmAt;
  const states = Array.from(monsters.state.subarray(0, monsters.used));
  const siteStates = Array.from(sites.state.subarray(0, sites.used));
  const spearsBefore = hutSpears();
  step(sim);
  const tick = sim.tick - 1;
  for (let slot = 0; slot < sites.used; slot++) {
    if (sites.state[slot] !== SiteState.Built || siteStates[slot] === SiteState.Built) continue;
    if (isSegment(slot)) finished.push({ tile: [sites.x[slot]!, sites.y[slot]!], ...at(tick) });
    if (slot === hut) {
      const workers = [];
      for (let id = 0; id < villagers.count; id++) if (jobOf(sim, id) === Job.Spearmaker) workers.push(name(id));
      hutBuilt = { ...at(tick), workers };
    }
  }
  if (hut >= 0 && sites.state[hut] === SiteState.Built && !hutBuilt?.workers) hutBuilt = { ...hutBuilt, workers: [] };
  if (hutSpears() > spearsBefore) spearsMade.push(at(tick));
  for (let row = 0; row < monsters.used; row++) {
    const was = states[row] ?? MonsterState.Gone;
    if (monsters.state[row] === MonsterState.Gone) {
      if (was !== MonsterState.Gone) {
        const stray = strays[strayOf[row]!]!;
        stray.gone = { ...at(tick), atNight: isNight(tick), health: monsters.health[row] };
      }
      continue;
    }
    if (was === MonsterState.Gone) {
      strayOf[row] = strays.length;
      strays.push({ row, out: at(tick), tile: tileOf(monsters.home[row]!), blows: {} });
    }
    const stray = strays[strayOf[row]!]!;
    if (monsters.alarmAt !== alarmBefore && !stray.alarm) stray.alarm = { ...at(tick), side: SIDE_WORDS[monsters.alarmSide] };
    if (monsters.state[row] === MonsterState.Breaking && !stray.breaking) stray.breaking = { ...at(tick), segment: tileOf(nextTileIn(sim, row)) };
    for (let id = 0; id < villagers.count; id++) {
      if (villagers.blowAt[id] !== tick || villagers.foe[id] !== row) continue;
      const blows = stray.blows as Record<string, unknown[]>;
      (blows[name(id)] ??= []).push({ ...at(tick), x: villagers.x[id], y: villagers.y[id] });
    }
  }
  if (sim.tally.segmentsFallen > fallenBefore) for (const stray of strays) if (stray.breaking && !stray.gone && !stray.fell) stray.fell = at(tick);
}
const deaths = [];
for (let id = 0; id < villagers.count; id++) if (villagers.cause[id] !== Cause.None) deaths.push({ name: name(id), cause: named(Cause, villagers.cause[id]!), ...at(villagers.diedAt[id]!) });
console.log(
  JSON.stringify({ given, finished, hut: hutBuilt, spearsMade, strays, bells, deaths, camp: tileOf(sim.flow.goal), living: sim.living, fallen: sim.tally.segmentsFallen, stops: read }),
);
