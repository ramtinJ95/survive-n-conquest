/** A drag nearer a row or a column than this slope snaps to it, and any other drag to a diagonal: tan 22.5°. */
const TAN_22_5 = Math.SQRT2 - 1;

/** A straight line of tiles from (x, y), along a row, a column, or a diagonal, one step of (dx, dy) a tile. */
export interface Line {
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
  /** Tiles in the line, the first one included. */
  readonly tiles: number;
}

/**
 * The line a drag from tile (x0, y0) to tile (x1, y1) draws: the row, the
 * column, or the diagonal through the first tile that lies nearest the
 * drag's direction, up to the tile of it nearest the second. On a diagonal
 * the halfway tile goes to the longer line. A drag of one tile is a line of one.
 */
export function snapLine(x0: number, y0: number, x1: number, y1: number): Line {
  const across = Math.abs(x1 - x0);
  const down = Math.abs(y1 - y0);
  const dx = Math.sign(x1 - x0);
  const dy = Math.sign(y1 - y0);
  if (down <= across * TAN_22_5) return { x: x0, y: y0, dx, dy: 0, tiles: across + 1 };
  if (across <= down * TAN_22_5) return { x: x0, y: y0, dx: 0, dy, tiles: down + 1 };
  return { x: x0, y: y0, dx, dy, tiles: Math.round((across + down) / 2) + 1 };
}

/** The column of the line's tile at `index`, counted from 0 at its first tile. */
export const lineX = (line: Line, index: number): number => line.x + line.dx * index;

/** The row of the line's tile at `index`. */
export const lineY = (line: Line, index: number): number => line.y + line.dy * index;
