import { describe, expect, it } from 'vitest';
import { kindOf, siteX0, siteY0 } from './buildings';
import { TICKS_PER_DAY } from './calendar';
import { gridVillagers } from './grid';
import { generateMap } from './mapgen';
import { nearSettlement } from './monsters';
import { SiteState } from './orders';
import { type Sim, createSim, step } from './sim';
import { VillagerState } from './villagerState';

/** `nearSettlement` as it was before the grid: a scan of every villager, then of the sites. */
function scanned(sim: Sim, x: number, y: number, reach: number): boolean {
  const { villagers } = sim;
  const most = reach * reach;
  for (let id = 0; id < villagers.count; id++) {
    if (villagers.state[id] === VillagerState.Dead) continue;
    const dx = villagers.x[id]! - x;
    const dy = villagers.y[id]! - y;
    if (dx * dx + dy * dy <= most) return true;
  }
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

describe('the grid of villagers', () => {
  it('answers whether a settler stands near a point exactly as a scan of every villager, inside ones counted and dead ones not', () => {
    const sim = createSim(generateMap(7), { villagers: 300, monsters: 0, campFood: 20_000 });
    for (let tick = 0; tick < TICKS_PER_DAY / 2; tick++) step(sim);
    for (let id = 0; id < sim.villagers.count; id += 7) sim.villagers.state[id] = VillagerState.Inside;
    for (let id = 3; id < sim.villagers.count; id += 11) sim.villagers.state[id] = VillagerState.Dead;
    gridVillagers(sim);
    const { size } = sim.map;
    let near = 0;
    let far = 0;
    for (let ty = 0; ty < size; ty += 3) {
      for (let tx = 0; tx < size; tx += 3) {
        for (const reach of [1, 8, 20, 31]) {
          const x = tx + 0.5;
          const y = ty + 0.5;
          const old = scanned(sim, x, y, reach);
          expect(nearSettlement(sim, x, y, reach)).toBe(old);
          if (old) near++;
          else far++;
        }
      }
    }
    expect(near).toBeGreaterThan(100);
    expect(far).toBeGreaterThan(100);
  });
});
