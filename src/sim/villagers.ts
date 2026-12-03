import { AnimalState, MAX_ANIMALS, grazes } from './animals';
import { GROWN_AGE, ageAt } from './aging';
import { nearestDoor } from './buildings';
import { TICKS_PER_SECOND } from './calendar';
import { CAMP_RADIUS } from './camp';
import { LEVY_GROUND, NEVER_STRUCK, VILLAGER_HEALTH, blowReaches, campFoe, villagerBlow } from './combat';
import { isColdNight, isNight } from './daylight';
import { EATING, wantsMeal } from './eating';
import type { FlowField } from './flowField';
import { Good, putDown, putDownHeld } from './goods';
import { NO_HOME, houseOf, loseMember } from './households';
import { loseWorker, works } from './jobs';
import { muster } from './levy';
import { type TileMap, canStep, sideOf, stepAllowed, tileAt, walkable } from './map';
import { hashUnit } from './noise';
import { NAMES, Sex } from './names';
import { COLD, HUNGER, type Need, WARM_SOURCES, eat, lightFire, meetNeed, storeOf, wanting, warmth } from './needs';
import { MonsterState, settleTrail } from './monsters';
import { MAX_PATH, planPath } from './paths';
import type { Sim } from './sim';
import { leaveSquad, marchBack, postTileOf, squadFoe } from './squads';
import { CAMP_STORE } from './stores';
import { endTask, loseTasks, stands, takeTask, taskKind } from './tasks';
import { Cause, Leave, NO_TASK, THINK_GROUPS, VILLAGER_ROWS, VillagerState } from './villagerState';

/** Tiles a villager walks in one tick. */
export const VILLAGER_STEP = 1.5 / TICKS_PER_SECOND;
/** By day an idle villager picks its next point within this many tiles of the camp center, on both axes. */
export const WANDER_REACH = 8;
/** By day a child whose household has a house stays within this many tiles of a door of it, on both axes. */
export const PLAY_REACH = 3;
/** Each villager's spot at the camp lies this many tiles from the camp center. */
const SPOT_RADIUS = 1.5;
/** A spot is kept only when this many even steps along the line from the camp center to it are all allowed. */
const SPOT_CHECKS = 16;

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const SALT = 0x5f1a_7e11;
const NAME_SALT = 0x2a3e_5b07;

/**
 * The villager table. Row `i` of every column belongs to villager `i`, and rows
 * never move, so a row index is a villager id. Every column has `VILLAGER_ROWS`
 * rows, and the first `count` are in use. A row is never used twice, so a dead
 * villager keeps its row. Positions are in tiles.
 */
export interface Villagers {
  /** The rows in use. */
  count: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  /** Where an idle villager walks by day. */
  readonly targetX: Float32Array;
  readonly targetY: Float32Array;
  /** Where the villager stands at the camp through the night. A straight walk from the camp center reaches it. */
  readonly spotX: Float32Array;
  readonly spotY: Float32Array;
  /** One `VillagerState` for each villager. It walks or works only while it holds a task. */
  readonly state: Uint8Array;
  /** How many random numbers each villager has drawn. Each draw hashes the seed, the id, and this count, so no villager's draws depend on another's. */
  readonly draws: Uint32Array;
  /** The task each villager holds: `NO_TASK`, or one more than its kind's index in `TASK_KINDS`. */
  readonly task: Uint8Array;
  /** The tile of the task, such as the tree, the rock, or the unit to carry, or -1. */
  readonly taskTile: Int32Array;
  /** The tile the villager stands on to work its task, or -1. A villager going in holds its door here, or -1 when it stays where it stands. */
  readonly workTile: Int32Array;
  /** The tile a carrying or supplying task takes its unit to, a stockpile place or a site's anchor, or -1. */
  readonly destination: Int32Array;
  /** The store a task takes its unit of food out of, as the camp or a barn for stocking a home, or -1. */
  readonly fromStore: Int16Array;
  /** The store a task brings its unit of food into, a common store or a home, or the workshop a workshop's task is for, or -1. */
  readonly toStore: Int16Array;
  /** The `Good` of the unit each villager carries, or `Good.None`. */
  readonly carried: Uint8Array;
  /** `MAX_PATH` tiles of route to the work tile for each villager, row by row. The villager walks to the center of each in turn. */
  readonly path: Int32Array;
  /** The tiles of route kept. A villager going in with a door and no route has not planned it yet. */
  readonly pathLength: Uint16Array;
  /** The route tile the villager walks to next. It has walked the whole kept route when this equals `pathLength`. */
  readonly pathCursor: Uint16Array;
  /** An index into `NAMES[sex]`. */
  readonly name: Uint16Array;
  /** One `Sex` for each villager. */
  readonly sex: Uint8Array;
  /** The household each villager belongs to. */
  readonly household: Int16Array;
  /**
   * The site slot of the house each villager lives in while its household has
   * none, which is the house it lived in when it paired, or `NO_HOME`. Every
   * other villager lives in its household's house, or at the camp.
   */
  readonly lodging: Int16Array;
  /** The meals each villager missed in a row. */
  readonly missedMeals: Uint8Array;
  /** The cold nights each villager had in a row. */
  readonly coldNights: Uint8Array;
  /** The `Good` a stocking task carries, or `Good.None`. */
  readonly stockGood: Uint8Array;
  /** The `Good` each villager wears, `Good.Clothing` or `Good.None`. It wears it from the moment it puts it on until it dies. */
  readonly worn: Uint8Array;
  /** The site slot of the workplace where each villager holds a place, or -1. Its job is the job of that building's kind. */
  readonly workplace: Int16Array;
  /** When each villager took its place, as a count of `Sim.hires`, so the one that came last is plain. 0 without a place. */
  readonly hired: Uint32Array;
  /** The tick at which each villager was born. A starting settler's lies before tick 0. */
  readonly born: Int32Array;
  /** The whole years each villager lives: it dies of old age at the first dawn at which it is this old. */
  readonly span: Uint8Array;
  /** What each villager died of, `Cause.None` while it lives. */
  readonly cause: Uint8Array;
  /** The tick at which each villager died, or -1 while it lives. */
  readonly diedAt: Int32Array;
  /** 1 while the villager is a child, who does no work. `works` reads it. */
  readonly child: Uint8Array;
  /** The ids of each villager's mother and father, or -1 for a settler the map started with. An id stays valid after the parent's death. */
  readonly mother: Int32Array;
  readonly father: Int32Array;
  /** Each villager's health, `VILLAGER_HEALTH` while it is not wounded. */
  readonly health: Uint8Array;
  /** The tick of each villager's last blow. */
  readonly blowAt: Int32Array;
  /** The shambler row a villager at the awake camp or in the levy fights or walks away from, or -1. */
  readonly foe: Int16Array;
  /** One `Leave` for each villager: why it is away from its place, which it keeps, or `Leave.None`. */
  readonly leave: Uint8Array;
  /** The `Good` each villager fights with, `Good.Spear` or `Good.None`. A man holds a spear from the moment he takes one until he dies. */
  readonly weapon: Uint8Array;
  /** 1 once the villager's meal and night are judged tonight, until the dawn. A villager is judged once a night, wherever the night finds it. */
  readonly judged: Uint8Array;
  /** The row of the squad each levied man serves in, or -1, and his place in it. */
  readonly squad: Int16Array;
  readonly place: Uint8Array;
  /** 1 while a levied man serves at his squad's post, from the tick he takes it up until his tile of the line no longer serves or he leaves his squad. */
  readonly atPost: Uint8Array;
}

function draw(map: TileMap, villagers: Villagers, id: number): number {
  const count = villagers.draws[id]!;
  villagers.draws[id] = count + 1;
  return hashUnit(map.seed ^ SALT, id, count);
}

/** Points the villager at a random walkable spot near the camp, or at where it stands when the spot is not walkable. */
function chooseTarget(map: TileMap, camp: FlowField, villagers: Villagers, id: number): void {
  const { x, y, targetX, targetY } = villagers;
  const edge = map.size - 0.5;
  const campX = (camp.goal % map.size) + 0.5;
  const campY = Math.floor(camp.goal / map.size) + 0.5;
  const tx = Math.fround(Math.min(Math.max(campX + (draw(map, villagers, id) * 2 - 1) * WANDER_REACH, 0.5), edge));
  const ty = Math.fround(Math.min(Math.max(campY + (draw(map, villagers, id) * 2 - 1) * WANDER_REACH, 0.5), edge));
  const reachable = walkable(map, tileAt(map, tx, ty));
  targetX[id] = reachable ? tx : x[id]!;
  targetY[id] = reachable ? ty : y[id]!;
}

/** Whether a straight walk from one point to another stays on land and cuts no blocked corner. */
function clearLine(map: TileMap, fromX: number, fromY: number, toX: number, toY: number): boolean {
  let x = fromX;
  let y = fromY;
  for (let check = 1; check <= SPOT_CHECKS; check++) {
    const nx = fromX + ((toX - fromX) * check) / SPOT_CHECKS;
    const ny = fromY + ((toY - fromY) * check) / SPOT_CHECKS;
    if (!canStep(map, x, y, nx, ny)) return false;
    x = nx;
    y = ny;
  }
  return true;
}

function shuffledNames(seed: number, sex: Sex): Uint16Array {
  const order = Uint16Array.from(NAMES[sex], (_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(hashUnit(seed ^ NAME_SALT, i, sex) * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}

/**
 * The names the seed gives the starting households, indexed by `Sex` and then
 * by household, so no two of a sex are named alike while the names last.
 */
export function startingNames(seed: number): readonly [Uint16Array, Uint16Array] {
  return [shuffledNames(seed, Sex.Woman), shuffledNames(seed, Sex.Man)];
}

/** A villager as it enters the table. `name` is an index into `NAMES[sex]`, `born` a tick, and `span` its life span in whole years. */
export interface NewVillager {
  readonly sex: Sex;
  readonly household: number;
  readonly name: number;
  readonly born: number;
  readonly span: number;
  /** Whether it enters as a child, who does no work. */
  readonly child: boolean;
  /** Its parents' ids, or -1. */
  readonly mother: number;
  readonly father: number;
}

/** An empty table of `VILLAGER_ROWS` rows. `addVillager` adds each villager. */
export function createVillagers(): Villagers {
  const rows = VILLAGER_ROWS;
  const villagers: Villagers = {
    count: 0,
    x: new Float32Array(rows),
    y: new Float32Array(rows),
    targetX: new Float32Array(rows),
    targetY: new Float32Array(rows),
    spotX: new Float32Array(rows),
    spotY: new Float32Array(rows),
    state: new Uint8Array(rows),
    draws: new Uint32Array(rows),
    task: new Uint8Array(rows),
    taskTile: new Int32Array(rows).fill(-1),
    workTile: new Int32Array(rows).fill(-1),
    destination: new Int32Array(rows).fill(-1),
    fromStore: new Int16Array(rows).fill(-1),
    toStore: new Int16Array(rows).fill(-1),
    carried: new Uint8Array(rows),
    path: new Int32Array(rows * MAX_PATH),
    pathLength: new Uint16Array(rows),
    pathCursor: new Uint16Array(rows),
    name: new Uint16Array(rows),
    sex: new Uint8Array(rows),
    household: new Int16Array(rows),
    lodging: new Int16Array(rows).fill(NO_HOME),
    missedMeals: new Uint8Array(rows),
    coldNights: new Uint8Array(rows),
    stockGood: new Uint8Array(rows),
    worn: new Uint8Array(rows),
    workplace: new Int16Array(rows).fill(-1),
    hired: new Uint32Array(rows),
    born: new Int32Array(rows),
    span: new Uint8Array(rows),
    cause: new Uint8Array(rows),
    diedAt: new Int32Array(rows).fill(-1),
    child: new Uint8Array(rows),
    mother: new Int32Array(rows).fill(-1),
    father: new Int32Array(rows).fill(-1),
    health: new Uint8Array(rows),
    blowAt: new Int32Array(rows).fill(NEVER_STRUCK),
    foe: new Int16Array(rows).fill(-1),
    leave: new Uint8Array(rows),
    weapon: new Uint8Array(rows),
    judged: new Uint8Array(rows),
    squad: new Int16Array(rows).fill(-1),
    place: new Uint8Array(rows),
    atPost: new Uint8Array(rows),
  };
  return villagers;
}

/**
 * Adds a villager in the next unused row and returns its id, or -1 when the
 * table is full. It stands idle at its spot around the camp center. A spot
 * that a straight walk from the camp center cannot reach moves to the camp
 * center. This is the one place a villager enters the table.
 */
export function addVillager(villagers: Villagers, map: TileMap, camp: FlowField, settler: NewVillager): number {
  const id = villagers.count;
  if (id >= VILLAGER_ROWS) return -1;
  villagers.count = id + 1;
  const campX = (camp.goal % map.size) + 0.5;
  const campY = Math.floor(camp.goal / map.size) + 0.5;
  const angle = id * GOLDEN_ANGLE;
  const sx = Math.fround(campX + Math.cos(angle) * SPOT_RADIUS);
  const sy = Math.fround(campY + Math.sin(angle) * SPOT_RADIUS);
  const reachable = clearLine(map, campX, campY, sx, sy);
  villagers.spotX[id] = reachable ? sx : campX;
  villagers.spotY[id] = reachable ? sy : campY;
  villagers.x[id] = villagers.targetX[id] = villagers.spotX[id]!;
  villagers.y[id] = villagers.targetY[id] = villagers.spotY[id]!;
  villagers.household[id] = settler.household;
  villagers.sex[id] = settler.sex;
  villagers.name[id] = settler.name;
  villagers.born[id] = settler.born;
  villagers.span[id] = settler.span;
  villagers.child[id] = Number(settler.child);
  villagers.mother[id] = settler.mother;
  villagers.father[id] = settler.father;
  villagers.health[id] = VILLAGER_HEALTH;
  return id;
}

/** One step toward a point. Returns false when the villager is already there or the step is blocked. */
function stepToward(map: TileMap, villagers: Villagers, id: number, toX: number, toY: number): boolean {
  const { x, y } = villagers;
  const dx = toX - x[id]!;
  const dy = toY - y[id]!;
  const distance = Math.sqrt(dx * dx + dy * dy);
  if (distance === 0) return false;
  const arrives = distance <= VILLAGER_STEP;
  const nx = arrives ? toX : Math.fround(x[id]! + (dx / distance) * VILLAGER_STEP);
  const ny = arrives ? toY : Math.fround(y[id]! + (dy / distance) * VILLAGER_STEP);
  if (!canStep(map, x[id]!, y[id]!, nx, ny)) return false;
  x[id] = nx;
  y[id] = ny;
  return true;
}

/** Whether the villager stands on a tile with a walk to the camp. */
function walksHome(sim: Sim, id: number): boolean {
  return sim.flow.next[tileAt(sim.map, sim.villagers.x[id]!, sim.villagers.y[id]!)] !== -1;
}

/** Leaves the villager shut out, on land that closed gates cut off from the camp, with no route and no work tile. */
function shutOut(villagers: Villagers, id: number): void {
  villagers.state[id] = VillagerState.ShutOut;
  villagers.workTile[id] = -1;
  villagers.pathLength[id] = 0;
  villagers.pathCursor[id] = 0;
  villagers.targetX[id] = villagers.x[id]!;
  villagers.targetY[id] = villagers.y[id]!;
}

/**
 * One tick of a villager shut out: he walks the monsters' way in from his
 * tile, toward the camp, and stands where its next tile is a palisade segment
 * or gate, or land he cannot walk. That is where the palisade stops his way to
 * the camp, and he rests there in the open.
 */
function waitAtWall(sim: Sim, id: number): void {
  const { map, monsterFlow, villagers } = sim;
  const next = monsterFlow.next[tileAt(map, villagers.x[id]!, villagers.y[id]!)]!;
  if (next < 0 || sim.segments[next] === 1 || !walkable(map, next)) return;
  stepToward(map, villagers, id, (next % map.size) + 0.5, Math.floor(next / map.size) + 0.5);
}

/** One step along the camp's flow field. A villager with no walk to the camp stays where it stands. */
function stepHome(sim: Sim, id: number): void {
  const { map, flow, villagers } = sim;
  const next = flow.next[tileAt(map, villagers.x[id]!, villagers.y[id]!)]!;
  if (next === -1) return;
  stepToward(map, villagers, id, (next % map.size) + 0.5, Math.floor(next / map.size) + 0.5);
}

/**
 * By day, walks an idle villager toward its target near the camp. One that
 * arrives, or whose step would enter water or rock, picks a new target. One
 * that stands farther from the camp than its targets lie walks back first. A
 * child whose household has a house plays by its door instead.
 */
function idle(sim: Sim, id: number, thinks: boolean): void {
  const { map, flow, villagers } = sim;
  const home = sim.households.home[villagers.household[id]!]!;
  if (home !== NO_HOME && !works(villagers, id)) {
    play(sim, id, home, thinks);
    return;
  }
  const campX = (flow.goal % map.size) + 0.5;
  const campY = Math.floor(flow.goal / map.size) + 0.5;
  if (Math.abs(villagers.x[id]! - campX) > WANDER_REACH || Math.abs(villagers.y[id]! - campY) > WANDER_REACH) {
    stepHome(sim, id);
    return;
  }
  const moved = stepToward(map, villagers, id, villagers.targetX[id]!, villagers.targetY[id]!);
  const arrived = villagers.x[id] === villagers.targetX[id] && villagers.y[id] === villagers.targetY[id];
  if (!moved || arrived) chooseTarget(map, flow, villagers, id);
}

/**
 * By day, a child whose household has a house walks toward a random point
 * within `PLAY_REACH` tiles of the house's door nearest it, which it keeps in
 * its work tile for the day, and picks a new point when it arrives or its step
 * is blocked, or when its point lies farther out, as one from the camp does.
 * One that stands farther from the door, as when its household
 * gained the house that day, plans a route to the door on its think tick and
 * walks it. A child with no walk to a door stands where it is.
 */
function play(sim: Sim, id: number, home: number, thinks: boolean): void {
  const { map, villagers } = sim;
  if (villagers.workTile[id] === -1) {
    villagers.workTile[id] = nearestDoor(sim, home, villagers.x[id]!, villagers.y[id]!);
    villagers.pathLength[id] = 0;
    villagers.pathCursor[id] = 0;
  }
  const door = villagers.workTile[id]!;
  if (door < 0) return;
  const doorX = (door % map.size) + 0.5;
  const doorY = Math.floor(door / map.size) + 0.5;
  if (Math.abs(villagers.x[id]! - doorX) > PLAY_REACH || Math.abs(villagers.y[id]! - doorY) > PLAY_REACH) {
    if (villagers.pathLength[id] === 0 && (!thinks || !planPath(sim, id, door))) return;
    if (!walkRoute(sim, id)) villagers.pathLength[id] = 0;
    return;
  }
  villagers.pathLength[id] = 0;
  const tx0 = villagers.targetX[id]!;
  const ty0 = villagers.targetY[id]!;
  if (Math.abs(tx0 - doorX) <= PLAY_REACH && Math.abs(ty0 - doorY) <= PLAY_REACH) {
    const moved = stepToward(map, villagers, id, tx0, ty0);
    if (moved && (villagers.x[id] !== tx0 || villagers.y[id] !== ty0)) return;
  }
  const tx = Math.fround(doorX + (draw(map, villagers, id) * 2 - 1) * PLAY_REACH);
  const ty = Math.fround(doorY + (draw(map, villagers, id) * 2 - 1) * PLAY_REACH);
  const inside = tx >= 0 && ty >= 0 && tx < map.size && ty < map.size && walkable(map, tileAt(map, tx, ty));
  villagers.targetX[id] = inside ? tx : villagers.x[id]!;
  villagers.targetY[id] = inside ? ty : villagers.y[id]!;
}

/**
 * Walks a levied man toward his foe: straight while nothing blocks the way,
 * and once a building or rock blocks it, along a route to the foe's tile,
 * planned on his think tick and planned again there once the foe has left
 * the tile the route ends on. A route walked to its end is dropped. A posted
 * man, whose tile of the line is `post`, never steps onto a gate but that
 * tile: such a step is blocked, and a route over one is dropped, so where his
 * shortest walk to the foe passes a gate he stands. A man at the camp passes
 * -1 and walks through gates.
 */
function closeIn(sim: Sim, id: number, foeX: number, foeY: number, thinks: boolean, post = -1): void {
  const { map, villagers } = sim;
  const x = villagers.x[id]!;
  const y = villagers.y[id]!;
  if (villagers.pathLength[id] === 0) {
    if ((stepToward(map, villagers, id, foeX, foeY) && offGates(sim, id, post, x, y)) || !thinks) return;
  } else if (!thinks || villagers.workTile[id] === tileAt(map, foeX, foeY)) {
    const walked = walkRoute(sim, id);
    if (!offGates(sim, id, post, x, y) || !walked || atWork(villagers, id)) villagers.pathLength[id] = 0;
    return;
  }
  villagers.workTile[id] = tileAt(map, foeX, foeY);
  if (!planPath(sim, id, villagers.workTile[id]!) || overGate(sim, id, post)) {
    villagers.pathLength[id] = 0;
    return;
  }
  const walked = walkRoute(sim, id);
  if (!offGates(sim, id, post, x, y) || !walked || atWork(villagers, id)) villagers.pathLength[id] = 0;
}

/**
 * Whether a posted man's move from (x, y) kept off every gate but his tile of
 * the line, `post`; a move onto another is taken back. Always true for a man
 * at the camp, whose `post` is -1.
 */
function offGates(sim: Sim, id: number, post: number, x: number, y: number): boolean {
  if (post < 0) return true;
  const { map, villagers } = sim;
  const tile = tileAt(map, villagers.x[id]!, villagers.y[id]!);
  if (sim.segments[tile] !== 1 || tile === post || tile === tileAt(map, x, y)) return true;
  villagers.x[id] = x;
  villagers.y[id] = y;
  return false;
}

/** Whether a posted man's route, past the tile he stands on, passes a gate but his tile of the line, `post`. Never for a man at the camp, whose `post` is -1. */
function overGate(sim: Sim, id: number, post: number): boolean {
  if (post < 0) return false;
  const { path } = sim.villagers;
  const row = id * MAX_PATH;
  for (let at = row + 1; at < row + sim.villagers.pathLength[id]!; at++) {
    const tile = path[at]!;
    if (sim.segments[tile] === 1 && tile !== post) return true;
  }
  return false;
}

/**
 * By night, walks the villager along the camp's flow field to the camp center,
 * where it takes its meal and its night is judged, then keeps the camp there.
 * A villager with no walk to the camp stays where it stands.
 */
function goToCamp(sim: Sim, id: number): void {
  const { map, flow, villagers } = sim;
  const { x, y, state } = villagers;
  if (atCamp(state[id]!)) {
    keepCamp(sim, id);
    return;
  }
  const tile = tileAt(map, x[id]!, y[id]!);
  const centerX = (flow.goal % map.size) + 0.5;
  const centerY = Math.floor(flow.goal / map.size) + 0.5;
  if (tile === flow.goal && x[id] === centerX && y[id] === centerY) {
    state[id] = VillagerState.Settling;
    comeHome(sim, id, CAMP_STORE);
    if (state[id] === VillagerState.Settling) keepCamp(sim, id);
    return;
  }
  stepHome(sim, id);
}

/** Whether the villager reached the camp center tonight and stays at the camp. */
function atCamp(state: number): boolean {
  return state === VillagerState.Settling || state === VillagerState.Fighting || state === VillagerState.Fleeing;
}

/**
 * One tick of a villager at the camp by night. While the camp sleeps it walks
 * straight to its spot and stays there. While the camp is awake and a shambler
 * hunts on its ground, an adult fights it, walking up until its blow reaches
 * it by `blowReaches`, and anyone younger walks away from it to the edge of
 * the camp's disc on the far side of the center.
 */
function keepCamp(sim: Sim, id: number): void {
  const { map, flow, villagers, monsters } = sim;
  const adult = ageAt(villagers, id, sim.tick) >= GROWN_AGE;
  const blow = villagerBlow(villagers, id);
  const foe = monsters.campAwake ? campFoe(sim, id, adult ? blow.reach : Infinity) : -1;
  if (foe < 0) {
    villagers.state[id] = VillagerState.Settling;
    villagers.foe[id] = -1;
    stepToward(map, villagers, id, villagers.spotX[id]!, villagers.spotY[id]!);
    return;
  }
  const foeX = monsters.x[foe]!;
  const foeY = monsters.y[foe]!;
  if (adult) {
    villagers.state[id] = VillagerState.Fighting;
    if (!blowReaches(sim, villagers.x[id]!, villagers.y[id]!, foeX, foeY, blow)) stepToward(map, villagers, id, foeX, foeY);
    return;
  }
  villagers.state[id] = VillagerState.Fleeing;
  const centerX = (flow.goal % map.size) + 0.5;
  const centerY = Math.floor(flow.goal / map.size) + 0.5;
  const awayX = centerX - foeX;
  const awayY = centerY - foeY;
  const away = Math.sqrt(awayX * awayX + awayY * awayY);
  if (away > 0) stepToward(map, villagers, id, Math.fround(centerX + (awayX / away) * CAMP_RADIUS), Math.fround(centerY + (awayY / away) * CAMP_RADIUS));
}

/** Whether the villager's night has begun: on its way, at home or at the camp, or shut out. */
function atNight(state: number): boolean {
  return state === VillagerState.GoingToCamp || atCamp(state) || state === VillagerState.GoingIn || state === VillagerState.Inside || state === VillagerState.ShutOut;
}

/**
 * The number of the region of the land settlers walk, open gates included, that holds a walkable tile, filled by side
 * steps, which reach what walks reach, since a walk cuts a corner only past two walkable tiles. Fills made before the
 * settlers' field last changed, as every change of what they walk changes it, no longer count.
 */
function landOf(sim: Sim, tile: number): number {
  const { map, flow, landRegions: regions } = sim;
  const { region, queue } = regions;
  if (regions.changes !== flow.changes) {
    regions.first = regions.next;
    regions.changes = flow.changes;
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
      if (near < 0 || region[near] === fill || !walkable(map, near)) continue;
      region[near] = fill;
      queue[tail++] = near;
    }
  }
  return fill;
}

/** The region, by `landOf`, of the land a shut-out villager stands on, for `onDoorLand`. */
let doorLand = 0;
/** Whether a door tile lies on the land of `doorLand`, which the villager walks without the settlers' field. */
const onDoorLand = (sim: Sim, tile: number) => walkable(sim.map, tile) && landOf(sim, tile) === doorLand;

/**
 * The door of the villager's house that he goes in by: the nearest with a walk to the camp, or for one that closed
 * gates shut out, the nearest on the land he stands on. -1 when none is.
 */
function doorFor(sim: Sim, id: number, home: number): number {
  const { map, villagers } = sim;
  if (walksHome(sim, id)) return nearestDoor(sim, home, villagers.x[id]!, villagers.y[id]!);
  doorLand = landOf(sim, tileAt(map, villagers.x[id]!, villagers.y[id]!));
  return nearestDoor(sim, home, villagers.x[id]!, villagers.y[id]!, onDoorLand);
}

/** Whether the villager goes in to a door on land that closed gates cut off from the camp, as he stands on. */
function goesInOutside(sim: Sim, id: number): boolean {
  const door = sim.villagers.workTile[id]!;
  return sim.villagers.state[id] === VillagerState.GoingIn && door >= 0 && sim.flow.next[door] === -1;
}

/**
 * Ends the villager's day: it gives its task up and goes in to the house it
 * lives in, or to the camp when it lives in none. One going in picks its door now
 * and plans its route on its think tick. One with no door keeps a work tile of
 * -1 and stays where it stands. One with no walk to the camp, which closed
 * gates shut out, goes in to his house when a door of it lies on his side of
 * them, and otherwise waits at the wall.
 */
export function nightfall(sim: Sim, id: number): void {
  const { villagers } = sim;
  endTask(sim, id);
  const home = houseOf(sim.households, villagers, id);
  const door = home === NO_HOME ? -1 : doorFor(sim, id, home);
  if (!walksHome(sim, id) && door < 0) {
    shutOut(villagers, id);
    return;
  }
  if (home === NO_HOME) {
    villagers.state[id] = VillagerState.GoingToCamp;
    return;
  }
  villagers.state[id] = VillagerState.GoingIn;
  villagers.workTile[id] = door;
  villagers.pathLength[id] = 0;
  villagers.pathCursor[id] = 0;
}

/**
 * The villager's meal, then its night, as it comes home to `store`. The meal
 * comes first, so a villager that freezes tonight has eaten, and one that
 * starves is not judged for the night. A villager already judged tonight, as a
 * levied man dismissed after his night at the camp, keeps that judgement.
 */
function comeHome(sim: Sim, id: number, store: number): void {
  if (sim.villagers.judged[id] === 1) return;
  sim.villagers.judged[id] = 1;
  dine(sim, id, store);
  if (sim.villagers.state[id] !== VillagerState.Dead) judgeNight(sim, id, store);
}

/** Picks again the door of a villager going in who has none, and leaves one with neither a door nor a walk to the camp shut out. */
function retryDoor(sim: Sim, id: number): void {
  const home = houseOf(sim.households, sim.villagers, id);
  const door = home === NO_HOME ? -1 : doorFor(sim, id, home);
  if (door >= 0) {
    sim.villagers.workTile[id] = door;
    sim.villagers.pathLength[id] = 0;
    sim.villagers.pathCursor[id] = 0;
  } else if (!walksHome(sim, id)) shutOut(sim.villagers, id);
}

/** Walks a villager going in toward its door, once it has planned its route on a think tick, and takes it inside there to its meal and its night. */
function goIn(sim: Sim, id: number, thinks: boolean): void {
  const { villagers } = sim;
  const door = villagers.workTile[id]!;
  if (door === -1) return;
  if (villagers.pathLength[id] === 0) {
    if (!thinks) return;
    if (!planPath(sim, id, door)) {
      villagers.workTile[id] = -1;
      return;
    }
  }
  if (!walkRoute(sim, id)) villagers.workTile[id] = -1;
  else if (atWork(villagers, id)) {
    villagers.state[id] = VillagerState.Inside;
    comeHome(sim, id, storeOf(sim, id));
  }
}

/** Counts the need unmet once more, and kills the villager at the count that kills. */
function missNeed(sim: Sim, id: number, need: Need): void {
  const column = need.column(sim.villagers);
  column[id] = column[id]! + 1;
  if (column[id]! < need.diesAt) return;
  sim.tally[need.deaths] += 1;
  die(sim, id, need.cause);
}

/** The villager's meal of the day: it eats, or misses the meal. */
function dine(sim: Sim, id: number, store: number): void {
  if (!eat(sim, id, store)) missMeal(sim, id);
}

function missMeal(sim: Sim, id: number): void {
  sim.tally.missed += 1;
  missNeed(sim, id, HUNGER);
}

/**
 * Judges the villager's night as it comes home to `store`, its house or the
 * camp, or -1 when it never got home. On a cold night the first to come home
 * lights the store's fire when it can, and the villager is warm with
 * `WARM_SOURCES` of its sources of warmth, or has a cold night. Every other
 * night is warm.
 */
export function judgeNight(sim: Sim, id: number, store: number): void {
  if (!isColdNight(sim.tick)) {
    meetNeed(sim, id, COLD);
    return;
  }
  if (store >= 0) lightFire(sim, store);
  if (warmth(sim, id, store, store >= 0 && sim.stores.burning[store] === 1) >= WARM_SOURCES) {
    meetNeed(sim, id, COLD);
    return;
  }
  sim.tally.coldNights += 1;
  missNeed(sim, id, COLD);
}

/**
 * Starts the villager's day where it stands. One that never came home missed
 * its meal, and had its night with no house and no fire. One that came home
 * hungry eats now if the store it came home to has food: the camp for one that
 * slept there, even when its household gained a house in the night, and its
 * house for one inside.
 */
function daybreak(sim: Sim, id: number): void {
  const { villagers } = sim;
  const came = atCamp(villagers.state[id]!) || villagers.state[id] === VillagerState.Inside || villagers.judged[id] === 1;
  villagers.foe[id] = -1;
  villagers.judged[id] = 0;
  if (!came) {
    missMeal(sim, id);
    if (villagers.state[id] !== VillagerState.Dead) judgeNight(sim, id, -1);
  } else if (villagers.missedMeals[id]! > 0) eat(sim, id, villagers.state[id] === VillagerState.Inside ? storeOf(sim, id) : CAMP_STORE);
  if (villagers.state[id] === VillagerState.Dead) return;
  villagers.state[id] = VillagerState.Idle;
  villagers.targetX[id] = villagers.x[id]!;
  villagers.targetY[id] = villagers.y[id]!;
  villagers.workTile[id] = -1;
  villagers.pathLength[id] = 0;
  villagers.pathCursor[id] = 0;
}

/** Whether the villager stands on the center of its work tile, at the end of its route. */
function atWork(villagers: Villagers, id: number): boolean {
  const length = villagers.pathLength[id]!;
  return (
    length > 0 &&
    villagers.pathCursor[id] === length &&
    villagers.path[id * MAX_PATH + length - 1] === villagers.workTile[id]
  );
}

/**
 * Walks the villager one tick along its route, through as many tile centers as
 * the step reaches. A kept route that ends short of the work tile is planned
 * again from where it ends, and one whose next step the land no longer allows,
 * as through a gate that shut since it was planned, from where the villager
 * stands. Returns false when no walk reaches the work tile.
 */
function walkRoute(sim: Sim, id: number): boolean {
  const { map, villagers } = sim;
  const { size } = map;
  const { path, pathCursor, pathLength } = villagers;
  const row = id * MAX_PATH;
  let x = villagers.x[id]!;
  let y = villagers.y[id]!;
  let left = VILLAGER_STEP;
  while (left > 0 && !atWork(villagers, id)) {
    const cursor = pathCursor[id]!;
    if (cursor === pathLength[id] || (cursor > 0 && !stepAllowed(map, path[row + cursor - 1]!, path[row + cursor]!))) {
      if (!planPath(sim, id, villagers.workTile[id]!)) return false;
      continue;
    }
    const tile = path[row + cursor]!;
    const tx = (tile % size) + 0.5;
    const ty = (tile - (tile % size)) / size + 0.5;
    const dx = tx - x;
    const dy = ty - y;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (distance <= left) {
      x = tx;
      y = ty;
      left -= distance;
      pathCursor[id] = cursor + 1;
    } else {
      x += (dx / distance) * left;
      y += (dy / distance) * left;
      left = 0;
    }
    villagers.x[id] = Math.fround(x);
    villagers.y[id] = Math.fround(y);
  }
  return true;
}

/** Ends the villager's task and leaves it waiting where it stands for its next look for work. */
function stopTask(sim: Sim, id: number): void {
  const { villagers } = sim;
  endTask(sim, id);
  villagers.state[id] = VillagerState.Waiting;
  villagers.targetX[id] = villagers.x[id]!;
  villagers.targetY[id] = villagers.y[id]!;
}

/** Ends at once every task that no longer stands, as one under a cancelled order or one a new job does not allow. */
export function stopFallenTasks(sim: Sim): void {
  const { task, count } = sim.villagers;
  for (let id = 0; id < count; id++) {
    if (task[id] !== NO_TASK && !stands(sim, id)) stopTask(sim, id);
  }
}

/** Whether a tile has a walk to the camp, where a villager may stand. */
const reached = (sim: Sim, tile: number) => sim.flow.next[tile] !== -1;
/** Whether a monster may stand on a tile: a walk to the camp in the monsters' field, on no palisade segment or gate. */
const roamed = (sim: Sim, tile: number) => sim.monsterFlow.next[tile] !== -1 && sim.segments[tile] !== 1;
/** Whether an animal may stand on a tile. */
const grazed = (sim: Sim, tile: number) => grazes(sim.map, tile);

/** The tile that `fits` accepts nearest `from`, counted in side steps over tiles of any kind, or -1. */
function nearestFitting(sim: Sim, from: number, fits: (sim: Sim, tile: number) => boolean): number {
  const { size } = sim.map;
  const { queue, reached: seen } = sim.putDownSearch;
  const search = ++sim.putDownSearch.searches;
  seen[from] = search;
  queue[0] = from;
  for (let head = 0, tail = 1; head < tail; head++) {
    const tile = queue[head]!;
    if (fits(sim, tile)) return tile;
    const x = tile % size;
    const y = (tile - x) / size;
    for (let side = 0; side < 4; side++) {
      const neighbor = sideOf(size, x, y, side);
      if (neighbor < 0 || seen[neighbor] === search) continue;
      seen[neighbor] = search;
      queue[tail++] = neighbor;
    }
  }
  return -1;
}

/** Moves a unit that stands on a tile `fits` refuses to the center of the nearest tile it accepts. Returns whether it moved. */
function standOn(sim: Sim, xs: Float32Array, ys: Float32Array, id: number, fits: (sim: Sim, tile: number) => boolean): boolean {
  const { map } = sim;
  const tile = tileAt(map, xs[id]!, ys[id]!);
  if (fits(sim, tile)) return false;
  const to = nearestFitting(sim, tile, fits);
  if (to < 0) return false;
  xs[id] = (to % map.size) + 0.5;
  ys[id] = (to - (to % map.size)) / map.size + 0.5;
  return true;
}

/**
 * Moves a unit, a villager or a monster, that stands on a finished palisade
 * segment to the tile beside it, sharing a side with it, whose walk to the
 * camp is the shortest, so that it comes off on the camp's side. Equally short
 * walks go to the lowest tile. Returns whether it moved; one with no such tile
 * beside it is left to `standOn`.
 */
function stepOffSegment(sim: Sim, xs: Float32Array, ys: Float32Array, id: number): boolean {
  const { map, flow } = sim;
  const { size } = map;
  const tile = tileAt(map, xs[id]!, ys[id]!);
  if (sim.segments[tile] !== 1) return false;
  const x = tile % size;
  const y = (tile - x) / size;
  let best = -1;
  for (let side = 0; side < 4; side++) {
    const near = sideOf(size, x, y, side);
    if (near < 0 || flow.next[near] === -1) continue;
    if (best < 0 || flow.walk[near]! < flow.walk[best]! || (flow.walk[near] === flow.walk[best] && near < best)) best = near;
  }
  if (best < 0) return false;
  xs[id] = (best % size) + 0.5;
  ys[id] = (best - (best % size)) / size + 0.5;
  return true;
}

/** Whether the villager's kept route, from the step it walks now to its end, still goes over walkable tiles past no blocked corner. */
function routeStands(map: TileMap, villagers: Villagers, id: number): boolean {
  const row = id * MAX_PATH;
  const from = Math.max(villagers.pathCursor[id]! - 1, 0);
  const length = villagers.pathLength[id]!;
  if (from < length && !walkable(map, villagers.path[row + from]!)) return false;
  for (let at = from + 1; at < length; at++) {
    if (!stepAllowed(map, villagers.path[row + at - 1]!, villagers.path[row + at]!)) return false;
  }
  return true;
}

/**
 * Settles every unit after tiles stopped settlers, in the tick they did,
 * before the next unit moves. Tasks on land that lost its walk to the camp
 * close. A villager whose task fell, or whose work tile lost its walk, gives
 * the task up. A levied man whose route crossed what closed drops the route.
 *
 * Where a finished building closed them (`moves`), a villager on its tiles, or
 * on the land `closeTiles` marked as cut off with them, as land that reached
 * the camp only across its site, moves to the nearest tile with a walk, and
 * plans its route again, as does one whose route crossed the building or gives
 * the task up. A monster moves to the nearest tile off the palisade
 * with a walk in the monsters' field. A villager or a monster on a palisade
 * segment steps off it to the camp's side, by `stepOffSegment`. An animal on
 * the house moves to the nearest grass or forest. A villager on land that had
 * no walk before, as one a closed gate shut out, or that a palisade segment cut
 * off, stays there.
 *
 * Where gates shut, nobody moves, and nobody plans a route again at once: a
 * route across a shut gate is planned again where its walker meets the gate,
 * by `walkRoute`, since a gate that many routes cross would otherwise plan
 * them all in the tick it shuts.
 */
function leaveClosedLand(sim: Sim, moves: boolean): void {
  const { map, flow, villagers, monsters, animals, lostLand } = sim;
  loseTasks(sim);
  for (let id = 0; id < villagers.count; id++) {
    if (villagers.state[id] === VillagerState.Dead) continue;
    const tile = tileAt(map, villagers.x[id]!, villagers.y[id]!);
    const leaves = moves && (!walkable(map, tile) || lostLand.finish[tile] === lostLand.finishes);
    const moved = leaves && (stepOffSegment(sim, villagers.x, villagers.y, id) || standOn(sim, villagers.x, villagers.y, id, reached));
    if (moved) {
      villagers.targetX[id] = villagers.x[id]!;
      villagers.targetY[id] = villagers.y[id]!;
    }
    if (villagers.task[id] === NO_TASK) {
      if (villagers.leave[id] !== Leave.None && (moved || !routeStands(map, villagers, id))) villagers.pathLength[id] = 0;
      continue;
    }
    const workTile = villagers.workTile[id]!;
    if (!stands(sim, id) || flow.next[workTile] === -1) stopTask(sim, id);
    else if (moves && (moved || !routeStands(map, villagers, id)) && !planPath(sim, id, workTile)) stopTask(sim, id);
  }
  if (!moves) return;
  for (let row = 0; row < monsters.used; row++) {
    const state = monsters.state[row];
    if (state === MonsterState.Gone) continue;
    const moved = stepOffSegment(sim, monsters.x, monsters.y, row) || standOn(sim, monsters.x, monsters.y, row, roamed);
    if (moved && state !== MonsterState.Looping) settleTrail(sim, row);
  }
  for (let row = 0; row < MAX_ANIMALS; row++) if (animals.state[row] !== AnimalState.Gone) standOn(sim, animals.x, animals.y, row, grazed);
}

/** Settles the villagers after closing gates shut, in the tick they shut, by `leaveClosedLand`: tasks on the land cut off end, and nobody moves. */
export function settleShutGates(sim: Sim): void {
  leaveClosedLand(sim, false);
}

/** One tick of a villager that holds a task: it gives the task up when it no longer stands or its kind can no longer follow it, walks its route, then works. */
function doTask(sim: Sim, id: number): void {
  const { villagers } = sim;
  const kind = taskKind(sim, id);
  if (!stands(sim, id) || (kind.follow !== undefined && !kind.follow(sim, id))) {
    stopTask(sim, id);
    return;
  }
  if (!atWork(villagers, id)) {
    villagers.state[id] = VillagerState.Walking;
    if (!walkRoute(sim, id)) {
      stopTask(sim, id);
      return;
    }
    if (!atWork(villagers, id)) return;
  }
  villagers.state[id] = VillagerState.Working;
  // A wanting villager works at half the rate: on even ticks only.
  if (wanting(villagers, id) && (sim.tick & 1) === 1) return;
  if (!kind.work(sim, id)) return;
  stopTask(sim, id);
  if (sim.flow.lostCount > 0) leaveClosedLand(sim, true);
}

/**
 * Starts every villager's day at dawn. It runs before any villager moves, so
 * every dawn meal comes before any villager takes the day's first task, and
 * stocking cannot take it. A levied man's day starts in the levy, and one
 * dismissed in the night after his judgement starts his day as one who came home.
 */
export function breakDay(sim: Sim): void {
  const { state, leave, judged, count } = sim.villagers;
  for (let id = 0; id < count; id++) {
    if (state[id] === VillagerState.Dead) continue;
    if (leave[id] === Leave.Levy) serveDawn(sim, id);
    else if (atNight(state[id]!) || judged[id] === 1) daybreak(sim, id);
  }
}

/**
 * Starts a levied man's day where he stands, still levied. One whose night
 * was never judged missed his meal and had his night with no house and no
 * fire, as a settler who never reached the camp. One who came hungry eats now
 * from the camp, if it has food.
 */
function serveDawn(sim: Sim, id: number): void {
  const { villagers } = sim;
  villagers.foe[id] = -1;
  if (villagers.judged[id] === 0) {
    missMeal(sim, id);
    if (villagers.state[id] !== VillagerState.Dead) judgeNight(sim, id, -1);
  } else if (villagers.missedMeals[id]! > 0) eat(sim, id, CAMP_STORE);
  villagers.judged[id] = 0;
}

/**
 * One tick of a levied man, by day and by night alike. He walks to a hut for a
 * spear while he holds that task, and then serves at the camp, or at his post
 * while his squad is posted and his tile of the line has a walk to the camp.
 * By night a posted man not yet judged marches to the camp center first and
 * is judged there, then goes to his post. The tick his tile stops serving, as
 * a gate the player closes, he is sent back as `unpostSquad` sends his squad,
 * so he marches to the camp before he fights there or is judged. One that closed gates shut out
 * waits at the wall until a gate opens, and the dawn judges him as one never
 * judged.
 */
function serve(sim: Sim, id: number, night: boolean, thinks: boolean): void {
  const { villagers } = sim;
  const { state } = villagers;
  if (villagers.task[id] !== NO_TASK) {
    doTask(sim, id);
    if (villagers.task[id] === NO_TASK && state[id] !== VillagerState.Dead) state[id] = VillagerState.Marching;
    return;
  }
  if (!walksHome(sim, id)) {
    if (state[id] !== VillagerState.ShutOut) shutOut(villagers, id);
    waitAtWall(sim, id);
    return;
  }
  const post = postTileOf(sim, id);
  if (post < 0) {
    if (villagers.atPost[id] === 1) {
      villagers.atPost[id] = 0;
      villagers.foe[id] = -1;
      marchBack(sim, id);
    }
    serveAtCamp(sim, id, night, thinks);
    return;
  }
  villagers.atPost[id] = 1;
  if (night && villagers.judged[id] === 0) {
    villagers.pathLength[id] = 0;
    if (!marchToCenter(sim, id)) return;
    comeHome(sim, id, CAMP_STORE);
    if (state[id] === VillagerState.Dead) return;
  }
  holdPost(sim, id, post, thinks);
}

/**
 * A posted man fights his foe by `squadFoe`, standing while his blow reaches
 * it and closing in while it does not. With none he walks to his tile of the
 * line by the settlers' ways, on a route planned on his think tick, and
 * stands on its center.
 */
function holdPost(sim: Sim, id: number, post: number, thinks: boolean): void {
  const { map, villagers, monsters } = sim;
  const foe = squadFoe(sim, id);
  if (foe >= 0) {
    villagers.state[id] = VillagerState.Fighting;
    const foeX = monsters.x[foe]!;
    const foeY = monsters.y[foe]!;
    if (!blowReaches(sim, villagers.x[id]!, villagers.y[id]!, foeX, foeY, villagerBlow(villagers, id))) closeIn(sim, id, foeX, foeY, thinks, post);
    return;
  }
  const postX = (post % map.size) + 0.5;
  const postY = (post - (post % map.size)) / map.size + 0.5;
  if (villagers.workTile[id] !== post) {
    villagers.workTile[id] = post;
    villagers.pathLength[id] = 0;
  }
  if (villagers.x[id] !== postX || villagers.y[id] !== postY) {
    villagers.state[id] = VillagerState.Posting;
    if (villagers.pathLength[id] === 0 && (!thinks || !planPath(sim, id, post))) return;
    if (!walkRoute(sim, id)) villagers.pathLength[id] = 0;
    if (villagers.x[id] !== postX || villagers.y[id] !== postY) return;
  }
  villagers.state[id] = VillagerState.Standing;
  villagers.pathLength[id] = 0;
}

/**
 * A levied man marches along the camp's flow field to the camp center and
 * stands at the camp. There he takes his meal and his night the first tick of
 * the night that finds him there, as a settler who sleeps at the camp, and
 * fights on the levy's ground.
 */
function serveAtCamp(sim: Sim, id: number, night: boolean, thinks: boolean): void {
  const { state } = sim.villagers;
  if (state[id] !== VillagerState.Standing && state[id] !== VillagerState.Fighting) {
    if (!marchToCenter(sim, id)) return;
    state[id] = VillagerState.Standing;
  }
  if (night && sim.villagers.judged[id] === 0) {
    comeHome(sim, id, CAMP_STORE);
    if (state[id] === VillagerState.Dead) return;
  }
  standGround(sim, id, thinks);
}

/** One tick of a levied man marching along the camp's flow field to the camp center. Returns whether he stands on the center. */
function marchToCenter(sim: Sim, id: number): boolean {
  const { map, flow, villagers } = sim;
  villagers.state[id] = VillagerState.Marching;
  const centerX = (flow.goal % map.size) + 0.5;
  const centerY = Math.floor(flow.goal / map.size) + 0.5;
  if (villagers.x[id] === centerX && villagers.y[id] === centerY) return true;
  stepHome(sim, id);
  return false;
}

/**
 * A levied man at the camp fights the hunting shambler nearest him within
 * `LEVY_GROUND` tiles of the camp center, walking up until his blow reaches
 * it by `blowReaches`. With none there he walks back to the camp along its
 * flow field, then to his spot. He does not chase a shambler off the ground.
 */
function standGround(sim: Sim, id: number, thinks: boolean): void {
  const { map, flow, villagers, monsters } = sim;
  const blow = villagerBlow(villagers, id);
  const foe = campFoe(sim, id, blow.reach, LEVY_GROUND);
  if (foe >= 0) {
    villagers.state[id] = VillagerState.Fighting;
    const foeX = monsters.x[foe]!;
    const foeY = monsters.y[foe]!;
    if (!blowReaches(sim, villagers.x[id]!, villagers.y[id]!, foeX, foeY, blow)) closeIn(sim, id, foeX, foeY, thinks);
    return;
  }
  villagers.pathLength[id] = 0;
  villagers.state[id] = VillagerState.Standing;
  const centerX = (flow.goal % map.size) + 0.5;
  const centerY = Math.floor(flow.goal / map.size) + 0.5;
  if ((villagers.x[id]! - centerX) ** 2 + (villagers.y[id]! - centerY) ** 2 > CAMP_RADIUS * CAMP_RADIUS) stepHome(sim, id);
  else stepToward(map, villagers, id, villagers.spotX[id]!, villagers.spotY[id]!);
}

/**
 * Moves every villager one tick. By day an idle villager looks for work on the
 * tick of its group and wanders near the camp until it finds some. On the same
 * tick a villager that wants a meal gives up any task but its meal, so it goes
 * to eat first. At dusk a villager gives its task up at once. One whose
 * household has a house sets out for it on the tick of its group and goes in.
 * The others walk to their spots at the camp. The choice is made only at dusk, so a home gained in the night
 * is first used the next night. A villager on land that closed gates cut off
 * from the camp is shut out: he looks for no work, since none he could reach is
 * open, and waits at the wall by day and by night, until a gate opens and he
 * goes on with his day or home for the night. At dawn every villager is idle again where it
 * stands, so one that was inside comes out on the tile it went in on. While the
 * levy stands it musters first, and each levied man serves in it instead.
 */
export function moveVillagers(sim: Sim, night: boolean): void {
  const { state, task, leave, count } = sim.villagers;
  const group = sim.tick % THINK_GROUPS;
  if (sim.levy.stands) muster(sim);
  for (let id = 0; id < count; id++) {
    if (state[id] === VillagerState.Dead) continue;
    if (leave[id] !== Leave.None) {
      serve(sim, id, night, id % THINK_GROUPS === group);
      continue;
    }
    if (night) {
      const now = state[id]!;
      const thinks = id % THINK_GROUPS === group;
      // One shut out chooses his night at the dusk, and again on his think tick while he has a house, as a gate may have opened toward it; one going in with no door looks again on his think tick too.
      const dusk = !isNight(sim.tick - 1);
      const shutOutLooks = now === VillagerState.ShutOut && (dusk || walksHome(sim, id) || (thinks && houseOf(sim.households, sim.villagers, id) !== NO_HOME));
      if (!atNight(now) || shutOutLooks) nightfall(sim, id);
      else if (now === VillagerState.GoingIn && thinks && sim.villagers.workTile[id] === -1) retryDoor(sim, id);
      else if ((now === VillagerState.GoingIn || now === VillagerState.GoingToCamp) && !walksHome(sim, id) && !goesInOutside(sim, id)) shutOut(sim.villagers, id);
      if (state[id] === VillagerState.GoingIn) goIn(sim, id, thinks);
      else if (state[id] === VillagerState.ShutOut) waitAtWall(sim, id);
      else if (state[id] !== VillagerState.Inside) goToCamp(sim, id);
      continue;
    }
    const thinks = id % THINK_GROUPS === group;
    if (thinks && wantsMeal(sim, id) && task[id] !== NO_TASK && taskKind(sim, id) !== EATING) stopTask(sim, id);
    const free = state[id] === VillagerState.Idle || state[id] === VillagerState.Waiting || state[id] === VillagerState.ShutOut;
    if (free && thinks) {
      if (!walksHome(sim, id)) shutOut(sim.villagers, id);
      else state[id] = takeTask(sim, id) ? VillagerState.Walking : VillagerState.Idle;
    }
    if (state[id] === VillagerState.Idle) idle(sim, id, thinks);
    else if (state[id] === VillagerState.ShutOut) waitAtWall(sim, id);
    else if (state[id] !== VillagerState.Waiting) doTask(sim, id);
  }
}

/**
 * Removes the villager from the map for good, of `cause`, at this tick. It
 * gives its task up, as a cancelled one, and puts down what it carries and its
 * spear, and its leave ends, which empties its place in its squad. Its
 * row stays, so ids and households hold. Its place at a workplace opens to the
 * nearest villager without a job. When it was its household's last member, the house goes to
 * the next household without one. When it was the last villager, the
 * settlement has died out.
 */
export function die(sim: Sim, id: number, cause: Cause): void {
  const { villagers } = sim;
  endTask(sim, id);
  if (villagers.carried[id] !== Good.None) putDownHeld(sim, id);
  if (villagers.weapon[id] !== Good.None && putDown(sim, tileAt(sim.map, villagers.x[id]!, villagers.y[id]!), Good.Spear, 1)) villagers.weapon[id] = Good.None;
  leaveSquad(sim, id);
  villagers.leave[id] = Leave.None;
  villagers.state[id] = VillagerState.Dead;
  villagers.cause[id] = cause;
  villagers.diedAt[id] = sim.tick;
  sim.tally.died += 1;
  sim.thisYear.died += 1;
  sim.living -= 1;
  loseWorker(sim, id);
  loseMember(sim.households, villagers, id);
  if (sim.living === 0) sim.over = true;
}
