import { describe, expect, it } from 'vitest';
import { frameOf } from './frame';
import { AnimalKind, AnimalState, MAX_ANIMALS, addAnimal } from './sim/animals';
import { finishBuilding } from './sim/building';
import { Building } from './sim/buildings';
import { FORAGING } from './sim/foraging';
import { NO_STRAYS, type Sim, applyCommand, createSim, step } from './sim/sim';
import { PostKind, SQUAD_MEN, SquadKind } from './sim/squads';
import { CAMP_STORE } from './sim/stores';
import { TASK_KINDS } from './sim/tasks';
import { at, mapFrom } from './sim/testMaps';

const FORAGE = TASK_KINDS.indexOf(FORAGING) + 1;

/** Four settlers and a finished hut anchored on (10, 10) in open ground with a row of trees, settler 2 nearest it and settler 1 next. */
function settlersAndAHut(): { sim: Sim; slot: number } {
  const rows = Array.from({ length: 32 }, (_, y) => (y === 16 ? '.'.repeat(4) + 'T'.repeat(24) + '.'.repeat(4) : '.'.repeat(32)));
  const sim = createSim(mapFrom(rows), { villagers: 4, monsters: 0 });
  for (const [id, x, y] of [[0, 28.5, 28.5], [1, 11, 15], [2, 14, 11], [3, 27.5, 3.5]] as const) {
    sim.villagers.x[id] = sim.villagers.targetX[id] = x;
    sim.villagers.y[id] = sim.villagers.targetY[id] = y;
  }
  expect(applyCommand(sim, { kind: 'place', building: Building.Hut, x: 10, y: 10 })).toMatchObject({ ok: true });
  const slot = sim.orders.siteOf[at(sim.map, 10, 10)]!;
  finishBuilding(sim, slot);
  return { sim, slot };
}

describe('the frame the worker posts', () => {
  it('says where each settler works and in what order the workers came, and follows a change of places', () => {
    const { sim, slot } = settlersAndAHut();
    const { frame } = frameOf(sim);
    expect(Array.from(frame.workplaces)).toEqual([-1, slot, slot, -1]);
    expect(frame.hired[0]).toBe(0);
    expect(frame.hired[3]).toBe(0);
    expect(frame.hired[2]).toBeLessThan(frame.hired[1]!);

    applyCommand(sim, { kind: 'setPlaces', slot, places: 1 });
    expect(Array.from(frameOf(sim).frame.workplaces)).toEqual([-1, -1, slot, -1]);
  });

  it('counts the food on its way into each store and says where each forager carries it', () => {
    const { sim } = settlersAndAHut();
    while (!sim.villagers.task.includes(FORAGE)) step(sim);
    const forager = sim.villagers.task.indexOf(FORAGE);
    const { frame } = frameOf(sim);
    expect(frame.storeInbound[CAMP_STORE]).toBe(sim.villagers.task.subarray(0, sim.villagers.count).filter((task) => task === FORAGE).length);
    expect(frame.storeInbound[CAMP_STORE]).toBeGreaterThan(0);
    expect(frame.destinations[forager]).toBe(sim.flow.goal);
  });

  it('transfers every column it copies, each buffer once, so the post leaves the simulation its own arrays', () => {
    const { sim } = settlersAndAHut();
    const { frame, transfer } = frameOf(sim);
    const posted = structuredClone(frame, { transfer });
    expect(Array.from(posted.workplaces)).toEqual(Array.from(sim.villagers.workplace.subarray(0, sim.villagers.count)));
    expect(Array.from(posted.hired)).toEqual(Array.from(sim.villagers.hired.subarray(0, sim.villagers.count)));
    expect(frame.workplaces.length).toBe(0);
    expect(frame.hired.length).toBe(0);
    expect(sim.villagers.count).toBe(4);
  });

  it("copies each settler's health and transfers it, so a wound reads after the post", () => {
    const { sim } = settlersAndAHut();
    sim.villagers.health[1] = 4;
    const { frame, transfer } = frameOf(sim);
    const posted = structuredClone(frame, { transfer });
    expect(Array.from(posted.health)).toEqual([10, 4, 10, 10]);
    expect(frame.health.length).toBe(0);
    expect(sim.villagers.health[1]).toBe(4);
  });

  it('copies the position, kind, and state of every row of the animal table, living or gone', () => {
    const { sim } = settlersAndAHut();
    const deer = addAnimal(sim.animals, AnimalKind.Deer, 20.5, 6.25);
    const { frame, transfer } = frameOf(sim);
    expect([frame.animals.length, frame.animalKinds.length, frame.animalStates.length]).toEqual([2 * MAX_ANIMALS, MAX_ANIMALS, MAX_ANIMALS]);
    expect([frame.animals[deer * 2], frame.animals[deer * 2 + 1], frame.animalKinds[deer], frame.animalStates[deer]]).toEqual([20.5, 6.25, AnimalKind.Deer, AnimalState.Grazing]);
    expect(frame.animalStates[deer + 1]).toBe(AnimalState.Gone);
    structuredClone(frame, { transfer });
    expect([frame.animals.length, frame.animalKinds.length, frame.animalStates.length]).toEqual([0, 0, 0]);
  });

  it("copies each man's squad and the rows of the squad table that hold a squad, with their places and line tiles, and transfers them", () => {
    const sim = createSim(mapFrom(Array.from({ length: 40 }, () => '.'.repeat(40))), { villagers: 16, monsters: 0, animals: false, strayNight: NO_STRAYS });
    expect(frameOf(sim).frame.squadKinds.length).toBe(0);
    applyCommand(sim, { kind: 'ringBell' });
    const x = sim.camp % sim.map.size;
    const y = Math.floor(sim.camp / sim.map.size) + 8;
    expect(applyCommand(sim, { kind: 'postSquad', squad: 1, x, y })).toMatchObject({ ok: true, post: PostKind.Ground });
    const rows = Math.max(...sim.villagers.squad.subarray(0, sim.villagers.count)) + 1;
    const { frame, transfer } = frameOf(sim);
    const posted = structuredClone(frame, { transfer });
    expect(rows).toBeGreaterThan(1);
    expect(Array.from(posted.squads)).toEqual(Array.from(sim.villagers.squad.subarray(0, sim.villagers.count)));
    expect(Array.from(posted.squadKinds)).toEqual(Array(rows).fill(SquadKind.Levy));
    expect(Array.from(posted.squadNumbers)).toEqual(Array.from({ length: rows }, (_, row) => row + 1));
    expect(Array.from(posted.squadPosts)).toEqual(Array.from({ length: rows }, (_, row) => (row === 1 ? PostKind.Ground : PostKind.None)));
    expect(Array.from(posted.squadMen)).toEqual(Array.from(sim.squads.men.subarray(0, rows * SQUAD_MEN)));
    expect(Array.from(posted.squadTiles.subarray(SQUAD_MEN, 2 * SQUAD_MEN))).toContain(y * sim.map.size + x);
    expect([frame.squads.length, frame.squadKinds.length, frame.squadMen.length, frame.squadTiles.length]).toEqual([0, 0, 0, 0]);
  });
});
