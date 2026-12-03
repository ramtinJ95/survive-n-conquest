import { MeshBasicMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { BUILDINGS, Building, SEGMENT_HEALTH } from '../sim/buildings';
import { TileKind } from '../sim/map';
import { generateMap } from '../sim/mapgen';
import { SiteState, SiteSwitch, createOrders, setSiteSwitch } from '../sim/orders';
import { PALISADE_LOOK, TAILOR_LOOK, lodgeShape, palisadeShape, primitiveShapes, tailorShape, woodshedShape } from './shapes';
import { createSites } from './sites';

const SIZE = 64;

describe('sites and houses', () => {
  it('raises a house in a scaffold on its site with the work done, walls first, and stands it whole and alone once the site is finished', () => {
    const map = generateMap(7, SIZE);
    const orders = createOrders(map);
    const shapes = primitiveShapes();
    const sites = createSites(map, shapes);
    const { show } = sites;
    const houses = sites.buildings[Building.House]!;
    const scaffolds = sites.scaffolds[Building.House]!;
    shapes.house.computeBoundingBox();
    const roofTop = shapes.house.boundingBox!.max.y;
    const rise = () => houses.geometry.getAttribute('rise').getX(0);
    orders.sites.x[3] = 20;
    orders.sites.y[3] = 30;
    orders.sites.state[3] = SiteState.Site;

    show(orders);
    expect(houses.count).toBe(0);
    expect(scaffolds.count).toBe(0);

    orders.sites.work[3] = BUILDINGS[Building.House].workTicks / 4;
    show(orders);
    expect(houses.count).toBe(1);
    expect(scaffolds.count).toBe(1);
    expect(scaffolds.instanceMatrix.array.slice(0, 16)).toEqual(houses.instanceMatrix.array.slice(0, 16));
    const quarter = rise();
    expect(quarter).toBeGreaterThan(0);
    orders.sites.work[3] = BUILDINGS[Building.House].workTicks / 2;
    show(orders);
    const half = rise();
    expect(half).toBeGreaterThan(quarter);
    expect(half).toBeLessThan(roofTop / 2);
    orders.sites.work[3] = BUILDINGS[Building.House].workTicks;
    show(orders);
    expect(rise()).toBeCloseTo(roofTop);

    orders.sites.state[3] = SiteState.Built;
    show(orders);
    expect(houses.count).toBe(1);
    expect(scaffolds.count).toBe(0);
    expect(rise()).toBeGreaterThan(roofTop);
  });

  it('stands a house on the highest of its nine tiles, on a footing that reaches below the lowest', () => {
    const map = generateMap(7, SIZE);
    const orders = createOrders(map);
    const { buildings, show } = createSites(map, primitiveShapes());
    const houses = buildings[Building.House]!;
    orders.sites.x[0] = 20;
    orders.sites.y[0] = 30;
    orders.sites.state[0] = SiteState.Built;
    for (let y = 29; y <= 31; y++) for (let x = 19; x <= 21; x++) map.heights[y * SIZE + x] = 5;
    map.heights[31 * SIZE + 21] = 6.5;
    show(orders);

    const floor = houses.instanceMatrix.array[13]!;
    houses.geometry.computeBoundingBox();
    expect(floor).toBe(6.5);
    expect(floor + houses.geometry.boundingBox!.min.y).toBeLessThan(5);
  });

  it('draws a hut site as a hut, smaller than a house, rising in its own scaffold over the middle of its 2 by 2 tiles', () => {
    const map = generateMap(7, SIZE);
    const orders = createOrders(map);
    const { buildings, scaffolds, show } = createSites(map, primitiveShapes());
    const huts = buildings[Building.Hut]!;
    orders.sites.x[0] = 20;
    orders.sites.y[0] = 30;
    orders.sites.kind[0] = Building.Hut;
    orders.sites.state[0] = SiteState.Site;
    orders.sites.work[0] = BUILDINGS[Building.Hut].workTicks / 2;
    for (let y = 30; y <= 31; y++) for (let x = 20; x <= 21; x++) map.heights[y * SIZE + x] = 5;
    map.heights[31 * SIZE + 21] = 5.5;
    map.heights[32 * SIZE + 22] = 9;
    show(orders);

    expect([buildings[Building.House]!.count, huts.count, scaffolds[Building.Hut]!.count, scaffolds[Building.House]!.count]).toEqual([0, 1, 1, 0]);
    const matrix = huts.instanceMatrix.array;
    expect([matrix[12], matrix[13], matrix[14]]).toEqual([21 - SIZE / 2, 5.5, 31 - SIZE / 2]);
    huts.geometry.computeBoundingBox();
    scaffolds[Building.Hut]!.geometry.computeBoundingBox();
    buildings[Building.House]!.geometry.computeBoundingBox();
    const hut = huts.geometry.boundingBox!;
    const house = buildings[Building.House]!.geometry.boundingBox!;
    const scaffold = scaffolds[Building.Hut]!.geometry.boundingBox!;
    expect(hut.max.x - hut.min.x).toBeLessThanOrEqual(2.1);
    expect(hut.max.y).toBeLessThan(house.max.y);
    expect(scaffold.max.x - scaffold.min.x).toBeLessThanOrEqual(2.1);
    expect(scaffold.max.x - scaffold.min.x).toBeGreaterThan(1.7);
    const rise = huts.geometry.getAttribute('rise').getX(0);
    expect(rise).toBeGreaterThan(0);
    expect(rise).toBeLessThan(hut.max.y / 2);

    orders.sites.state[0] = SiteState.Built;
    show(orders);
    expect([huts.count, scaffolds[Building.Hut]!.count]).toEqual([1, 0]);
    expect(huts.geometry.getAttribute('rise').getX(0)).toBeGreaterThan(hut.max.y);
  });

  it('draws a lodge on its 2 by 2 tiles, lower than the hut, its roof falling one way toward the door', () => {
    const map = generateMap(7, SIZE);
    const orders = createOrders(map);
    const { buildings, scaffolds, show } = createSites(map, primitiveShapes());
    const lodges = buildings[Building.Lodge]!;
    orders.sites.x[0] = 20;
    orders.sites.y[0] = 30;
    orders.sites.kind[0] = Building.Lodge;
    orders.sites.state[0] = SiteState.Site;
    orders.sites.work[0] = BUILDINGS[Building.Lodge].workTicks / 2;
    show(orders);
    expect([lodges.count, scaffolds[Building.Lodge]!.count, buildings[Building.Hut]!.count]).toEqual([1, 1, 0]);

    orders.sites.state[0] = SiteState.Built;
    show(orders);
    expect([lodges.count, scaffolds[Building.Lodge]!.count]).toEqual([1, 0]);
    lodges.geometry.computeBoundingBox();
    buildings[Building.Hut]!.geometry.computeBoundingBox();
    const lodge = lodges.geometry.boundingBox!;
    expect(lodge.max.x - lodge.min.x).toBeLessThanOrEqual(2.1);
    expect(lodge.max.z - lodge.min.z).toBeLessThanOrEqual(2.1);
    expect(lodge.max.y).toBeLessThan(buildings[Building.Hut]!.geometry.boundingBox!.max.y);
    const roof = lodgeShape();
    const position = roof.getAttribute('position');
    let backTop = 0;
    let frontTop = 0;
    for (let corner = 0; corner < position.count; corner++) {
      if (position.getZ(corner) < -0.5) backTop = Math.max(backTop, position.getY(corner));
      if (position.getZ(corner) > 0.5) frontTop = Math.max(frontTop, position.getY(corner));
    }
    expect(backTop - frontTop).toBeGreaterThan(0.4);
  });

  it('draws a woodshed on its 2 by 2 tiles, its roof rising toward its open front, the other way from the lodge', () => {
    const map = generateMap(7, SIZE);
    const orders = createOrders(map);
    const { buildings, scaffolds, show } = createSites(map, primitiveShapes());
    const sheds = buildings[Building.Woodshed]!;
    orders.sites.x[0] = 20;
    orders.sites.y[0] = 30;
    orders.sites.kind[0] = Building.Woodshed;
    orders.sites.state[0] = SiteState.Site;
    orders.sites.work[0] = BUILDINGS[Building.Woodshed].workTicks / 2;
    show(orders);
    expect([sheds.count, scaffolds[Building.Woodshed]!.count, buildings[Building.Lodge]!.count]).toEqual([1, 1, 0]);

    orders.sites.state[0] = SiteState.Built;
    show(orders);
    expect([sheds.count, scaffolds[Building.Woodshed]!.count]).toEqual([1, 0]);
    sheds.geometry.computeBoundingBox();
    const shed = sheds.geometry.boundingBox!;
    expect(shed.max.x - shed.min.x).toBeLessThanOrEqual(2.1);
    expect(shed.max.z - shed.min.z).toBeLessThanOrEqual(2.1);
    const tops = (geometry: ReturnType<typeof woodshedShape>) => {
      const position = geometry.getAttribute('position');
      let back = 0;
      let front = 0;
      for (let corner = 0; corner < position.count; corner++) {
        if (position.getZ(corner) < -0.5) back = Math.max(back, position.getY(corner));
        if (position.getZ(corner) > 0.5) front = Math.max(front, position.getY(corner));
      }
      return front - back;
    };
    expect(tops(woodshedShape())).toBeGreaterThan(0.3);
    expect(tops(lodgeShape())).toBeLessThan(-0.3);
  });

  it("draws a tailor's hut on its 2 by 2 tiles, round under a round roof where every other building is square", () => {
    const map = generateMap(7, SIZE);
    const orders = createOrders(map);
    const { buildings, scaffolds, show } = createSites(map, primitiveShapes());
    const huts = buildings[Building.Tailor]!;
    orders.sites.x[0] = 20;
    orders.sites.y[0] = 30;
    orders.sites.kind[0] = Building.Tailor;
    orders.sites.state[0] = SiteState.Site;
    orders.sites.work[0] = BUILDINGS[Building.Tailor].workTicks / 2;
    show(orders);
    expect([huts.count, scaffolds[Building.Tailor]!.count, buildings[Building.Woodshed]!.count]).toEqual([1, 1, 0]);

    orders.sites.state[0] = SiteState.Built;
    show(orders);
    expect([huts.count, scaffolds[Building.Tailor]!.count]).toEqual([1, 0]);
    huts.geometry.computeBoundingBox();
    const hut = huts.geometry.boundingBox!;
    expect(hut.max.x - hut.min.x).toBeLessThanOrEqual(2.1);
    expect(hut.max.z - hut.min.z).toBeLessThanOrEqual(2.1);
    /** How far the roof's farthest corner reaches from the middle, over how far it reaches along x: about 1.05 for a ten-sided round roof, about 1.41 for a square one turned to face its corners out. */
    const roofSpread = (geometry: ReturnType<typeof tailorShape>, above: number) => {
      const position = geometry.getAttribute('position');
      let radius = 0;
      let alongX = 0;
      for (let corner = 0; corner < position.count; corner++) {
        if (position.getY(corner) < above) continue;
        radius = Math.max(radius, Math.hypot(position.getX(corner), position.getZ(corner)));
        alongX = Math.max(alongX, Math.abs(position.getX(corner)));
      }
      return radius / alongX;
    };
    expect(roofSpread(tailorShape(), TAILOR_LOOK.walls - 0.01)).toBeLessThan(1.1);
    expect(roofSpread(primitiveShapes().house, 1.85)).toBeGreaterThan(1.3);
  });

  it('marks a damaged palisade segment with an unlit band that grows with its damage, and a whole segment or a site with none', () => {
    const map = generateMap(7, SIZE);
    const orders = createOrders(map);
    const { buildings, damage, show } = createSites(map, primitiveShapes());
    for (const slot of [0, 1, 2]) {
      orders.sites.x[slot] = 20 + slot;
      orders.sites.y[slot] = 30;
      orders.sites.kind[slot] = Building.Palisade;
      orders.sites.state[slot] = SiteState.Built;
      orders.sites.health[slot] = SEGMENT_HEALTH;
    }
    orders.sites.state[2] = SiteState.Site;
    orders.sites.work[2] = 1;
    orders.sites.health[2] = 0;
    show(orders);
    expect(damage.count).toBe(0);
    expect(damage.material).toBeInstanceOf(MeshBasicMaterial);

    orders.sites.health[1] = SEGMENT_HEALTH - 2;
    show(orders);
    expect(damage.count).toBe(1);
    const band = damage.instanceMatrix.array;
    const segment = buildings[Building.Palisade]!.instanceMatrix.array.slice(16, 32);
    expect([band[12], band[14]]).toEqual([segment[12], segment[14]]);
    expect(band[13]).toBeGreaterThan(segment[13]!);
    const scratched = band[5]!;
    orders.sites.health[1] = 2;
    show(orders);
    expect(damage.count).toBe(1);
    expect(band[5]).toBeGreaterThan(4 * scratched);

    orders.sites.health[1] = SEGMENT_HEALTH;
    show(orders);
    expect(damage.count).toBe(0);
  });

  /** Three finished segments in a row on (20..22, 30), and a fourth alone in a column with a site north of it on (40, 29..30). */
  function palisade() {
    const map = generateMap(7, SIZE);
    const orders = createOrders(map);
    const sites = createSites(map, primitiveShapes());
    const place = (slot: number, x: number, y: number, state: SiteState) => {
      orders.sites.x[slot] = x;
      orders.sites.y[slot] = y;
      orders.sites.kind[slot] = Building.Palisade;
      orders.sites.state[slot] = state;
      orders.sites.work[slot] = 1;
      orders.sites.health[slot] = state === SiteState.Built ? SEGMENT_HEALTH : 0;
      orders.siteOf[y * SIZE + x] = slot;
      orders.sites.used = Math.max(orders.sites.used, slot + 1);
    };
    for (const slot of [0, 1, 2]) place(slot, 20 + slot, 30, SiteState.Built);
    place(3, 40, 30, SiteState.Built);
    place(4, 40, 29, SiteState.Site);
    const tile = (slot: number) => orders.sites.y[slot]! * SIZE + orders.sites.x[slot]!;
    for (const slot of [0, 1, 2, 3]) map.kinds[tile(slot)] = TileKind.Built;
    const gate = (slot: number, passable: boolean) => {
      setSiteSwitch(orders, slot, SiteSwitch.Gate, true);
      map.kinds[tile(slot)] = passable ? TileKind.Gate : TileKind.Built;
    };
    return { orders, sites, gate, palisades: sites.buildings[Building.Palisade]! };
  }
  const at = (matrices: ArrayLike<number>, index: number) => Array.from(matrices).slice(index * 16, index * 16 + 16);

  it('draws no mark on a plain segment, an unlit lintel above the points of every gate, an unlit bar across a closed one, and an open one without its middle stakes, out of the segment mesh', () => {
    const { orders, sites, gate, palisades } = palisade();
    sites.show(orders);
    expect([palisades.count, sites.open.count, sites.lintels.count, sites.bars.count]).toEqual([5, 0, 0, 0]);
    expect(sites.lintels.material).toBeInstanceOf(MeshBasicMaterial);
    expect(sites.lintels.material).toMatchObject({ toneMapped: false, fog: false });
    expect(sites.bars.material).toBeInstanceOf(MeshBasicMaterial);
    expect(sites.bars.material).toMatchObject({ toneMapped: false, fog: false });

    gate(1, false);
    sites.show(orders);
    expect([palisades.count, sites.open.count, sites.lintels.count, sites.bars.count]).toEqual([5, 0, 1, 1]);
    const segment = at(palisades.instanceMatrix.array, 1);
    const lintel = at(sites.lintels.instanceMatrix.array, 0);
    expect([lintel[12], lintel[14]]).toEqual([segment[12], segment[14]]);
    expect(lintel[13]! - segment[13]!).toBeGreaterThan(PALISADE_LOOK.height + PALISADE_LOOK.point / 2);
    const bar = at(sites.bars.instanceMatrix.array, 0);
    expect([bar[12], bar[14]]).toEqual([segment[12], segment[14]]);
    expect(bar[13]! - segment[13]!).toBeLessThan(PALISADE_LOOK.height);

    gate(1, true);
    sites.show(orders);
    expect([palisades.count, sites.open.count, sites.lintels.count, sites.bars.count]).toEqual([4, 1, 1, 0]);
    const opened = at(sites.open.instanceMatrix.array, 0);
    expect([opened[12], opened[13], opened[14]]).toEqual([segment[12], segment[13], segment[14]]);
    expect(Array.from(palisades.instanceMatrix.array.slice(0, 4 * 16)).filter((_, index) => index % 16 === 12)).not.toContain(segment[12]);
  });

  it("opens a gate's way across the line of its palisade: along z in a row, along x in a column", () => {
    const { orders, sites, gate } = palisade();
    gate(1, true);
    gate(3, true);
    sites.show(orders);
    const [row, column] = [0, 1].map((index) => at(sites.open.instanceMatrix.array, index));
    expect(row![0]).toBeCloseTo(1);
    expect(column![0]).toBeCloseTo(0);
    expect(Math.abs(column![2]!)).toBeCloseTo(1);
    expect(at(sites.lintels.instanceMatrix.array, 1)[0]).toBeCloseTo(0);

    const half = PALISADE_LOOK.side / PALISADE_LOOK.stakes / 2;
    const reach = (geometry: ReturnType<typeof palisadeShape>) => {
      const position = geometry.getAttribute('position');
      let nearest = Infinity;
      for (let corner = 0; corner < position.count; corner++) nearest = Math.min(nearest, Math.abs(position.getX(corner)));
      return nearest;
    };
    expect(reach(palisadeShape())).toBe(0);
    expect(reach(palisadeShape(true))).toBeGreaterThanOrEqual(half - 1e-6);
  });

  it('marks a damaged gate open or closed with the same band as a segment', () => {
    const { orders, sites, gate } = palisade();
    gate(0, true);
    gate(1, false);
    orders.sites.health[0] = SEGMENT_HEALTH - 2;
    orders.sites.health[1] = SEGMENT_HEALTH - 2;
    sites.show(orders);
    expect(sites.damage.count).toBe(2);
  });
});
