import { MeshBasicMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { BUILDINGS, Building, SEGMENT_HEALTH } from '../sim/buildings';
import { generateMap } from '../sim/mapgen';
import { SiteState, createOrders } from '../sim/orders';
import { TAILOR_LOOK, lodgeShape, primitiveShapes, tailorShape, woodshedShape } from './shapes';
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
});
