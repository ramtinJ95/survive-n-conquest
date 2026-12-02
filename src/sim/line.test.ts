import { describe, expect, it } from 'vitest';
import { type Line, lineX, lineY, snapLine } from './line';

const tilesOf = (line: Line) => Array.from({ length: line.tiles }, (_, index) => [lineX(line, index), lineY(line, index)]);

describe('a drag of the palisade tool', () => {
  it('snaps to a row from the tile it went down on, up to the column it came up on', () => {
    expect(tilesOf(snapLine(2, 3, 6, 4))).toEqual([
      [2, 3],
      [3, 3],
      [4, 3],
      [5, 3],
      [6, 3],
    ]);
  });

  it('snaps to a column, in the direction of the drag', () => {
    expect(tilesOf(snapLine(5, 5, 4, 2))).toEqual([
      [5, 5],
      [5, 4],
      [5, 3],
      [5, 2],
    ]);
  });

  it('snaps to either diagonal', () => {
    expect(tilesOf(snapLine(1, 1, 4, 4))).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
      [4, 4],
    ]);
    expect(tilesOf(snapLine(4, 1, 1, 4))).toEqual([
      [4, 1],
      [3, 2],
      [2, 3],
      [1, 4],
    ]);
    expect(tilesOf(snapLine(3, 3, 1, 1))).toEqual([
      [3, 3],
      [2, 2],
      [1, 1],
    ]);
  });

  it('is a line of one tile when it comes up on the tile it went down on', () => {
    expect(tilesOf(snapLine(7, 9, 7, 9))).toEqual([[7, 9]]);
  });

  it('between two snaps takes the nearer, by the slope of 22.5 degrees', () => {
    expect(snapLine(0, 0, 5, 2)).toEqual({ x: 0, y: 0, dx: 1, dy: 0, tiles: 6 });
    expect(snapLine(0, 0, 5, 3)).toEqual({ x: 0, y: 0, dx: 1, dy: 1, tiles: 5 });
    expect(snapLine(0, 0, 2, 5)).toEqual({ x: 0, y: 0, dx: 0, dy: 1, tiles: 6 });
    expect(snapLine(0, 0, 3, 5)).toEqual({ x: 0, y: 0, dx: 1, dy: 1, tiles: 5 });
  });

  it('on a diagonal ends at the tile nearest the one it came up on, the longer line at halfway', () => {
    expect(snapLine(0, 0, 2, 1)).toEqual({ x: 0, y: 0, dx: 1, dy: 1, tiles: 3 });
    expect(snapLine(0, 0, -6, 4)).toEqual({ x: 0, y: 0, dx: -1, dy: 1, tiles: 6 });
  });
});
