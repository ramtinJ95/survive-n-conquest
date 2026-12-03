import { describe, expect, it } from 'vitest';
import { finishBuilding } from './building';
import { Building } from './buildings';
import { closeGates } from './gates';
import { TileKind } from './map';
import { type OrderCommand, SiteState, SiteSwitch } from './orders';
import { NO_STRAYS, type Population, type Sim, applyCommand, createSim } from './sim';
import { PostKind, createLineScratch, layLine } from './squads';
import { at, mapFrom } from './testMaps';

const SIZE = 40;
const NOBODY: Population = { villagers: 0, monsters: 0, animals: false, strayNight: NO_STRAYS };
const grass = (size = SIZE) => Array.from({ length: size }, () => '.'.repeat(size));

/** An open map with nobody on it, its camp on tile (19, 19). */
function openMap(rows: readonly string[] = grass()): { sim: Sim; cx: number; cy: number } {
  const sim = createSim(mapFrom(rows), NOBODY);
  const cx = sim.camp % SIZE;
  const cy = Math.floor(sim.camp / SIZE);
  expect([cx, cy]).toEqual([19, 19]);
  return { sim, cx, cy };
}

/** Orders a palisade line and finishes every segment it placed. */
function standing(sim: Sim, x0: number, y0: number, x1 = x0, y1 = y0): void {
  const command: OrderCommand = { kind: 'palisade', x0, y0, x1, y1 };
  expect(applyCommand(sim, command)).toMatchObject({ ok: true });
  for (let slot = 0; slot < sim.orders.sites.used; slot++) {
    if (sim.orders.sites.kind[slot] === Building.Palisade && sim.orders.sites.state[slot] === SiteState.Site) finishBuilding(sim, slot);
  }
}

const gate = (sim: Sim, x: number, y: number, which: SiteSwitch = SiteSwitch.Gate) =>
  applyCommand(sim, { kind: 'setSwitch', slot: sim.orders.siteOf[at(sim.map, x, y)]!, switch: which, on: true });

/** The line `layLine` lays from tile (x, y) for `count` men, as [x, y] pairs, and its post. Its room for more tiles than men shows a line laid too long. */
function line(sim: Sim, x: number, y: number, count: number, holder = new Int32Array(SIZE * SIZE).fill(-1)) {
  const out = new Int32Array(count + 6);
  const scratch = createLineScratch();
  const laid = layLine(sim, at(sim.map, x, y), count, holder, out, scratch);
  return { post: scratch.post, tiles: Array.from(out.subarray(0, laid), (tile) => [tile % SIZE, Math.floor(tile / SIZE)]) };
}

describe('the line at the palisade', () => {
  it('takes the inside neighbors of a row from the nearest segment, one to each side in turn', () => {
    const { sim, cx, cy } = openMap();
    standing(sim, cx - 6, cy - 5, cx + 6, cy - 5);
    expect(line(sim, cx, cy - 5, 6)).toEqual({
      post: PostKind.Section,
      tiles: [[cx, cy - 4], [cx - 1, cy - 4], [cx + 1, cy - 4], [cx - 2, cy - 4], [cx + 2, cy - 4], [cx - 3, cy - 4]],
    });
  });

  it('takes the inside neighbors of a column, on its side toward the camp', () => {
    const { sim, cx, cy } = openMap();
    standing(sim, cx - 5, cy - 6, cx - 5, cy + 6);
    expect(line(sim, cx - 6, cy, 4)).toEqual({
      post: PostKind.Section,
      tiles: [[cx - 4, cy], [cx - 4, cy - 1], [cx - 4, cy + 1], [cx - 4, cy - 2]],
    });
  });

  it('takes the neighbor left or right of a diagonal that lies nearer the camp', () => {
    const { sim, cx, cy } = openMap();
    standing(sim, cx - 1, cy - 9, cx + 5, cy - 3);
    expect(line(sim, cx + 2, cy - 6, 4)).toEqual({
      post: PostKind.Section,
      tiles: [[cx + 1, cy - 6], [cx, cy - 7], [cx + 2, cy - 5], [cx - 1, cy - 8]],
    });
  });

  it('takes the opening tiles of a gap first, each with its inside neighbor, then the inside neighbors on', () => {
    const { sim, cx, cy } = openMap();
    standing(sim, cx - 6, cy - 5, cx - 2, cy - 5);
    standing(sim, cx + 1, cy - 5, cx + 6, cy - 5);
    expect(line(sim, cx, cy - 4, 6)).toEqual({
      post: PostKind.Gap,
      tiles: [[cx, cy - 5], [cx, cy - 4], [cx - 1, cy - 5], [cx - 1, cy - 4], [cx + 1, cy - 4], [cx - 2, cy - 4]],
    });
    expect(line(sim, cx, cy - 4, 1).tiles).toEqual([[cx, cy - 5]]);
  });

  it("takes an open gate's own tile first, and passes over a closed gate's", () => {
    const { sim, cx, cy } = openMap();
    standing(sim, cx - 6, cy - 5, cx + 6, cy - 5);
    gate(sim, cx, cy - 5);
    expect(sim.map.kinds[at(sim.map, cx, cy - 5)]).toBe(TileKind.Gate);
    expect(line(sim, cx, cy - 6, 4)).toEqual({ post: PostKind.Gate, tiles: [[cx, cy - 5], [cx, cy - 4], [cx - 1, cy - 4], [cx + 1, cy - 4]] });
    gate(sim, cx, cy - 5, SiteSwitch.Closed);
    expect(closeGates(sim)).toBe(true);
    expect(line(sim, cx, cy - 6, 4)).toEqual({ post: PostKind.Gate, tiles: [[cx, cy - 4], [cx - 1, cy - 4], [cx + 1, cy - 4], [cx - 2, cy - 4]] });
  });

  it('passes over a tile another squad holds and one that is not walkable, and goes on beyond them', () => {
    const rows = grass().map((row, y) => (y === 15 ? `${row.slice(0, 17)}#${row.slice(18)}` : row));
    const { sim, cx, cy } = openMap(rows);
    standing(sim, cx - 6, cy - 5, cx + 6, cy - 5);
    const holder = new Int32Array(SIZE * SIZE).fill(-1);
    holder[at(sim.map, cx + 1, cy - 4)] = 7;
    expect(line(sim, cx, cy - 5, 4, holder).tiles).toEqual([[cx, cy - 4], [cx - 1, cy - 4], [cx + 2, cy - 4], [cx - 3, cy - 4]]);
  });
});

describe('the line on open ground', () => {
  it('runs across the way from the camp, from the chosen tile out to each side in turn', () => {
    const { sim, cx, cy } = openMap();
    expect(line(sim, cx, cy - 8, 5)).toEqual({ post: PostKind.Ground, tiles: [[cx, cy - 8], [cx + 1, cy - 8], [cx - 1, cy - 8], [cx + 2, cy - 8], [cx - 2, cy - 8]] });
    expect(line(sim, cx + 5, cy + 5, 3).tiles).toEqual([[cx + 5, cy + 5], [cx + 4, cy + 6], [cx + 6, cy + 4]]);
  });

  it("runs east to west on the camp's own tile", () => {
    const { sim, cx, cy } = openMap();
    expect(line(sim, cx, cy, 3)).toEqual({ post: PostKind.Ground, tiles: [[cx, cy], [cx + 1, cy], [cx - 1, cy]] });
  });

  it('gives a man left over the walkable tile nearest the chosen tile, equally near ones to the lowest tile', () => {
    const rows = grass().map((row, y) => (y === 11 ? `${'~'.repeat(19)}.${'~'.repeat(20)}` : row));
    const { sim, cx } = openMap(rows);
    expect(line(sim, cx, 11, 4).tiles).toEqual([[cx, 11], [cx, 10], [cx, 12], [cx - 1, 10]]);
  });
});
