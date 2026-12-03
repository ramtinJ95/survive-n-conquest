import { describe, expect, it } from 'vitest';
import { BUILDINGS, Building, siteX0, siteY0 } from '../sim/buildings';
import { TICKS_PER_SECOND } from '../sim/calendar';
import { Good } from '../sim/goods';
import { SiteState, applyOrder, createOrders } from '../sim/orders';
import { at, mapFrom } from '../sim/testMaps';
import { groupProgress, labelGroups, labelName, siteProgress } from './sites';

const ROWS = Array.from({ length: 12 }, () => '.'.repeat(12));

describe('siteProgress', () => {
  it('counts the units on the nine tiles of a site only, and shows the work once all of them have arrived', () => {
    const map = mapFrom(ROWS);
    const orders = createOrders(map, at(map, 10, 10));
    expect(applyOrder(map, orders, { kind: 'place', building: Building.House, x: 4, y: 4 })).toMatchObject({ ok: true });
    const slot = orders.siteOf[at(map, 4, 4)]!;
    const stack = (x: number, y: number, good: Good, size: number) => {
      map.stackGood[at(map, x, y)] = good;
      map.stackSize[at(map, x, y)] = size;
    };
    expect(siteProgress(map, orders, slot)).toEqual({ arrived: [0, 0], percent: null });

    stack(3, 3, Good.Log, 8);
    stack(1, 1, Good.Log, 8);
    stack(5, 5, Good.Stone, 5);
    expect(siteProgress(map, orders, slot)).toEqual({ arrived: [8, 5], percent: null });

    stack(4, 3, Good.Log, 4);
    stack(5, 5, Good.Stone, 6);
    expect(siteProgress(map, orders, slot)).toEqual({ arrived: [12, 6], percent: 0 });

    orders.sites.work[slot] = BUILDINGS[Building.House].workTicks - 1;
    expect(siteProgress(map, orders, slot)).toEqual({ arrived: [12, 6], percent: 99 });
  });

  it("counts only the logs on the four tiles of a forager's hut site, and shows its work against its own 30 seconds once all 8 have arrived", () => {
    const map = mapFrom(ROWS);
    const orders = createOrders(map, at(map, 10, 10));
    expect(applyOrder(map, orders, { kind: 'place', building: Building.Hut, x: 4, y: 4 })).toMatchObject({ ok: true });
    const slot = orders.siteOf[at(map, 4, 4)]!;
    const stack = (x: number, y: number, good: Good, size: number) => {
      map.stackGood[at(map, x, y)] = good;
      map.stackSize[at(map, x, y)] = size;
    };
    expect(siteProgress(map, orders, slot)).toEqual({ arrived: [0], percent: null });

    stack(3, 3, Good.Log, 8);
    stack(4, 4, Good.Log, 5);
    stack(5, 5, Good.Stone, 3);
    expect(siteProgress(map, orders, slot)).toEqual({ arrived: [5], percent: null });

    stack(5, 4, Good.Log, 3);
    expect(siteProgress(map, orders, slot)).toEqual({ arrived: [8], percent: 0 });
    orders.sites.work[slot] = 15 * TICKS_PER_SECOND;
    expect(siteProgress(map, orders, slot)).toEqual({ arrived: [8], percent: 50 });
  });
});

describe('labelGroups', () => {
  /** A map of 20 by 20 tiles with a row of 5 palisade sites, a diagonal of 3 that touches its east end at a corner, a lone site, and a house site beside the row. */
  function lines() {
    const map = mapFrom(Array.from({ length: 20 }, () => '.'.repeat(20)));
    const orders = createOrders(map, at(map, 18, 18));
    expect(applyOrder(map, orders, { kind: 'palisade', x0: 2, y0: 5, x1: 6, y1: 5 })).toMatchObject({ ok: true, tiles: 5 });
    expect(applyOrder(map, orders, { kind: 'palisade', x0: 7, y0: 6, x1: 9, y1: 8 })).toMatchObject({ ok: true, tiles: 3 });
    expect(applyOrder(map, orders, { kind: 'palisade', x0: 14, y0: 2, x1: 14, y1: 2 })).toMatchObject({ ok: true, tiles: 1 });
    expect(applyOrder(map, orders, { kind: 'place', building: Building.House, x: 4, y: 3 })).toMatchObject({ ok: true });
    const slot = (x: number, y: number) => orders.siteOf[at(map, x, y)]!;
    return { map, orders, slot };
  }
  const tilesOf = (orders: ReturnType<typeof lines>['orders'], slots: readonly number[]) => slots.map((s) => [siteX0(orders.sites, s), siteY0(orders.sites, s)]);

  it('reads a line of palisade sites that touch by side or corner as one group over its site nearest the middle, the first on a tie, and every other site alone', () => {
    const { orders, slot } = lines();
    const groups = labelGroups(orders);
    expect(groups.map(({ over, slots }) => ({ over: tilesOf(orders, [over])[0], tiles: tilesOf(orders, slots).length }))).toEqual([
      { over: [5, 5], tiles: 8 },
      { over: [14, 2], tiles: 1 },
      { over: [3, 2], tiles: 1 },
    ]);
    expect(groups[0]!.slots).toEqual([...[2, 3, 4, 5, 6].map((x) => slot(x, 5)), slot(7, 6), slot(8, 7), slot(9, 8)].sort((a, b) => a - b));
    expect(groups.map((group) => labelName(orders, group))).toEqual(['Palisade line of 8 sites', 'Palisade site', 'House site']);
  });

  it('splits a line where a site is finished, and leaves a finished segment out', () => {
    const { orders, slot } = lines();
    orders.sites.state[slot(6, 5)] = SiteState.Built;
    const palisade = labelGroups(orders).filter(({ over }) => orders.sites.kind[over] === Building.Palisade);
    expect(palisade.map(({ over, slots }) => [tilesOf(orders, [over])[0], slots.length])).toEqual([
      [[3, 5], 4],
      [[8, 7], 3],
      [[14, 2], 1],
    ]);
  });
});

describe('groupProgress', () => {
  it("totals the logs of a line of palisade sites against all they need, and its work once one site has both its logs, and reads a lone site as siteProgress", () => {
    const map = mapFrom(Array.from({ length: 12 }, () => '.'.repeat(12)));
    const orders = createOrders(map, at(map, 10, 10));
    expect(applyOrder(map, orders, { kind: 'palisade', x0: 2, y0: 4, x1: 5, y1: 4 })).toMatchObject({ ok: true, tiles: 4 });
    const slots = [2, 3, 4, 5].map((x) => orders.siteOf[at(map, x, 4)]!);
    const log = (x: number, size: number) => {
      map.stackGood[at(map, x, 4)] = Good.Log;
      map.stackSize[at(map, x, 4)] = size;
    };
    expect(groupProgress(map, orders, slots)).toEqual({ arrived: [0], needs: [8], percent: null });
    log(2, 1);
    log(3, 1);
    expect(groupProgress(map, orders, slots)).toEqual({ arrived: [2], needs: [8], percent: null });
    log(2, 2);
    const { workTicks } = BUILDINGS[Building.Palisade];
    orders.sites.work[slots[0]!] = workTicks / 2;
    expect(groupProgress(map, orders, slots)).toEqual({ arrived: [3], needs: [8], percent: 12 });
    expect(groupProgress(map, orders, [slots[0]!])).toEqual({ ...siteProgress(map, orders, slots[0]!), needs: [2] });
    expect(siteProgress(map, orders, slots[0]!)).toEqual({ arrived: [2], percent: 50 });
  });
});
