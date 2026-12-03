import { kindOf, siteX0, siteY0 } from './buildings';
import { type Season, TICKS_PER_SECOND, dayIndexAt, seasonAt } from './calendar';
import type { FlowField } from './flowField';
import { BLOWS, NEVER_STRUCK, aim, blowReaches, listShambler, onTheHunt } from './combat';
import { clearGrid, gridVillagers, villagerWithin } from './grid';
import { type TileMap, clearWalkFenced, stepAllowedFenced, tileAt, walkable } from './map';
import { hash, hashUnit } from './noise';
import { SiteState } from './orders';
import type { Sim } from './sim';

/**
 * What a monster is doing. A row that is `Gone` holds no monster, and the next
 * stray takes the lowest such row. `Looping` is the benchmark's load: it walks
 * to the camp and comes back in at the map's edge without end. A shambler that
 * walks toward the camp and sees a villager in the open is `Attacking` it. One
 * that stands because the next tile of its walk in is a palisade segment is
 * `Breaking` the segment.
 */
export const MonsterState = { Gone: 0, Walking: 1, TurningBack: 2, Looping: 3, Attacking: 4, Breaking: 5 } as const;
export type MonsterState = (typeof MonsterState)[keyof typeof MonsterState];

/** The most monsters on a map at once: the design's late assault. */
export const MAX_MONSTERS = 3000;
/** Tiles a looping monster walks in one tick. */
export const MONSTER_STEP = 1 / TICKS_PER_SECOND;
/** Tiles a shambler walks in one tick. */
export const SHAMBLER_STEP = 0.5 / TICKS_PER_SECOND;
export const SHAMBLER_HEALTH = 15;
/** From the dawn a shambler loses 1 health every this many ticks. */
export const DAYLIGHT_TICKS = 30;
/** A stray never comes out before the night of this day, counted from 1. */
export const FIRST_STRAY_DAY = 4;
/** A stray comes out this many tiles or more from the camp, and this many or fewer, in a straight line. */
export const STRAY_RING = { near: 30, far: 40 } as const;
/** When no tile of the ring qualifies, its far edge moves out this many tiles at a time. */
export const RING_WIDENS = 10;
/** No building and no settler stands this near the tile a stray comes out on, in tiles. */
export const CLEAR_OF = 20;
/** The alarm sounds the first time in a night that a shambler comes this near a settler or a building, in tiles. */
export const ALARM_REACH = 20;

/** By the season of its dusk: the chance that a night brings a stray, and the chance that a night with one brings a second. */
export const STRAY_ODDS: Readonly<Record<Season, { readonly one: number; readonly two: number }>> = {
  Spring: { one: 1 / 3, two: 0 },
  Summer: { one: 1 / 2, two: 0 },
  Autumn: { one: 1, two: 0 },
  Winter: { one: 1, two: 1 / 3 },
};

/** The side of the camp a shambler comes from, counted anticlockwise from the east. North is toward the top row of the map. */
export const Side = { East: 0, NorthEast: 1, North: 2, NorthWest: 3, West: 4, SouthWest: 5, South: 6, SouthEast: 7 } as const;
export type Side = (typeof Side)[keyof typeof Side];

/**
 * The tiles a shambler walks through, kept so that it walks back the way it
 * came. A night of 1,650 ticks at `SHAMBLER_STEP` crosses 82.5 tiles at most.
 * A chase that would enter more distinct tiles stops where the trail is full.
 */
const TRAIL = 96;
const TAN_22_5 = Math.SQRT2 - 1;
const SALT = 0x0d3a_d5ed;
const NIGHT_SALT = 0x5a71_3c0f;
const TILE_SALT = 0x2f8b_96d1;
const PLACEMENT_TRIES = 1000;

/**
 * The monster table, `MAX_MONSTERS` rows that never move, so a row index is a
 * monster id while it lives. Positions are in tiles.
 */
export interface Monsters {
  /** One `MonsterState` for each row. */
  readonly state: Uint8Array;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly health: Uint8Array;
  /** The tile each shambler came out on. */
  readonly home: Int32Array;
  /** `TRAIL` tiles per row: the tile it came out on, then each tile it reached the center of, the last its own. Its walk back takes them off from the end. */
  readonly trail: Int32Array;
  readonly trailLength: Uint8Array;
  /** The villager each attacking shambler attacks, or -1. */
  readonly target: Int32Array;
  /** The tick of each shambler's last blow. */
  readonly blowAt: Int32Array;
  /** How many random numbers each looping monster has drawn. Each draw hashes the seed, the id, and this count, so no monster's draws depend on another's. */
  readonly draws: Uint32Array;
  /** One past the highest row that ever held a monster. */
  used: number;
  /** The tick of the latest dusk and of the latest dawn, or -1. */
  duskAt: number;
  dawnAt: number;
  /** The tick of the latest alarm and the side it named, or -1. */
  alarmAt: number;
  alarmSide: Side;
  /**
   * Whether the camp is awake: an attacking shambler stood on the camp's
   * ground, within `CAMP_GROUND` of its center, when the monsters last moved.
   * The brief's "a shambler attacks anyone at the camp" is read as this, so the
   * camp wakes as the shambler comes onto its ground, before its first blow.
   */
  campAwake: boolean;
  /** Scratch for `comeOut`: the tiles that qualify. Not part of the simulation's state. */
  readonly candidates: Int32Array;
}

function draw(map: TileMap, monsters: Monsters, id: number): number {
  const count = monsters.draws[id]!;
  monsters.draws[id] = count + 1;
  return hash(map.seed ^ SALT, id, count);
}

function standOnTile(map: TileMap, monsters: Monsters, id: number, tile: number): void {
  monsters.x[id] = (tile % map.size) + 0.5;
  monsters.y[id] = Math.floor(tile / map.size) + 0.5;
}

/** Starts the table with `looping` monsters in its first rows, each on the center of a random tile that has a walk to the goal. */
export function createMonsters(map: TileMap, flow: FlowField, looping: number): Monsters {
  if (looping > MAX_MONSTERS) throw new Error(`more looping monsters than the ${MAX_MONSTERS} rows of the monster table`);
  const tiles = map.size * map.size;
  const monsters: Monsters = {
    state: new Uint8Array(MAX_MONSTERS),
    x: new Float32Array(MAX_MONSTERS),
    y: new Float32Array(MAX_MONSTERS),
    health: new Uint8Array(MAX_MONSTERS),
    home: new Int32Array(MAX_MONSTERS).fill(-1),
    trail: new Int32Array(MAX_MONSTERS * TRAIL),
    trailLength: new Uint8Array(MAX_MONSTERS),
    target: new Int32Array(MAX_MONSTERS).fill(-1),
    blowAt: new Int32Array(MAX_MONSTERS).fill(NEVER_STRUCK),
    draws: new Uint32Array(MAX_MONSTERS),
    used: looping,
    duskAt: -1,
    dawnAt: -1,
    alarmAt: -1,
    alarmSide: Side.East,
    campAwake: false,
    candidates: new Int32Array(tiles),
  };
  for (let id = 0; id < looping; id++) {
    let tile: number;
    let tries = 0;
    do {
      if (++tries > PLACEMENT_TRIES) throw new Error(`seed ${map.seed} has too little land with a walk to the goal`);
      tile = draw(map, monsters, id) % tiles;
    } while (flow.next[tile] === -1);
    standOnTile(map, monsters, id, tile);
    monsters.state[id] = MonsterState.Looping;
  }
  return monsters;
}

/**
 * How many strays come out at the dusk of day index `day`, 0 for day 1, by its
 * own stream of the seed and the night, so no other draw moves.
 */
export function straysOn(seed: number, day: number, season: Season): number {
  if (day < FIRST_STRAY_DAY - 1) return 0;
  const odds = STRAY_ODDS[season];
  if (hashUnit(seed ^ NIGHT_SALT, day, 0) >= odds.one) return 0;
  return hashUnit(seed ^ NIGHT_SALT, day, 1) < odds.two ? 2 : 1;
}

/** Whether a living settler, by `sim.villagerGrid`, or a site or building stands within `reach` tiles of a point, building tiles measured at their centers. */
export function nearSettlement(sim: Sim, x: number, y: number, reach: number): boolean {
  if (villagerWithin(sim, x, y, reach)) return true;
  const most = reach * reach;
  const { sites } = sim.orders;
  for (let slot = 0; slot < sites.used; slot++) {
    if (sites.state[slot] === SiteState.Free) continue;
    const { side } = kindOf(sites, slot);
    const x0 = siteX0(sites, slot) + 0.5;
    const y0 = siteY0(sites, slot) + 0.5;
    const dx = Math.min(Math.max(x, x0), x0 + side - 1) - x;
    const dy = Math.min(Math.max(y, y0), y0 + side - 1) - y;
    if (dx * dx + dy * dy <= most) return true;
  }
  return false;
}

/**
 * Lists in `candidates` the tiles a stray may come out on and returns how many:
 * walkable tiles with a walk to the camp in the monsters' field, `STRAY_RING`
 * tiles from it in a straight line, and, when `clear`, with no settler or
 * building within `CLEAR_OF`. With none, the ring's far edge moves out by
 * `RING_WIDENS` until it passes the map's farthest corner. It lists the
 * villagers in the grid first, so it answers for where they stand when it is
 * called outside a tick.
 */
export function strayTiles(sim: Sim, clear: boolean): number {
  const { map, monsterFlow, monsters } = sim;
  gridVillagers(sim);
  const { size } = map;
  const campX = (monsterFlow.goal % size) + 0.5;
  const campY = Math.floor(monsterFlow.goal / size) + 0.5;
  const corner = Math.hypot(Math.max(campX, size - campX), Math.max(campY, size - campY));
  let count = 0;
  for (let near: number = STRAY_RING.near, far: number = STRAY_RING.far; count === 0 && near <= corner; near = far, far += RING_WIDENS) {
    const x0 = Math.max(Math.floor(campX - far), 0);
    const x1 = Math.min(Math.ceil(campX + far), size - 1);
    const y0 = Math.max(Math.floor(campY - far), 0);
    const y1 = Math.min(Math.ceil(campY + far), size - 1);
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const dx = tx + 0.5 - campX;
        const dy = ty + 0.5 - campY;
        const distance = dx * dx + dy * dy;
        if (distance > far * far || distance < near * near) continue;
        const tile = ty * size + tx;
        if (!walkable(map, tile) || monsterFlow.next[tile] === -1) continue;
        if (clear && nearSettlement(sim, tx + 0.5, ty + 0.5, CLEAR_OF)) continue;
        monsters.candidates[count++] = tile;
      }
    }
  }
  return count;
}

/**
 * Puts `count` strays out at dusk, each in the lowest free row, on a tile drawn
 * from `strayTiles` by the seed, the night, and its place among the night's
 * strays. A full table, or no tile, puts out the rest of them nowhere.
 */
export function comeOut(sim: Sim, day: number, count: number): void {
  const { map, monsters } = sim;
  const { state, trail, candidates } = monsters;
  let row = state.indexOf(MonsterState.Gone);
  if (count === 0 || row < 0) return;
  const tiles = strayTiles(sim, true);
  if (tiles === 0) return;
  for (let stray = 0; stray < count && row >= 0; stray++) {
    const tile = candidates[hash(map.seed ^ TILE_SALT, day, stray) % tiles]!;
    state[row] = MonsterState.Walking;
    standOnTile(map, monsters, row, tile);
    monsters.health[row] = SHAMBLER_HEALTH;
    monsters.home[row] = tile;
    monsters.target[row] = -1;
    monsters.blowAt[row] = NEVER_STRUCK;
    trail[row * TRAIL] = tile;
    monsters.trailLength[row] = 1;
    monsters.used = Math.max(monsters.used, row + 1);
    row = state.indexOf(MonsterState.Gone, row + 1);
  }
}

/** The side of the camp a point lies on, by eighths of the compass. */
export function campSide(sim: Sim, x: number, y: number): Side {
  const { size } = sim.map;
  const east = x - ((sim.flow.goal % size) + 0.5);
  const north = Math.floor(sim.flow.goal / size) + 0.5 - y;
  const across = Math.abs(east);
  const up = Math.abs(north);
  if (up <= across * TAN_22_5) return east >= 0 ? Side.East : Side.West;
  if (across <= up * TAN_22_5) return north >= 0 ? Side.North : Side.South;
  if (north >= 0) return east >= 0 ? Side.NorthEast : Side.NorthWest;
  return east >= 0 ? Side.SouthEast : Side.SouthWest;
}

/**
 * One tick of a shambler's walk, `SHAMBLER_STEP` tiles from tile center to tile
 * center, in along the monsters' field or back along its trail. It stands on
 * the last tile of its walk before the camp's, beside the fire, at the tile it
 * came out on, and where a building, or a palisade segment or gate, now stands
 * in its way back. Where the next tile of its walk in is a palisade segment or
 * gate it stands too, `Breaking` it.
 */
function shamble(sim: Sim, row: number): void {
  const { map, monsterFlow, monsters } = sim;
  const { size } = map;
  const { x, y, trail, trailLength } = monsters;
  const base = row * TRAIL;
  const back = monsters.state[row] === MonsterState.TurningBack;
  let left = SHAMBLER_STEP;
  while (left > 0) {
    const length = trailLength[row]!;
    const at = trail[base + length - 1]!;
    const to = back ? at : monsterFlow.next[at]!;
    if (back) {
      const here = tileAt(map, x[row]!, y[row]!);
      const apart = Math.max(Math.abs((here % size) - (to % size)), Math.abs(Math.floor(here / size) - Math.floor(to / size)));
      if (here !== to && (apart > 1 || !stepAllowedFenced(map, here, to, sim.segments))) return;
    } else if (to < 0 || to === monsterFlow.goal) {
      return;
    } else if (sim.segments[to] === 1) {
      monsters.state[row] = MonsterState.Breaking;
      return;
    }
    const toX = (to % size) + 0.5;
    const toY = Math.floor(to / size) + 0.5;
    const dx = toX - x[row]!;
    const dy = toY - y[row]!;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (distance > left) {
      x[row] = x[row]! + (dx / distance) * left;
      y[row] = y[row]! + (dy / distance) * left;
      return;
    }
    x[row] = toX;
    y[row] = toY;
    left -= distance;
    if (back) {
      if (length === 1) return;
      trailLength[row] = length - 1;
    } else if (!enter(monsters, row, to)) return;
  }
}

/**
 * Puts a tile a shambler entered on its trail. A tile already on it cuts the
 * trail back to it, so the walk back retraces no loop of a chase. Returns false
 * when the trail is full.
 */
function enter(monsters: Monsters, row: number, tile: number): boolean {
  const { trail, trailLength } = monsters;
  const base = row * TRAIL;
  const length = trailLength[row]!;
  for (let at = 0; at < length; at++) {
    if (trail[base + at] === tile) {
      trailLength[row] = at + 1;
      return true;
    }
  }
  if (length === TRAIL) return false;
  trail[base + length] = tile;
  trailLength[row] = length + 1;
  return true;
}

/**
 * One tick of an attacking shambler's chase: `SHAMBLER_STEP` straight toward
 * its target, until its blow reaches the target by `blowReaches`, the test its
 * blow is struck by, so it never stands near enough by distance with a
 * segment's corner in the way. While water, rock, a building, or a palisade
 * segment or gate lies on the straight way, it takes a step of its walk toward
 * the camp instead, where the sleepers it hunts lie, until the way is clear.
 */
function chase(sim: Sim, row: number): void {
  const { map, monsters, villagers } = sim;
  const { x, y } = monsters;
  const target = monsters.target[row]!;
  if (blowReaches(sim, villagers.x[target]!, villagers.y[target]!, x[row]!, y[row]!, BLOWS.shambler)) return;
  const dx = villagers.x[target]! - x[row]!;
  const dy = villagers.y[target]! - y[row]!;
  const distance = Math.sqrt(dx * dx + dy * dy);
  if (!clearWalkFenced(map, sim.segments, x[row]!, y[row]!, villagers.x[target]!, villagers.y[target]!)) {
    shamble(sim, row);
    return;
  }
  const nx = Math.fround(x[row]! + (dx / distance) * SHAMBLER_STEP);
  const ny = Math.fround(y[row]! + (dy / distance) * SHAMBLER_STEP);
  const tile = tileAt(map, nx, ny);
  if (tile !== monsters.trail[row * TRAIL + monsters.trailLength[row]! - 1] && !enter(monsters, row, tile)) return;
  x[row] = nx;
  y[row] = ny;
}

function turnBack(sim: Sim, row: number): void {
  const { monsters } = sim;
  const { size } = sim.map;
  monsters.state[row] = MonsterState.TurningBack;
  monsters.target[row] = -1;
  const length = monsters.trailLength[row]!;
  const at = monsters.trail[row * TRAIL + length - 1]!;
  const centered = monsters.x[row] === (at % size) + 0.5 && monsters.y[row] === Math.floor(at / size) + 0.5;
  if (centered && length > 1) monsters.trailLength[row] = length - 1;
}

/** The next tile of a shambler's walk in: the monsters' field's next tile from the last tile of its trail. */
export function nextTileIn(sim: Sim, row: number): number {
  const { monsters } = sim;
  return sim.monsterFlow.next[monsters.trail[row * TRAIL + monsters.trailLength[row]! - 1]!]!;
}

/** Takes a shambler off the map. Its row is free for the next stray. */
export function removeMonster(monsters: Monsters, row: number): void {
  monsters.state[row] = MonsterState.Gone;
  monsters.trailLength[row] = 0;
}

/**
 * Moves every monster one tick. At dusk the night's strays come out, as many
 * as `straysOn` draws, or as the population's `strayNight` sets. At dawn
 * every shambler turns back, and in daylight each loses 1 health every
 * `DAYLIGHT_TICKS` from the dawn and is gone at 0. A shambler out at night
 * picks its victim, then chases it, or walks toward the camp when it sees none.
 * The first shambler in a night to come within `ALARM_REACH` of a settler or a
 * building sounds the alarm, which drops the clock to 1×. Each hunting shambler
 * ends in `sim.shamblerGrid`, and one attacking on the camp's ground wakes the camp.
 */
export function moveMonsters(sim: Sim, night: boolean, dusk: boolean, dawn: boolean): void {
  const { monsters } = sim;
  const { state, health } = monsters;
  if (dusk) {
    monsters.duskAt = sim.tick;
    const day = dayIndexAt(sim.tick);
    const planned = sim.strayNight;
    comeOut(sim, day, planned ? (planned.day === day ? planned.strays : 0) : straysOn(sim.seed, day, seasonAt(sim.tick)));
  }
  if (dawn) {
    monsters.dawnAt = sim.tick;
    for (let row = 0; row < monsters.used; row++) if (onTheHunt(state[row]!)) turnBack(sim, row);
  }
  const sunlit = sim.tick - monsters.dawnAt;
  const burns = !night && monsters.dawnAt >= 0 && sunlit > 0 && sunlit % DAYLIGHT_TICKS === 0;
  const listening = night && monsters.alarmAt < monsters.duskAt;
  const { map } = sim;
  const { size } = map;
  const { goal, next, entrances, entranceCount } = sim.flow;
  const { x, y } = monsters;
  clearGrid(sim.shamblerGrid);
  monsters.campAwake = false;
  for (let row = 0; row < monsters.used; row++) {
    const now = state[row];
    if (now === MonsterState.Gone) continue;
    if (now === MonsterState.Looping) {
      // Inline: a call per row raised the benchmark's median tick by 0.04 ms.
      const tile = tileAt(map, x[row]!, y[row]!);
      if (tile === goal) {
        standOnTile(map, monsters, row, entrances[draw(map, monsters, row) % entranceCount]!);
        continue;
      }
      const to = next[tile]!;
      const toX = (to % size) + 0.5;
      const toY = Math.floor(to / size) + 0.5;
      const dx = toX - x[row]!;
      const dy = toY - y[row]!;
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (distance <= MONSTER_STEP) {
        x[row] = toX;
        y[row] = toY;
      } else {
        x[row] = x[row]! + (dx / distance) * MONSTER_STEP;
        y[row] = y[row]! + (dy / distance) * MONSTER_STEP;
      }
      continue;
    }
    if (burns) {
      health[row] = health[row]! - 1;
      if (health[row] === 0) {
        removeMonster(monsters, row);
        continue;
      }
    }
    if (onTheHunt(state[row]!)) aim(sim, row);
    if (state[row] === MonsterState.Attacking) chase(sim, row);
    else shamble(sim, row);
    listShambler(sim, row);
    if (listening && monsters.alarmAt < monsters.duskAt && nearSettlement(sim, x[row]!, y[row]!, ALARM_REACH)) {
      monsters.alarmAt = sim.tick;
      monsters.alarmSide = campSide(sim, x[row]!, y[row]!);
      if (sim.speed > 1) sim.speed = 1;
    }
  }
}

/** After a finished building moved a shambler off its tiles, its trail ends on the tile it stands on now, so it walks on from there. */
export function settleTrail(sim: Sim, row: number): void {
  const { monsters } = sim;
  const length = monsters.trailLength[row]!;
  if (length > 0) monsters.trail[row * TRAIL + length - 1] = tileAt(sim.map, monsters.x[row]!, monsters.y[row]!);
}
