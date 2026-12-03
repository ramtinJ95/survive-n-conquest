import { fellSegment } from './building';
import { Building } from './buildings';
import { addToGrid, firstCell, lastCell, nearestInOpen } from './grid';
import { sideOf, tileAt, unfenced } from './map';
import { MonsterState, nextTileIn, removeMonster } from './monsters';
import { SiteState, SiteSwitch, setSiteHealth, switchedOn } from './orders';
import { refreshRepair } from './repairing';
import type { Sim } from './sim';
import { Good } from './goods';
import { Cause, VillagerState } from './villagerState';
import { type Villagers, die } from './villagers';

/** A kind of blow: the health it takes, the fewest ticks between two of a fighter's blows, and how near its target must stand, in tiles. */
export interface Blow {
  readonly damage: number;
  readonly every: number;
  readonly reach: number;
}

export const BLOWS = {
  shambler: { damage: 2, every: 20, reach: 1 },
  fists: { damage: 1, every: 30, reach: 1 },
  spear: { damage: 3, every: 15, reach: 1.5 },
} as const satisfies Readonly<Record<string, Blow>>;

/** A shambler sees a villager in the open this many tiles away or nearer. */
export const SIGHT = 8;
/** The camp's ground: this many tiles or nearer the center of the camp's tile. */
export const CAMP_GROUND = 4;
/** The levy's ground: this many tiles or nearer the center of the camp's tile. */
export const LEVY_GROUND = 15;
export const VILLAGER_HEALTH = 10;
/** A living villager gains this much health at each dawn, up to `VILLAGER_HEALTH`. */
export const HEAL = 2;
/** The `blowAt` of a fighter that never struck, far enough back that its first blow is never held. */
export const NEVER_STRUCK = -1_000_000;

/** The blow a villager strikes: a spear's while it holds one, or else its fists'. */
export function villagerBlow(villagers: Villagers, id: number): Blow {
  return villagers.weapon[id] === Good.Spear ? BLOWS.spear : BLOWS.fists;
}

/**
 * 1 at each `MonsterState` of a shambler out at night: `Walking`, `Attacking`
 * and `Breaking`. A table, because the camp's search for a foe asks it of every
 * shambler near the camp each tick, and a third comparison showed in that
 * search's time. Its values are written out because this module and the
 * monsters' import each other, so `MonsterState` is not yet defined when it loads.
 */
const HUNTING = Uint8Array.of(0, 1, 0, 0, 1, 1);

/** Whether a monster row holds a shambler out at night, which attacks and is fought. */
export function onTheHunt(state: number): boolean {
  return HUNTING[state] === 1;
}

const near = (ax: number, ay: number, bx: number, by: number, reach: number) => (ax - bx) ** 2 + (ay - by) ** 2 <= reach * reach;

/** A spear reaches this many tiles across a gate. */
export const SPEAR_ACROSS_GATE = 2;

/** The farthest a blow reaches, through a gate or not: `blowReaches` holds for no point farther away. */
export function blowRange(blow: Blow): number {
  return blow === BLOWS.spear ? Math.max(blow.reach, SPEAR_ACROSS_GATE) : blow.reach;
}

/** What a straight blow passes over: no palisade tile, one gate and nothing else, or anything more. */
const Crossing = { None: 0, Gate: 1, Wall: 2 } as const;
type Crossing = (typeof Crossing)[keyof typeof Crossing];

/** What `over` gives once the way crossed a plain segment, a closed gate or a second gate. */
const OVER_WALL = -2;

/**
 * The gate the way crossed so far after it crosses one more tile: `gate`, -1
 * for none, on a tile that holds no palisade; the tile itself on the first
 * gate; or `OVER_WALL`.
 */
function over(sim: Sim, tile: number, gate: number): number {
  const { segments, orders } = sim;
  if (segments[tile] !== 1) return gate;
  return !switchedOn(orders, orders.siteOf[tile]!, SiteSwitch.Gate) || (gate >= 0 && gate !== tile) ? OVER_WALL : tile;
}

/**
 * What the straight way from one point to another crosses of the palisade, on
 * every tile it passes through between the two end tiles, visited in order
 * across the grid. A way that passes exactly through the corner of four tiles
 * crosses both tiles beside it, so it never slips between two palisade tiles
 * that touch at a corner, as a diagonal wall.
 */
function crossing(sim: Sim, ax: number, ay: number, bx: number, by: number): Crossing {
  const { size } = sim.map;
  const toX = Math.floor(bx);
  const toY = Math.floor(by);
  let x = Math.floor(ax);
  let y = Math.floor(ay);
  const from = y * size + x;
  const to = toY * size + toX;
  const dx = bx - ax;
  const dy = by - ay;
  const stepX = dx > 0 ? 1 : -1;
  const stepY = dy > 0 ? 1 : -1;
  const acrossX = Math.abs(1 / dx);
  const acrossY = Math.abs(1 / dy);
  let nextX = dx === 0 ? Infinity : (dx > 0 ? x + 1 - ax : ax - x) * acrossX;
  let nextY = dy === 0 ? Infinity : (dy > 0 ? y + 1 - ay : ay - y) * acrossY;
  let gate = -1;
  while ((x !== toX || y !== toY) && gate !== OVER_WALL) {
    const alongX = y === toY || (x !== toX && nextX < nextY);
    const alongY = x === toX || (y !== toY && nextY < nextX);
    if (!alongX && !alongY) {
      const side = y * size + x + stepX;
      const other = (y + stepY) * size + x;
      if (side !== from && side !== to) gate = over(sim, side, gate);
      if (other !== from && other !== to && gate !== OVER_WALL) gate = over(sim, other, gate);
    }
    if (!alongY) {
      x += stepX;
      nextX += acrossX;
    }
    if (!alongX) {
      y += stepY;
      nextY += acrossY;
    }
    const tile = y * size + x;
    if (tile !== to && gate !== OVER_WALL) gate = over(sim, tile, gate);
  }
  return gate === OVER_WALL ? Crossing.Wall : gate < 0 ? Crossing.None : Crossing.Gate;
}

/**
 * Whether a blow struck from one point reaches a target at another: within
 * the blow's reach with no palisade tile between them, or, for a spear,
 * within `SPEAR_ACROSS_GATE` across one gate and no other palisade tile. No
 * other blow reaches across the palisade. With no palisade tile between the
 * two points it answers as a plain test of the reach does.
 */
export function blowReaches(sim: Sim, ax: number, ay: number, bx: number, by: number, blow: Blow): boolean {
  const distance = (ax - bx) ** 2 + (ay - by) ** 2;
  const across = blow === BLOWS.spear ? SPEAR_ACROSS_GATE : 0;
  const range = blowRange(blow);
  if (distance > range * range) return false;
  const crossed = crossing(sim, ax, ay, bx, by);
  if (crossed === Crossing.None) return distance <= blow.reach * blow.reach;
  return crossed === Crossing.Gate && distance <= across * across;
}

/**
 * The regions of the land with every palisade segment and gate counted as
 * blocked, each filled from a tile only when the side rule needs it. Each fill
 * takes the next number, and the fills made before either field last changed
 * no longer count: the settlers' field changes with the land and a gate's
 * opening and closing, and the monsters' field alone when an open gate is
 * taken down.
 */
export interface Regions {
  /** The number of the fill that last reached each tile. */
  readonly region: Int32Array;
  readonly queue: Int32Array;
  /** The number the next fill takes. */
  next: number;
  /** The first number that counts. */
  first: number;
  /** The settlers' and the monsters' fields' `changes` when `first` was set. */
  changes: number;
  monsterChanges: number;
}

export function createRegions(tiles: number): Regions {
  return { region: new Int32Array(tiles), queue: new Int32Array(tiles), next: 1, first: 1, changes: -1, monsterChanges: -1 };
}

/**
 * The number of the region of a walkable tile that holds no palisade segment
 * or gate. When no fill since either field last changed reached it, it fills
 * its region by side steps over such tiles, which reach what walks over them
 * reach, since a walk cuts a corner only past two such tiles.
 */
export function regionOf(sim: Sim, tile: number): number {
  const { map, flow, monsterFlow, regions } = sim;
  const { region, queue } = regions;
  if (regions.changes !== flow.changes || regions.monsterChanges !== monsterFlow.changes) {
    regions.first = regions.next;
    regions.changes = flow.changes;
    regions.monsterChanges = monsterFlow.changes;
  }
  if (region[tile]! >= regions.first) return region[tile]!;
  const { size } = map;
  const fill = regions.next++;
  region[tile] = fill;
  queue[0] = tile;
  for (let head = 0, tail = 1; head < tail; head++) {
    const at = queue[head]!;
    const x = at % size;
    const y = (at - x) / size;
    for (let side = 0; side < 4; side++) {
      const near = sideOf(size, x, y, side);
      if (near < 0 || region[near] === fill || !unfenced(map, near, sim.segments)) continue;
      region[near] = fill;
      queue[tail++] = near;
    }
  }
  return fill;
}

/**
 * Whether villager `id` stands on the side of a shambler at a point: in one
 * region of the land with every palisade segment and gate counted as blocked.
 * Where either tile lies on land that neither field reaches, the two are on
 * one side, as in a game with no palisade. While no gate is open to settlers,
 * the land the settlers' field reaches is one region, so a tile on it and a
 * tile off it are two, and only two tiles that only the monsters' field
 * reaches, in land that segments and closed gates shut off, need their regions
 * filled. An open gate joins the settlers' land across it, so while one is
 * open every answer fills regions, and a settler in a gateway stands on
 * nobody's side.
 */
function onItsSide(sim: Sim, x: number, y: number, id: number): boolean {
  const { map, flow, monsterFlow, villagers } = sim;
  const from = tileAt(map, x, y);
  const to = tileAt(map, villagers.x[id]!, villagers.y[id]!);
  if (monsterFlow.next[from] === -1 || monsterFlow.next[to] === -1) return true;
  if (sim.gates.open > 0) return sim.segments[to] !== 1 && regionOf(sim, from) === regionOf(sim, to);
  const fromCamp = flow.next[from] !== -1;
  const toCamp = flow.next[to] !== -1;
  if (fromCamp || toCamp) return fromCamp && toCamp;
  return regionOf(sim, from) === regionOf(sim, to);
}

/**
 * Picks a hunting shambler's victim among the villagers on its side, by
 * `onItsSide`. It keeps its target while that villager lives, is not inside,
 * stands within `SIGHT`, and is on its side. Otherwise it takes the nearest
 * villager in the open on its side within `SIGHT`, and attacks it, or walks on
 * toward the camp when it sees none.
 */
export function aim(sim: Sim, row: number): void {
  const { monsters, villagers } = sim;
  const x = monsters.x[row]!;
  const y = monsters.y[row]!;
  const kept = monsters.target[row]!;
  if (kept >= 0) {
    const state = villagers.state[kept];
    if (state !== VillagerState.Dead && state !== VillagerState.Inside && near(villagers.x[kept]!, villagers.y[kept]!, x, y, SIGHT) && onItsSide(sim, x, y, kept)) {
      monsters.state[row] = MonsterState.Attacking;
      return;
    }
  }
  // The nearest villager in the open is nearly always on the shambler's side, so the search that tests every candidate's side runs only when it is not.
  let target = nearestInOpen(sim, x, y, SIGHT);
  if (target >= 0 && !onItsSide(sim, x, y, target)) target = nearestInOpen(sim, x, y, SIGHT, onItsSide);
  monsters.target[row] = target;
  monsters.state[row] = target < 0 ? MonsterState.Walking : MonsterState.Attacking;
}

/** Lists a monster in `sim.shamblerGrid` when it hunts, and wakes the camp when it attacks on the camp's ground. */
export function listShambler(sim: Sim, row: number): void {
  const { monsters } = sim;
  const state = monsters.state[row]!;
  if (!onTheHunt(state)) return;
  const x = monsters.x[row]!;
  const y = monsters.y[row]!;
  addToGrid(sim.shamblerGrid, row, x, y);
  if (state === MonsterState.Attacking && !monsters.campAwake) {
    const { size } = sim.map;
    monsters.campAwake = near(x, y, (sim.flow.goal % size) + 0.5, Math.floor(sim.flow.goal / size) + 0.5, CAMP_GROUND);
  }
}

/**
 * The shambler a villager at the awake camp fights or walks away from, kept in
 * its `foe`: the one it had while that one hunts on the ground within
 * `keepWithin` tiles of the villager, or else the hunting shambler on the
 * ground nearest the villager, equally near ones to the lowest row, or -1. A
 * fighter keeps only the foe its blow reaches, so it fights the nearest one as
 * it walks up; the young keep theirs anywhere on the ground. The ground is the
 * camp's, or the levy's for a levied man.
 */
export function campFoe(sim: Sim, id: number, keepWithin: number, ground: number = CAMP_GROUND): number {
  const { villagers, monsters, shamblerGrid: grid } = sim;
  const { size } = sim.map;
  const cx = (sim.flow.goal % size) + 0.5;
  const cy = Math.floor(sim.flow.goal / size) + 0.5;
  const kept = villagers.foe[id]!;
  const vx = villagers.x[id]!;
  const vy = villagers.y[id]!;
  if (kept >= 0 && onTheHunt(monsters.state[kept]!) && near(monsters.x[kept]!, monsters.y[kept]!, cx, cy, ground) && near(monsters.x[kept]!, monsters.y[kept]!, vx, vy, keepWithin)) return kept;
  const { head, next, cells } = grid;
  const cx1 = lastCell(grid, cx, ground);
  const cy1 = lastCell(grid, cy, ground);
  let best = -1;
  let bestDistance = Infinity;
  for (let gy = firstCell(cy, ground); gy <= cy1; gy++) {
    for (let gx = firstCell(cx, ground); gx <= cx1; gx++) {
      for (let row = head[gy * cells + gx]!; row >= 0; row = next[row]!) {
        const x = monsters.x[row]!;
        const y = monsters.y[row]!;
        if (!onTheHunt(monsters.state[row]!) || !near(x, y, cx, cy, ground)) continue;
        const distance = (x - vx) ** 2 + (y - vy) ** 2;
        if (distance < bestDistance || (distance === bestDistance && row < best)) {
          best = row;
          bestDistance = distance;
        }
      }
    }
  }
  villagers.foe[id] = best;
  return best;
}

/** Whether a fighter whose last blow fell at `blowAt` may strike again at `tick`. */
const ready = (blowAt: number, tick: number, blow: Blow) => tick - blowAt >= blow.every;

/**
 * The blows of a tick, after every unit moved. Each attacking shambler strikes
 * its target its blow reaches, each breaking shambler the segment in its way,
 * and at the awake camp or while the levy stands each fighting villager
 * strikes the foe his blow reaches, by `blowReaches`, each at most once in its
 * blow's `every` ticks. Every blow of the tick lands before anyone dies or any
 * segment falls, so two fighters can kill each other. Then each villager at 0 health dies, killed by
 * a shambler, each shambler at 0 is gone, and each segment at 0 falls and
 * becomes its site again.
 */
export function strike(sim: Sim): void {
  const { monsters, villagers, orders, tick } = sim;
  const { sites } = orders;
  let fell = false;
  let broke = false;
  const shambler = BLOWS.shambler;
  for (let row = 0; row < monsters.used; row++) {
    const state = monsters.state[row];
    if ((state !== MonsterState.Attacking && state !== MonsterState.Breaking) || !ready(monsters.blowAt[row]!, tick, shambler)) continue;
    if (state === MonsterState.Breaking) {
      const slot = orders.siteOf[nextTileIn(sim, row)]!;
      monsters.blowAt[row] = tick;
      setSiteHealth(orders, slot, Math.max(sites.health[slot]! - shambler.damage, 0));
      refreshRepair(sim, slot);
      broke ||= sites.health[slot] === 0;
      continue;
    }
    const target = monsters.target[row]!;
    if (!blowReaches(sim, villagers.x[target]!, villagers.y[target]!, monsters.x[row]!, monsters.y[row]!, shambler)) continue;
    monsters.blowAt[row] = tick;
    villagers.health[target] = Math.max(villagers.health[target]! - shambler.damage, 0);
    fell ||= villagers.health[target] === 0;
  }
  let felled = false;
  if (monsters.campAwake || sim.levy.stands) {
    for (let id = 0; id < villagers.count; id++) {
      const foe = villagers.foe[id]!;
      if (villagers.state[id] !== VillagerState.Fighting || foe < 0 || !onTheHunt(monsters.state[foe]!)) continue;
      const blow = villagerBlow(villagers, id);
      if (!ready(villagers.blowAt[id]!, tick, blow) || !blowReaches(sim, villagers.x[id]!, villagers.y[id]!, monsters.x[foe]!, monsters.y[foe]!, blow)) continue;
      villagers.blowAt[id] = tick;
      monsters.health[foe] = Math.max(monsters.health[foe]! - blow.damage, 0);
      felled ||= monsters.health[foe] === 0;
    }
  }
  if (fell) {
    for (let id = 0; id < villagers.count; id++) {
      if (villagers.health[id] !== 0 || villagers.state[id] === VillagerState.Dead) continue;
      sim.tally.killed += 1;
      die(sim, id, Cause.Shambler);
    }
  }
  if (felled) {
    for (let row = 0; row < monsters.used; row++) {
      if (monsters.health[row] !== 0 || !onTheHunt(monsters.state[row]!)) continue;
      sim.tally.shamblersKilled += 1;
      removeMonster(monsters, row);
    }
  }
  if (broke) {
    for (let slot = 0; slot < sites.used; slot++) {
      if (sites.kind[slot] !== Building.Palisade || sites.state[slot] !== SiteState.Built || sites.health[slot] !== 0) continue;
      sim.tally.segmentsFallen += 1;
      fellSegment(sim, slot);
    }
  }
}

/** Each living villager gains `HEAL` health, up to `VILLAGER_HEALTH`. A step of the dawn. */
export function healWounds(sim: Sim): void {
  const { villagers } = sim;
  for (let id = 0; id < villagers.count; id++) {
    if (villagers.state[id] !== VillagerState.Dead) villagers.health[id] = Math.min(villagers.health[id]! + HEAL, VILLAGER_HEALTH);
  }
}
