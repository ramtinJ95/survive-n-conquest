import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, MeshBasicMaterial, type PerspectiveCamera, Vector3 } from 'three';
import { type TileMap, heightAt } from '../sim/map';
import { SQUAD_MEN } from '../sim/squads';

/** Where the mark goes: a ring of this radius in meters around a map position in tiles. */
export interface MarkPlace {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

const SEGMENTS = 64;
const LIFT = 0.06;
const ACCENT = { meters: 0.08, pixels: 3 };
const EDGE = { meters: 0.05, pixels: 2 };
/** A mark at the farthest zoom still stands this many pixels out from what it marks. */
const MIN_RADIUS_PX = 12;

const ACCENT_COLOR = '#ffd27a';
/** The square on each tile of a selected squad's line: its outer edge this far inside the tile's, its band this wide. */
const LINE_SQUARE = { inset: 0.12, meters: 0.08, pixels: 3, widest: 0.3 };
/** Each side of a line's square is laid in this many pieces, so it follows the ground across a sloped tile. */
const SIDE_STEPS = 4;
const AROUND = 4 * SIDE_STEPS;
const SQUARE_INDICES = AROUND * 6;

/** A flat mesh of `bands` closed bands, each of `steps` pieces between an inner and an outer edge, laid by the caller. */
function bandMesh(color: string, renderOrder: number, bands: number, steps: number): Mesh<BufferGeometry, MeshBasicMaterial> {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(bands * (steps + 1) * 2 * 3), 3));
  const index: number[] = [];
  for (let band = 0; band < bands; band++) {
    for (let i = 0; i < steps; i++) {
      const a = (band * (steps + 1) + i) * 2;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  geometry.setIndex(index);
  const material = new MeshBasicMaterial({
    color,
    side: DoubleSide,
    toneMapped: false,
    fog: false,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const mesh = new Mesh(geometry, material);
  mesh.renderOrder = renderOrder;
  mesh.frustumCulled = false;
  mesh.visible = false;
  return mesh;
}

const ring = (color: string, renderOrder: number) => bandMesh(color, renderOrder, 1, SEGMENTS);

/** The corners of a square of half side 1, in the order its perimeter runs. */
const CORNERS = [-1, -1, 1, -1, 1, 1, -1, 1];

/**
 * A ring on the ground around the selected thing: an accent band over a dark
 * band, so it reads on snow and on grass, by day and at night. Each point of the
 * ring follows the ground, so a house in front hides its back arc. A selected
 * squad's line shows as a square of the accent on each of its tiles, unlit so
 * it reads at midnight.
 */
export function createSelectionMark(map: TileMap) {
  const dark = ring('#1b1f26', 1);
  const accent = ring(ACCENT_COLOR, 2);
  const line = bandMesh(ACCENT_COLOR, 2, SQUAD_MEN, AROUND);
  const half = map.size / 2;
  const center = new Vector3();

  /** Meters per pixel on the screen at a map position, so a band keeps a width in pixels from afar. */
  const metersPerPixel = (x: number, y: number, camera: PerspectiveCamera, viewportHeight: number) => {
    center.set(x - half, heightAt(map, x, y), y - half).applyMatrix4(camera.matrixWorldInverse);
    const depth = Math.max(-center.z, camera.near);
    return (2 * depth * Math.tan((camera.fov * Math.PI) / 360)) / viewportHeight;
  };

  /** Lays square `square` of the line on the tile centered on (x, y), its band from `inner` to `outer` meters from the center. */
  const laySquare = (square: number, x: number, y: number, inner: number, outer: number) => {
    const array = line.geometry.getAttribute('position').array as Float32Array;
    for (let i = 0; i <= AROUND; i++) {
      const side = Math.floor(i / SIDE_STEPS) % 4;
      const t = (i % SIDE_STEPS) / SIDE_STEPS;
      const next = (side + 1) % 4;
      const ux = CORNERS[side * 2]! + (CORNERS[next * 2]! - CORNERS[side * 2]!) * t;
      const uy = CORNERS[side * 2 + 1]! + (CORNERS[next * 2 + 1]! - CORNERS[side * 2 + 1]!) * t;
      for (let edge = 0; edge < 2; edge++) {
        const r = edge === 0 ? inner : outer;
        const px = x + ux * r;
        const py = y + uy * r;
        const at = ((square * (AROUND + 1) + i) * 2 + edge) * 3;
        array[at] = px - half;
        array[at + 1] = heightAt(map, px, py) + LIFT;
        array[at + 2] = py - half;
      }
    }
  };

  const lay = (mesh: Mesh, x: number, y: number, inner: number, outer: number) => {
    const position = mesh.geometry.getAttribute('position') as BufferAttribute;
    const array = position.array as Float32Array;
    for (let i = 0; i <= SEGMENTS; i++) {
      const angle = (i / SEGMENTS) * Math.PI * 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      for (let side = 0; side < 2; side++) {
        const r = side === 0 ? inner : outer;
        const px = x + r * cos;
        const py = y + r * sin;
        const at = (i * 2 + side) * 3;
        array[at] = px - half;
        array[at + 1] = heightAt(map, px, py) + LIFT;
        array[at + 2] = py - half;
      }
    }
    position.needsUpdate = true;
    mesh.visible = true;
  };

  return {
    meshes: [dark, accent, line] as const,
    /** Lays the mark around a place, or hides it for null. Call once a frame, after the camera moved and before the scene renders. */
    show(place: MarkPlace | null, camera: PerspectiveCamera, viewportHeight: number): void {
      if (!place) {
        dark.visible = false;
        accent.visible = false;
        return;
      }
      const { x, y } = place;
      camera.updateMatrixWorld();
      const perMeter = 1 / metersPerPixel(x, y, camera, viewportHeight);
      const radius = Math.max(place.radius, MIN_RADIUS_PX / perMeter);
      const band = Math.max(ACCENT.meters, ACCENT.pixels / perMeter) / 2;
      const edge = Math.max(EDGE.meters, EDGE.pixels / perMeter);
      lay(dark, x, y, radius - band - edge, radius + band + edge);
      lay(accent, x, y, radius - band, radius + band);
    },
    /** Lays a square on each tile of a selected squad's line, up to `SQUAD_MEN`, passing over -1, or hides them for null. Call once a frame, after the camera moved. */
    showLine(tiles: ArrayLike<number> | null, camera: PerspectiveCamera, viewportHeight: number): void {
      let shown = 0;
      camera.updateMatrixWorld();
      for (let at = 0; tiles && at < tiles.length && shown < SQUAD_MEN; at++) {
        const tile = tiles[at]!;
        if (tile < 0) continue;
        const x = (tile % map.size) + 0.5;
        const y = Math.floor(tile / map.size) + 0.5;
        const band = Math.min(Math.max(LINE_SQUARE.meters, LINE_SQUARE.pixels * metersPerPixel(x, y, camera, viewportHeight)), LINE_SQUARE.widest);
        const outer = 0.5 - LINE_SQUARE.inset;
        laySquare(shown++, x, y, outer - band, outer);
      }
      line.geometry.getAttribute('position').needsUpdate = true;
      line.geometry.setDrawRange(0, shown * SQUARE_INDICES);
      line.visible = shown > 0;
    },
  };
}
