import type { Sim } from './sim';
import { VillagerState } from './villagerState';

/** The side of a cell of a grid, in tiles. */
export const CELL = 8;

/**
 * A spatial index of the rows of a table, built anew each tick: the first row
 * in each cell, and after each row the next in the same cell, or -1. A row's
 * cell is where it stood when the grid was built.
 */
export interface Grid {
  /** Cells along each side of the map. */
  readonly cells: number;
  readonly head: Int32Array;
  readonly next: Int32Array;
  /** How many times the grid was cleared to be built anew, so that a list read from it can tell which build it read. */
  builds: number;
}

export function createGrid(mapSize: number, rows: number): Grid {
  const cells = Math.ceil(mapSize / CELL);
  return { cells, head: new Int32Array(cells * cells).fill(-1), next: new Int32Array(rows).fill(-1), builds: 0 };
}

export function clearGrid(grid: Grid): void {
  grid.head.fill(-1);
  grid.builds++;
}

export function addToGrid(grid: Grid, row: number, x: number, y: number): void {
  const cell = Math.floor(y / CELL) * grid.cells + Math.floor(x / CELL);
  grid.next[row] = grid.head[cell]!;
  grid.head[cell] = row;
}

/** The first and the last cell, along one axis, that a reach around a coordinate covers. */
export const firstCell = (v: number, reach: number) => Math.max(Math.floor((v - reach) / CELL), 0);
export const lastCell = (grid: Grid, v: number, reach: number) => Math.min(Math.floor((v + reach) / CELL), grid.cells - 1);

/** Lists every living villager, inside a house or not, in `sim.villagerGrid`. */
export function gridVillagers(sim: Sim): void {
  const { villagerGrid: grid, villagers } = sim;
  clearGrid(grid);
  for (let id = 0; id < villagers.count; id++) if (villagers.state[id] !== VillagerState.Dead) addToGrid(grid, id, villagers.x[id]!, villagers.y[id]!);
}

/**
 * The villager not inside a house nearest a point within `reach` tiles, or -1,
 * among those that `takes`, when given, takes for a searcher at that point.
 * Equally near villagers go to the lowest id.
 */
export function nearestInOpen(sim: Sim, x: number, y: number, reach: number, takes: ((sim: Sim, x: number, y: number, id: number) => boolean) | null = null): number {
  const { villagerGrid: grid, villagers } = sim;
  const { head, next, cells } = grid;
  const cx1 = lastCell(grid, x, reach);
  const cy1 = lastCell(grid, y, reach);
  let best = -1;
  let bestDistance = reach * reach;
  for (let cy = firstCell(y, reach); cy <= cy1; cy++) {
    for (let cx = firstCell(x, reach); cx <= cx1; cx++) {
      for (let id = head[cy * cells + cx]!; id >= 0; id = next[id]!) {
        if (villagers.state[id] === VillagerState.Inside) continue;
        const dx = villagers.x[id]! - x;
        const dy = villagers.y[id]! - y;
        const distance = dx * dx + dy * dy;
        if (distance < bestDistance || (distance === bestDistance && (best < 0 || id < best))) {
          if (takes !== null && !takes(sim, x, y, id)) continue;
          best = id;
          bestDistance = distance;
        }
      }
    }
  }
  return best;
}

/** Whether a living villager, inside a house or not, stands within `reach` tiles of a point. */
export function villagerWithin(sim: Sim, x: number, y: number, reach: number): boolean {
  const { villagerGrid: grid, villagers } = sim;
  const { head, next, cells } = grid;
  const most = reach * reach;
  const cx1 = lastCell(grid, x, reach);
  const cy1 = lastCell(grid, y, reach);
  for (let cy = firstCell(y, reach); cy <= cy1; cy++) {
    for (let cx = firstCell(x, reach); cx <= cx1; cx++) {
      for (let id = head[cy * cells + cx]!; id >= 0; id = next[id]!) {
        const dx = villagers.x[id]! - x;
        const dy = villagers.y[id]! - y;
        if (dx * dx + dy * dy <= most) return true;
      }
    }
  }
  return false;
}
