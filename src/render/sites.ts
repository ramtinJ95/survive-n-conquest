import {
  BoxGeometry,
  type BufferGeometry,
  DoubleSide,
  InstancedBufferAttribute,
  InstancedMesh,
  type Material,
  MeshBasicMaterial,
  MeshDepthMaterial,
  Object3D,
  RGBADepthPacking,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BUILDINGS, Building, type BuildingName, SEGMENT_HEALTH, kindOf, siteMidX, siteMidY, siteX0, siteY0 } from '../sim/buildings';
import { TileKind, type TileMap } from '../sim/map';
import { MAX_SITES, type Orders, SiteState, SiteSwitch, type Sites, switchedOn } from '../sim/orders';
import {
  BARN_LOOK,
  FARM_LOOK,
  GATE_LOOK,
  HUT_LOOK,
  LODGE_LOOK,
  PALISADE_LOOK,
  SPEARMAKER_LOOK,
  type Shapes,
  TAILOR_LOOK,
  WOODSHED_LOOK,
  barnShape,
  colored,
  farmShape,
  hutShape,
  lodgeShape,
  palisadeShape,
  shapeMaterial,
  spearmakerShape,
  tailorShape,
  woodshedShape,
} from './shapes';

/** A building stands on a footing of grey stone that reaches this far below its floor, past the lowest tile of its footprint. */
const FOOTING = { color: 0x8d8a82, depth: 1.8, inset: 0.05 };

/**
 * A site under work stands in a scaffold of poles and rails around its walls, so a building that is half up reads as
 * building work and not as a low building. The poles are the light timber of the house model, this thick, and reach
 * this share of its height.
 */
const SCAFFOLD = { color: 0x855637, thickness: 0.09, height: 0.85, rails: [0.45, 0.95], out: 0.1 };

function scaffoldGeometry(minX: number, maxX: number, minZ: number, maxZ: number, top: number): BufferGeometry {
  const { color, thickness, rails, out } = SCAFFOLD;
  const height = top * SCAFFOLD.height;
  const [left, right] = [minX - out, maxX + out];
  const middle = (minZ + maxZ) / 2;
  const poles = [left, right].flatMap((x) => [minZ, middle, maxZ].map((z) => new BoxGeometry(thickness, height, thickness).translate(x, height / 2, z)));
  const rings = rails.flatMap((share) => [
    ...[left, right].map((x) => new BoxGeometry(thickness, thickness, maxZ - minZ).translate(x, height * share, middle)),
    ...[minZ, maxZ].map((z) => new BoxGeometry(right - left, thickness, thickness).translate((left + right) / 2, height * share, z)),
  ]);
  return mergeGeometries([...poles, ...rings].map((part) => colored(part, color)));
}

/**
 * The walls go up first and the roof closes last: the walls take this share of the building work. A house cut through
 * its roof shows the flat underside of the thatch and reads as a low hut.
 */
const WALLS_WORK = 0.8;

/** The share of a building's height that stands at a share of its work, for walls that are `walls` of its height. */
function heightShareAt(workShare: number, walls: number): number {
  return workShare <= WALLS_WORK
    ? (workShare / WALLS_WORK) * walls
    : walls + ((workShare - WALLS_WORK) / (1 - WALLS_WORK)) * (1 - walls);
}

const DECLARED = 'attribute float rise;\nvarying float vOverRise;';
const MEASURED = 'vOverRise = position.y - rise;';
const CUT = 'if (vOverRise > 0.0) discard;';

function cutAboveRise<M extends Material>(material: M): M {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${DECLARED}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${MEASURED}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vOverRise;')
      .replace('#include <clipping_planes_fragment>', `${CUT}\n#include <clipping_planes_fragment>`);
    if (!shader.vertexShader.includes(MEASURED) || !shader.fragmentShader.includes(CUT)) {
      throw new Error('three.js changed the shader that the rising house cuts');
    }
  };
  return material;
}

function instanced(name: string, geometry: BufferGeometry, material: Material): InstancedMesh {
  const mesh = new InstancedMesh(geometry, material, MAX_SITES);
  mesh.name = name;
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** What a kind of building is drawn as: its shape, the box its walls stand in, and the share of its height its walls take. */
interface Look {
  readonly shape: BufferGeometry;
  readonly walls: { readonly minX: number; readonly maxX: number; readonly minZ: number; readonly maxZ: number; readonly share: number };
}

/** The house model's walls are this share of its height. */
const HOUSE_WALLS = 0.49;

function looks(shapes: Shapes): Readonly<Record<Building, Look>> {
  shapes.house.computeBoundingBox();
  const { min, max } = shapes.house.boundingBox!;
  const hut = hutShape();
  hut.computeBoundingBox();
  const half = HUT_LOOK.side / 2;
  const hutWalls = 2 * HUT_LOOK.log * HUT_LOOK.courses;
  const barn = barnShape();
  barn.computeBoundingBox();
  const barnX = BARN_LOOK.width / 2;
  const barnZ = BARN_LOOK.depth / 2;
  const lodge = lodgeShape();
  lodge.computeBoundingBox();
  const lodgeHalf = LODGE_LOOK.side / 2;
  const woodshed = woodshedShape();
  woodshed.computeBoundingBox();
  const shedHalf = WOODSHED_LOOK.side / 2;
  const tailor = tailorShape();
  tailor.computeBoundingBox();
  const tailorHalf = TAILOR_LOOK.radius;
  const farm = farmShape();
  farm.computeBoundingBox();
  const farmHalf = FARM_LOOK.side / 2;
  const spearmaker = spearmakerShape();
  spearmaker.computeBoundingBox();
  const spearHalf = SPEARMAKER_LOOK.side / 2;
  const palisade = palisadeShape();
  palisade.computeBoundingBox();
  const stakeHalf = PALISADE_LOOK.side / 2;
  return {
    [Building.House]: { shape: shapes.house, walls: { minX: min.x, maxX: max.x, minZ: min.z, maxZ: max.z, share: HOUSE_WALLS } },
    [Building.Hut]: { shape: hut, walls: { minX: -half, maxX: half, minZ: -half, maxZ: half, share: hutWalls / hut.boundingBox!.max.y } },
    [Building.Barn]: { shape: barn, walls: { minX: -barnX, maxX: barnX, minZ: -barnZ, maxZ: barnZ, share: BARN_LOOK.walls / barn.boundingBox!.max.y } },
    [Building.Lodge]: {
      shape: lodge,
      walls: { minX: -lodgeHalf, maxX: lodgeHalf, minZ: -lodgeHalf, maxZ: lodgeHalf, share: LODGE_LOOK.front / lodge.boundingBox!.max.y },
    },
    [Building.Woodshed]: {
      shape: woodshed,
      walls: { minX: -shedHalf, maxX: shedHalf, minZ: -shedHalf, maxZ: shedHalf, share: WOODSHED_LOOK.back / woodshed.boundingBox!.max.y },
    },
    [Building.Tailor]: {
      shape: tailor,
      walls: { minX: -tailorHalf, maxX: tailorHalf, minZ: -tailorHalf, maxZ: tailorHalf, share: TAILOR_LOOK.walls / tailor.boundingBox!.max.y },
    },
    [Building.Farm]: { shape: farm, walls: { minX: -farmHalf, maxX: farmHalf, minZ: -farmHalf, maxZ: farmHalf, share: FARM_LOOK.walls / farm.boundingBox!.max.y } },
    [Building.Spearmaker]: {
      shape: spearmaker,
      walls: { minX: -spearHalf, maxX: spearHalf, minZ: -spearHalf, maxZ: spearHalf, share: SPEARMAKER_LOOK.walls / spearmaker.boundingBox!.max.y },
    },
    [Building.Palisade]: {
      shape: palisade,
      walls: { minX: -stakeHalf, maxX: stakeHalf, minZ: -stakeHalf, maxZ: stakeHalf, share: PALISADE_LOOK.height / palisade.boundingBox!.max.y },
    },
  };
}

/**
 * The mark of a damaged palisade segment: a band round its stakes, centered on
 * its rail, that grows from `least` to `most` tall with the share of its health
 * lost. It is unlit and drawn past the fog, so it keeps its color at midnight
 * and at the farthest view.
 */
const DAMAGE_MARK = { color: '#ff2b1c', out: 0.06, least: 0.15, most: 1.3 };

function damageMarks(): InstancedMesh {
  const { color, out } = DAMAGE_MARK;
  const side = PALISADE_LOOK.side + 2 * out;
  const mesh = new InstancedMesh(new BoxGeometry(side, 1, side), new MeshBasicMaterial({ color, toneMapped: false, fog: false }), MAX_SITES);
  mesh.name = 'palisade-damage';
  mesh.count = 0;
  mesh.frustumCulled = false;
  return mesh;
}

/** One of the marks of the gates, unlit and past the fog like the damage mark, at most one on each gate. */
function gateMarks(name: string, { length, height, depth }: { readonly length: number; readonly height: number; readonly depth: number }): InstancedMesh {
  const material = new MeshBasicMaterial({ color: GATE_LOOK.color, toneMapped: false, fog: false });
  const mesh = new InstancedMesh(new BoxGeometry(length, height, depth), material, MAX_SITES);
  mesh.name = name;
  mesh.count = 0;
  mesh.frustumCulled = false;
  return mesh;
}

/** The open gates' segments, each without its middle stakes, on the footing a segment stands on. */
function openGates(): InstancedMesh {
  const half = PALISADE_LOOK.side / 2;
  const footing = new BoxGeometry(2 * (half - FOOTING.inset), FOOTING.depth, 2 * (half - FOOTING.inset)).translate(0, -FOOTING.depth / 2, 0);
  const material = shapeMaterial();
  material.side = DoubleSide;
  return instanced('palisade-open-gates', mergeGeometries([palisadeShape(true), colored(footing, FOOTING.color)]), material);
}

/** Whether a palisade segment, a site or finished, stands on the tile (x, y). */
function palisadeOn(orders: Orders, x: number, y: number): boolean {
  const { size, siteOf, sites } = orders;
  if (x < 0 || y < 0 || x >= size || y >= size) return false;
  const slot = siteOf[y * size + x]!;
  return slot >= 0 && sites.kind[slot] === Building.Palisade && sites.state[slot] !== SiteState.Free;
}

/** Whether the palisade runs along z through the segment in `slot`: it does when a segment stands north or south of it and none east or west. */
function runsAlongZ(orders: Orders, slot: number): boolean {
  const x = siteX0(orders.sites, slot);
  const y = siteY0(orders.sites, slot);
  if (palisadeOn(orders, x - 1, y) || palisadeOn(orders, x + 1, y)) return false;
  return palisadeOn(orders, x, y - 1) || palisadeOn(orders, x, y + 1);
}

/** One kind's building and scaffold meshes, and the height above which a finished one is never cut. */
function meshesOf(name: BuildingName, { shape, walls }: Look) {
  shape.computeBoundingBox();
  const top = shape.boundingBox!.max.y;
  const footing = new BoxGeometry(walls.maxX - walls.minX - 2 * FOOTING.inset, FOOTING.depth, walls.maxZ - walls.minZ - 2 * FOOTING.inset);
  const geometry = mergeGeometries([
    shape,
    colored(footing.translate((walls.minX + walls.maxX) / 2, -FOOTING.depth / 2, (walls.minZ + walls.maxZ) / 2), FOOTING.color),
  ]);
  const rise = new InstancedBufferAttribute(new Float32Array(MAX_SITES), 1);
  geometry.setAttribute('rise', rise);
  const material = cutAboveRise(shapeMaterial());
  material.side = DoubleSide;
  const building = instanced(`${name}s`, geometry, material);
  building.customDepthMaterial = cutAboveRise(new MeshDepthMaterial({ depthPacking: RGBADepthPacking, side: DoubleSide }));
  const scaffold = instanced(`${name}-scaffolds`, scaffoldGeometry(walls.minX, walls.maxX, walls.minZ, walls.maxZ, top), shapeMaterial());
  return { building, scaffold, rise, top, walls: walls.share, count: 0, underWork: 0 };
}

/** The height a building's floor lies at: the highest tile of its footprint. */
export function floorOf(map: TileMap, sites: Sites, slot: number): number {
  const { side } = kindOf(sites, slot);
  const x0 = siteX0(sites, slot);
  const y0 = siteY0(sites, slot);
  let highest = -Infinity;
  for (let y = y0; y < y0 + side; y++) {
    for (let x = x0; x < x0 + side; x++) highest = Math.max(highest, map.heights[y * map.size + x]!);
  }
  return highest;
}

/**
 * Draws every building of each kind, finished or not, as one instanced mesh,
 * and the scaffolds of its sites under work as another. A building on a site
 * rises from its footing inside its scaffold with the share of the building
 * work done, so the progress reads without the label. A finished building
 * stands whole and without a scaffold. The floor lies on the highest tile of
 * its footprint, and the footing fills the fall of the ground under it.
 */
export function createSites(map: TileMap, shapes: Shapes) {
  const half = map.size / 2;
  const look = looks(shapes);
  const kinds = Object.values(Building).map((building) => meshesOf(BUILDINGS[building].name, look[building]));
  const damage = damageMarks();
  const lintels = gateMarks('palisade-gate-lintels', GATE_LOOK.lintel);
  const bars = gateMarks('palisade-gate-bars', GATE_LOOK.bar);
  const open = openGates();
  const pose = new Object3D();
  const lintelHeight = PALISADE_LOOK.height + PALISADE_LOOK.point / 2 + GATE_LOOK.lintel.height / 2;

  /** Redraws every site and building from the orders. */
  const show = (orders: Orders) => {
    const { sites } = orders;
    for (const kind of kinds) {
      kind.count = 0;
      kind.underWork = 0;
    }
    let damaged = 0;
    let gates = 0;
    let opened = 0;
    let barred = 0;
    for (let slot = 0; slot < MAX_SITES; slot++) {
      const state = sites.state[slot]!;
      const work = sites.work[slot]!;
      if (state === SiteState.Free || (state === SiteState.Site && work === 0)) continue;
      const kind = kinds[sites.kind[slot]!]!;
      const { workTicks } = kindOf(sites, slot);
      pose.position.set(siteMidX(sites, slot) - half, floorOf(map, sites, slot), siteMidY(sites, slot) - half);
      pose.updateMatrix();
      const segment = state === SiteState.Built && sites.kind[slot] === Building.Palisade;
      const passable = segment && map.kinds[siteY0(sites, slot) * map.size + siteX0(sites, slot)] === TileKind.Gate;
      if (passable || (segment && switchedOn(orders, slot, SiteSwitch.Gate))) {
        pose.rotation.y = runsAlongZ(orders, slot) ? Math.PI / 2 : 0;
        pose.position.y += lintelHeight;
        pose.updateMatrix();
        lintels.setMatrixAt(gates++, pose.matrix);
        pose.position.y -= lintelHeight;
        if (!passable) {
          pose.position.y += GATE_LOOK.bar.y;
          pose.updateMatrix();
          bars.setMatrixAt(barred++, pose.matrix);
          pose.position.y -= GATE_LOOK.bar.y;
        }
        pose.updateMatrix();
      }
      if (passable) open.setMatrixAt(opened++, pose.matrix);
      else {
        kind.building.setMatrixAt(kind.count, pose.matrix);
        kind.rise.setX(kind.count, state === SiteState.Built ? kind.top + 1 : heightShareAt(Math.min(work, workTicks) / workTicks, kind.walls) * kind.top);
        kind.count++;
      }
      pose.rotation.y = 0;
      if (state === SiteState.Site) kind.scaffold.setMatrixAt(kind.underWork++, pose.matrix);
      const health = sites.health[slot]!;
      if (segment && health < SEGMENT_HEALTH) {
        const { least, most } = DAMAGE_MARK;
        pose.position.y += PALISADE_LOOK.rail.height;
        pose.scale.y = least + ((most - least) * (SEGMENT_HEALTH - health)) / SEGMENT_HEALTH;
        pose.updateMatrix();
        damage.setMatrixAt(damaged++, pose.matrix);
        pose.scale.y = 1;
      }
    }
    damage.count = damaged;
    damage.instanceMatrix.needsUpdate = true;
    lintels.count = gates;
    lintels.instanceMatrix.needsUpdate = true;
    bars.count = barred;
    bars.instanceMatrix.needsUpdate = true;
    open.count = opened;
    open.instanceMatrix.needsUpdate = true;
    for (const { building, scaffold, rise, count, underWork } of kinds) {
      building.count = count;
      building.instanceMatrix.needsUpdate = true;
      rise.needsUpdate = true;
      scaffold.count = underWork;
      scaffold.instanceMatrix.needsUpdate = true;
    }
  };

  return {
    /** Each kind's finished and rising buildings, by `Building`. */
    buildings: kinds.map(({ building }) => building),
    /** Each kind's scaffolds, by `Building`. */
    scaffolds: kinds.map(({ scaffold }) => scaffold),
    /** The marks of the damaged palisade segments. */
    damage,
    /** The lintel over each gate. */
    lintels,
    /** The bar across each closed gate. */
    bars,
    /** The open gates' segments, which the palisade's mesh leaves out. */
    open,
    show,
  };
}
