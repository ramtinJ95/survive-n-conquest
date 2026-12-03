// The closed ring of `gate-strays.ts` and `gate-squad.ts`, on seed 7's 256 map: at 08:00 on day 1 the 8 settlers of a new
// game, with food for the year at the camp and `LOGS` logs and `FIREWOOD` firewood on the ground beside it, stand inside a
// square palisade ring `RING` tiles from the camp, its tiles cleared of trees and every segment finished at once. The
// segment at the middle of the west side is a gate, closed at once.
import { finishBuilding } from '../src/sim/building';
import { Building } from '../src/sim/buildings';
import { dateAt } from '../src/sim/calendar';
import { Good, STACK_LIMIT, refreshStack } from '../src/sim/goods';
import { generateMap } from '../src/sim/mapgen';
import { SiteState, SiteSwitch } from '../src/sim/orders';
import { SETTLERS, type Sim, applyCommand, createSim } from '../src/sim/sim';

export const SEED = 7;
export const SIZE = 256;
export const RING = 10;
export const LOGS = 20;
export const FIREWOOD = 60;

export const xy = (tile: number) => `(${tile % SIZE}, ${Math.floor(tile / SIZE)})`;
export const clock = (tick: number) => {
  const { day, minuteOfDay } = dateAt(tick);
  return `day ${day} ${String(Math.floor(minuteOfDay / 60)).padStart(2, '0')}:${String(minuteOfDay % 60).padStart(2, '0')}`;
};

export function ringed(): { sim: Sim; gate: number; segments: number; gaps: number } {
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
