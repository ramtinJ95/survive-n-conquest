import { addToGrid, firstCell, lastCell, nearestInOpen } from './grid';
import { MonsterState, removeMonster } from './monsters';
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

/** Whether a monster row holds a shambler out at night, which attacks and is fought. */
export function onTheHunt(state: number): boolean {
  return state === MonsterState.Walking || state === MonsterState.Attacking;
}

const near = (ax: number, ay: number, bx: number, by: number, reach: number) => (ax - bx) ** 2 + (ay - by) ** 2 <= reach * reach;

/**
 * Picks a hunting shambler's victim. It keeps its target while that villager
 * lives, is not inside, and stands within `SIGHT`. Otherwise it takes the
 * nearest villager in the open within `SIGHT`, and attacks it, or walks on
 * toward the camp when it sees none.
 */
export function aim(sim: Sim, row: number): void {
  const { monsters, villagers } = sim;
  const x = monsters.x[row]!;
  const y = monsters.y[row]!;
  const kept = monsters.target[row]!;
  if (kept >= 0) {
    const state = villagers.state[kept];
    if (state !== VillagerState.Dead && state !== VillagerState.Inside && near(villagers.x[kept]!, villagers.y[kept]!, x, y, SIGHT)) return;
  }
  const target = nearestInOpen(sim, x, y, SIGHT);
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
 * its target within reach, and at the awake camp or while the levy stands each
 * fighting villager strikes its foe within reach, each at most once in its blow's `every` ticks.
 * Every blow of the tick lands before anyone dies, so two fighters can kill
 * each other. Then each villager at 0 health dies, killed by a shambler, and
 * each shambler at 0 is gone.
 */
export function strike(sim: Sim): void {
  const { monsters, villagers, tick } = sim;
  let fell = false;
  const shambler = BLOWS.shambler;
  for (let row = 0; row < monsters.used; row++) {
    if (monsters.state[row] !== MonsterState.Attacking || !ready(monsters.blowAt[row]!, tick, shambler)) continue;
    const target = monsters.target[row]!;
    if (!near(villagers.x[target]!, villagers.y[target]!, monsters.x[row]!, monsters.y[row]!, shambler.reach)) continue;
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
      if (!ready(villagers.blowAt[id]!, tick, blow) || !near(villagers.x[id]!, villagers.y[id]!, monsters.x[foe]!, monsters.y[foe]!, blow.reach)) continue;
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
}

/** Each living villager gains `HEAL` health, up to `VILLAGER_HEALTH`. A step of the dawn. */
export function healWounds(sim: Sim): void {
  const { villagers } = sim;
  for (let id = 0; id < villagers.count; id++) {
    if (villagers.state[id] !== VillagerState.Dead) villagers.health[id] = Math.min(villagers.health[id]! + HEAL, VILLAGER_HEALTH);
  }
}
