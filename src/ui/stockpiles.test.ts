import { describe, expect, it } from 'vitest';
import { Building } from '../sim/buildings';
import { Good } from '../sim/goods';
import { MAX_SITES, SiteState, SiteSwitch, applyOrder, createOrders, setSiteSwitch } from '../sim/orders';
import { CAMP_STORE, STORES, StoreKind } from '../sim/stores';
import { at, mapFrom } from '../sim/testMaps';
import { VillagerState } from '../sim/villagerState';
import { storeTotals, jobCounts, palisadeCounts, stockpileTotals, workshopTotal } from './stockpiles';

const ROWS = Array.from({ length: 12 }, () => '.'.repeat(12));

describe('stockpileTotals', () => {
  it('adds up the logs, stone, and hides on stockpile tiles only, and stops counting a tile that Cancel removes', () => {
    const map = mapFrom(ROWS);
    const orders = createOrders(map);
    for (const [x, y, good, size] of [
      [0, 0, Good.Log, 3],
      [1, 0, Good.Log, 5],
      [2, 0, Good.Stone, 2],
      [5, 10, Good.Log, 7],
      [6, 10, Good.Stone, 4],
      [3, 0, Good.Hide, 2],
      [7, 10, Good.Hide, 1],
    ] as const) {
      map.stackGood[at(map, x, y)] = good;
      map.stackSize[at(map, x, y)] = size;
    }
    expect(stockpileTotals(map, orders.claims)).toMatchObject({ [Good.Log]: 0, [Good.Stone]: 0, [Good.Hide]: 0 });

    applyOrder(map, orders, { kind: 'markArea', order: 'stockpile', area: { x0: 0, y0: 0, x1: 3, y1: 0 } });
    expect(stockpileTotals(map, orders.claims)).toMatchObject({ [Good.Log]: 8, [Good.Stone]: 2, [Good.Hide]: 2 });

    applyOrder(map, orders, { kind: 'markArea', order: 'cancel', area: { x0: 1, y0: 0, x1: 1, y1: 0 } });
    expect(stockpileTotals(map, orders.claims)).toMatchObject({ [Good.Log]: 3, [Good.Stone]: 2, [Good.Hide]: 2 });
  });
});

describe('storeTotals', () => {
  it('counts the camp as one total and the houses as another, and no food in a site that is not a house', () => {
    const map = mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24)));
    const orders = createOrders(map);
    for (const x of [2, 6]) expect(applyOrder(map, orders, { kind: 'place', building: Building.House, x, y: 2 })).toMatchObject({ ok: true });
    expect(applyOrder(map, orders, { kind: 'place', building: Building.House, x: 2, y: 8 })).toMatchObject({ ok: true });
    const [first, second, site] = [at(map, 2, 2), at(map, 6, 2), at(map, 2, 8)].map((tile) => orders.siteOf[tile]!);
    orders.sites.state[first!] = SiteState.Built;
    orders.sites.state[second!] = SiteState.Built;
    const storeFood = new Uint16Array(STORES);
    storeFood[CAMP_STORE] = 17;
    storeFood[first!] = 6;
    storeFood[second!] = 3;
    storeFood[site!] = 5;
    expect(storeTotals(orders, storeFood)).toMatchObject({ [StoreKind.Common]: 17, [StoreKind.Home]: 9 });
  });
});

describe('storeTotals of firewood', () => {
  it('counts the firewood in finished woodsheds as one total, and none in a woodshed site', () => {
    const map = mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24)));
    const orders = createOrders(map);
    for (const x of [2, 6, 10]) expect(applyOrder(map, orders, { kind: 'place', building: Building.Woodshed, x, y: 2 })).toMatchObject({ ok: true });
    const [first, second, site] = [2, 6, 10].map((x) => orders.siteOf[at(map, x, 2)]!);
    orders.sites.state[first!] = SiteState.Built;
    orders.sites.state[second!] = SiteState.Built;
    const storeFirewood = new Uint16Array(STORES);
    storeFirewood[first!] = 12;
    storeFirewood[second!] = 7;
    storeFirewood[site!] = 4;
    expect(storeTotals(orders, storeFirewood)).toMatchObject({ [StoreKind.Workshop]: 19, [StoreKind.Common]: 0, [StoreKind.Home]: 0 });
  });
});

describe('storeTotals of firewood at the camp and in homes', () => {
  it('counts the camp with the common stores and the finished houses as homes, beside the woodsheds, and none in a house site', () => {
    const map = mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24)));
    const orders = createOrders(map);
    expect(applyOrder(map, orders, { kind: 'place', building: Building.Woodshed, x: 2, y: 2 })).toMatchObject({ ok: true });
    for (const x of [6, 10]) expect(applyOrder(map, orders, { kind: 'place', building: Building.House, x, y: 3 })).toMatchObject({ ok: true });
    expect(applyOrder(map, orders, { kind: 'place', building: Building.House, x: 6, y: 9 })).toMatchObject({ ok: true });
    const [shed, first, second, site] = [at(map, 2, 2), at(map, 6, 3), at(map, 10, 3), at(map, 6, 9)].map((tile) => orders.siteOf[tile]!);
    for (const slot of [shed, first, second]) orders.sites.state[slot!] = SiteState.Built;
    const storeFirewood = new Uint16Array(STORES);
    storeFirewood[shed!] = 9;
    storeFirewood[CAMP_STORE] = 5;
    storeFirewood[first!] = 4;
    storeFirewood[second!] = 2;
    storeFirewood[site!] = 3;
    expect(storeTotals(orders, storeFirewood)).toMatchObject({ [StoreKind.Workshop]: 9, [StoreKind.Common]: 5, [StoreKind.Home]: 6 });
  });
});

describe('jobCounts', () => {
  it('counts the living settlers who work at a finished hut as holding a job, and every other living one as holding none', () => {
    const map = mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24)));
    const orders = createOrders(map);
    expect(applyOrder(map, orders, { kind: 'place', building: Building.Hut, x: 4, y: 4 })).toMatchObject({ ok: true });
    const hut = orders.siteOf[at(map, 4, 4)]!;
    orders.sites.state[hut] = SiteState.Built;
    const { Walking, Inside, Dead } = VillagerState;
    const states = Uint8Array.of(Walking, Inside, Walking, Dead, Walking);
    expect(jobCounts(orders, states, Int16Array.of(-1, hut, hut, -1, -1), new Uint8Array(5))).toEqual({ withJob: 2, withoutJob: 2, children: 0 });
    expect(jobCounts(orders, states, Int16Array.of(-1, -1, -1, -1, -1), new Uint8Array(5))).toEqual({ withJob: 0, withoutJob: 4, children: 0 });
    expect(jobCounts(orders, states, Int16Array.of(-1, hut, -1, -1, -1), Uint8Array.of(0, 0, 1, 1, 1)), 'a child is in neither count, and a dead one in none').toEqual({ withJob: 1, withoutJob: 1, children: 2 });
  });
});

describe('workshopTotal', () => {
  it("counts the spears in the finished spearmaker's huts, and no spear in a site or in a workshop that makes something else", () => {
    const map = mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24)));
    const orders = createOrders(map);
    const place = (building: Building, x: number, y: number) => {
      expect(applyOrder(map, orders, { kind: 'place', building, x, y })).toMatchObject({ ok: true });
      return orders.siteOf[at(map, x, y)]!;
    };
    const first = place(Building.Spearmaker, 2, 2);
    const second = place(Building.Spearmaker, 6, 2);
    const site = place(Building.Spearmaker, 10, 2);
    const shed = place(Building.Woodshed, 14, 2);
    for (const slot of [first, second, shed]) orders.sites.state[slot] = SiteState.Built;
    const held = new Uint16Array(MAX_SITES);
    held[first] = 12;
    held[second] = 3;
    held[site] = 5;
    held[shed] = 40;
    expect([workshopTotal(orders, held, Good.Spear), workshopTotal(orders, held, Good.Firewood)]).toEqual([15, 40]);
  });
});

describe('palisadeCounts', () => {
  it('counts the finished palisade segments, and neither their sites nor other buildings', () => {
    const map = mapFrom(ROWS);
    const orders = createOrders(map);
    expect(applyOrder(map, orders, { kind: 'palisade', x0: 0, y0: 2, x1: 4, y1: 2 })).toMatchObject({ ok: true, tiles: 5 });
    applyOrder(map, orders, { kind: 'place', building: Building.Hut, x: 8, y: 8 });
    expect(palisadeCounts(orders)).toEqual({ segments: 0, gates: 0 });
    for (const x of [0, 2, 3]) orders.sites.state[orders.siteOf[at(map, x, 2)]!] = SiteState.Built;
    orders.sites.state[orders.siteOf[at(map, 8, 8)]!] = SiteState.Built;
    expect(palisadeCounts(orders)).toEqual({ segments: 3, gates: 0 });
  });

  it('counts a finished segment whose Gate switch is on as a gate and still as a segment, open or closed, and a site with the switch as neither', () => {
    const map = mapFrom(ROWS);
    const orders = createOrders(map);
    expect(applyOrder(map, orders, { kind: 'palisade', x0: 0, y0: 2, x1: 4, y1: 2 })).toMatchObject({ ok: true, tiles: 5 });
    const slot = (x: number) => orders.siteOf[at(map, x, 2)]!;
    for (const x of [0, 1, 2]) orders.sites.state[slot(x)] = SiteState.Built;
    setSiteSwitch(orders, slot(0), SiteSwitch.Gate, true);
    setSiteSwitch(orders, slot(1), SiteSwitch.Gate, true);
    setSiteSwitch(orders, slot(1), SiteSwitch.Closed, true);
    setSiteSwitch(orders, slot(2), SiteSwitch.Closed, true);
    setSiteSwitch(orders, slot(3), SiteSwitch.Gate, true);
    expect(palisadeCounts(orders)).toEqual({ segments: 3, gates: 2 });
  });
});
