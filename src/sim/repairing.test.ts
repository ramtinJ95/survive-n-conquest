import { describe, expect, it } from 'vitest';
import { finishBuilding } from './building';
import { Building, REPAIR_TICKS, SEGMENT_HEALTH } from './buildings';
import { TICKS_PER_DAY, firstTickOf, seasonAt } from './calendar';
import { dawnTick, isNight } from './daylight';
import { Good, refreshStack } from './goods';
import { tileAt } from './map';
import { MonsterState, SHAMBLER_HEALTH, removeMonster } from './monsters';
import { type OrderCommand, SiteState, setSiteHealth } from './orders';
import { REPAIRING, refreshRepair } from './repairing';
import { NO_STRAYS, type Population, type Sim, applyCommand, createSim, step } from './sim';
import { TASK_KINDS } from './tasks';
import { at, mapFrom } from './testMaps';
import { NO_TASK, VillagerState } from './villagerState';

const REPAIR = TASK_KINDS.indexOf(REPAIRING) + 1;
const ALONE: Population = { villagers: 0, monsters: 0, animals: false, strayNight: NO_STRAYS };
const grass = (size: number) => Array.from({ length: size }, () => '.'.repeat(size));
const palisade = (x0: number, y0: number, x1 = x0, y1 = y0): OrderCommand => ({ kind: 'palisade', x0, y0, x1, y1 });
const slotAt = (sim: Sim, x: number, y: number) => sim.orders.siteOf[at(sim.map, x, y)]!;
const duskOf = (day: number) => firstTickOf(day) + TICKS_PER_DAY - dawnTick(seasonAt(firstTickOf(day)));
const logs = (sim: Sim) => Array.from(sim.map.stackSize).reduce((sum, units, tile) => sum + (sim.map.stackGood[tile] === Good.Log ? units : 0), 0);

/** A finished row of segments north of the camp of an open map of 32 tiles, with a gap at each end, `logs` logs on the ground west of the camp, and the segment on (16, 10) damaged to `health`. */
function damaged(health: number, villagers = 1) {
  const sim = createSim(mapFrom(grass(32)), { ...ALONE, villagers });
  applyCommand(sim, palisade(1, 10, 30, 10));
  for (let slot = 0; slot < sim.orders.sites.used; slot++) if (sim.orders.sites.state[slot] === SiteState.Site) finishBuilding(sim, slot);
  const pile = at(sim.map, 6, 20);
  sim.map.stackGood[pile] = Good.Log;
  sim.map.stackSize[pile] = 3;
  refreshStack(sim, pile);
  const slot = slotAt(sim, 16, 10);
  setSiteHealth(sim.orders, slot, health);
  refreshRepair(sim, slot);
  return { sim, slot, segment: at(sim.map, 16, 10) };
}

describe('the repair of a palisade segment', () => {
  it('takes a settler without a job 1 log and 50 ticks of work from a tile beside it, and brings it back to full health', () => {
    const { sim, slot, segment } = damaged(26);
    const beside = [segment - 1, segment + 1, segment - 32, segment + 32];
    let firstWork = -1;
    let fetched = -1;
    for (let tick = 0; tick < TICKS_PER_DAY / 2 && sim.orders.sites.health[slot] !== SEGMENT_HEALTH; tick++) {
      step(sim);
      if (fetched < 0 && sim.villagers.carried[0] === Good.Log) fetched = tileAt(sim.map, sim.villagers.x[0]!, sim.villagers.y[0]!);
      const working = sim.villagers.state[0] === VillagerState.Working && beside.includes(tileAt(sim.map, sim.villagers.x[0]!, sim.villagers.y[0]!));
      if (firstWork < 0 && working) firstWork = sim.tick;
      if (firstWork < 0) expect(sim.orders.sites.health[slot]).toBe(26);
    }
    expect(fetched).toBe(at(sim.map, 6, 20));
    expect(REPAIR_TICKS).toBe(50);
    expect([sim.orders.sites.health[slot], sim.tick - firstWork + 1, logs(sim), sim.tally.segmentsRepaired]).toEqual([SEGMENT_HEALTH, REPAIR_TICKS, 2, 1]);
    expect([sim.villagers.carried[0], sim.villagers.task[0]]).toEqual([Good.None, NO_TASK]);
    for (let tick = 0; tick < 100; tick++) step(sim);
    expect([sim.tally.segmentsRepaired, logs(sim)]).toEqual([1, 2]);
  });

  it('left at dusk puts the log down where the settler stands, and the work starts over the next day', () => {
    const { sim, slot, segment } = damaged(30);
    sim.tick = duskOf(1) - 400;
    const beside = [segment - 1, segment + 1, segment - 32, segment + 32];
    const working = () => sim.villagers.task[0] === REPAIR && sim.villagers.state[0] === VillagerState.Working && beside.includes(tileAt(sim.map, sim.villagers.x[0]!, sim.villagers.y[0]!));
    let worked = 0;
    while (worked < 20) {
      step(sim);
      if (working()) worked++;
    }
    sim.tick = duskOf(1);
    step(sim);
    expect([sim.orders.sites.health[slot], sim.villagers.task[0], sim.villagers.carried[0], logs(sim)]).toEqual([30, NO_TASK, Good.None, 3]);
    const here = tileAt(sim.map, sim.villagers.x[0]!, sim.villagers.y[0]!);
    expect([sim.map.stackGood[here], sim.map.stackSize[here]]).toEqual([Good.Log, 1]);
    while (isNight(sim.tick)) step(sim);
    let again = 0;
    for (let tick = 0; tick < TICKS_PER_DAY / 2 && sim.orders.sites.health[slot] !== SEGMENT_HEALTH; tick++) {
      const carrying = sim.villagers.carried[0] === Good.Log;
      step(sim);
      if (carrying && (working() || sim.orders.sites.health[slot] === SEGMENT_HEALTH)) again++;
    }
    expect([again, sim.orders.sites.health[slot]]).toEqual([REPAIR_TICKS, SEGMENT_HEALTH]);
  });

  it('ends when the segment is taken down, and the settler puts its log down', () => {
    const { sim, slot } = damaged(30);
    for (let tick = 0; tick < TICKS_PER_DAY && sim.villagers.carried[0] !== Good.Log; tick++) step(sim);
    expect([sim.villagers.task[0], sim.villagers.carried[0]]).toEqual([REPAIR, Good.Log]);
    applyCommand(sim, { kind: 'removeSegment', slot });
    step(sim);
    expect([sim.villagers.task[0], sim.villagers.carried[0], logs(sim), sim.repairs.open.count]).toEqual([NO_TASK, Good.None, 3, 0]);
  });

  it('is taken by one settler at a time, and by none for a segment at full health', () => {
    const { sim, slot } = damaged(SEGMENT_HEALTH, 4);
    for (let tick = 0; tick < 200; tick++) {
      step(sim);
      expect(Array.from(sim.villagers.task.subarray(0, 4)).filter((task) => task === REPAIR)).toEqual([]);
    }
    setSiteHealth(sim.orders, slot, 20);
    refreshRepair(sim, slot);
    let most = 0;
    for (let tick = 0; tick < 600 && sim.orders.sites.health[slot] !== SEGMENT_HEALTH; tick++) {
      step(sim);
      most = Math.max(most, Array.from(sim.villagers.task.subarray(0, 4)).filter((task) => task === REPAIR).length);
    }
    expect([most, sim.orders.sites.health[slot], sim.tally.segmentsRepaired]).toEqual([1, SEGMENT_HEALTH, 1]);
  });

  it('follows a stray’s blows in the night, and is done by day', () => {
    const { sim } = damaged(SEGMENT_HEALTH);
    const slot = slotAt(sim, 15, 10);
    sim.tick = duskOf(7);
    const { monsters } = sim;
    monsters.state[0] = MonsterState.Walking;
    monsters.x[0] = 15.5;
    monsters.y[0] = 2.5;
    monsters.health[0] = SHAMBLER_HEALTH;
    monsters.trail[0] = at(sim.map, 15, 2);
    monsters.trailLength[0] = 1;
    monsters.used = 1;
    for (let tick = 0; tick < 1000 && sim.orders.sites.health[slot]! > 30; tick++) step(sim);
    expect(sim.orders.sites.health[slot]).toBe(30);
    removeMonster(monsters, 0);
    let repairedAt = -1;
    for (let tick = 0; tick < 2 * TICKS_PER_DAY && repairedAt < 0; tick++) {
      step(sim);
      if (sim.orders.sites.health[slot] === SEGMENT_HEALTH) repairedAt = sim.tick - 1;
    }
    expect(repairedAt).toBeGreaterThan(0);
    expect(isNight(repairedAt)).toBe(false);
    expect(sim.tally.segmentsRepaired).toBe(1);
  });
});
