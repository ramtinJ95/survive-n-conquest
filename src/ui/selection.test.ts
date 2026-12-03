import { describe, expect, it } from 'vitest';
import { frameOf } from '../frame';
import { GROWN_AGE } from '../sim/aging';
import { AnimalKind, addAnimal } from '../sim/animals';
import { BIRTH_CHANCE, BIRTH_GAP, birthDraw } from '../sim/births';
import { BUILDING, finishBuilding } from '../sim/building';
import { BUILDINGS, Building } from '../sim/buildings';
import { MINUTES_PER_DAY, OPENING_MINUTE, TICKS_PER_DAY, TICKS_PER_YEAR, TICKS_PER_YEAR_OF_AGE, dateAt, firstTickOf, seasonAt, tickOfDay } from '../sim/calendar';
import { dawnTick, isDawn, isNight } from '../sim/daylight';
import { CARRYING } from '../sim/carrying';
import { EATING } from '../sim/eating';
import { createFieldTiles } from '../sim/fields';
import { frostTick } from '../sim/frost';
import { FORAGING } from '../sim/foraging';
import { GATHERING } from '../sim/gathering';
import { shotHits } from '../sim/hunting';
import { Good, putDown, refreshStack } from '../sim/goods';
import { NO_HOME } from '../sim/households';
import { TileKind } from '../sim/map';
import { Sex, nameOf } from '../sim/names';
import { MAX_SITES, SiteState, SiteSwitch, applyOrder, createOrders, setSiteHealth, setSiteSwitch } from '../sim/orders';
import { refreshRepair } from '../sim/repairing';
import { NO_STRAYS, type Sim, type StartingSettler, applyCommand, createSim, parseSettlers, populationFor, step } from '../sim/sim';
import { PostKind } from '../sim/squads';
import { STOCKING } from '../sim/stocking';
import { CAMP_STORE, STORES } from '../sim/stores';
import { SUPPLYING } from '../sim/supplying';
import { TASK_KINDS, type TaskKind } from '../sim/tasks';
import { at, mapFrom } from '../sim/testMaps';
import { die } from '../sim/villagers';
import { Cause, NO_TASK, VillagerState } from '../sim/villagerState';
import { Stop } from '../sim/workshops';
import { type Facts, OLDER_AGE, type Selection, clickSelection, keepSelection, lineOf, markPlace, ordinal, postCommand, readPanel } from './selection';
import { DAYLIGHT_TICKS, MonsterState, SHAMBLER_HEALTH } from '../sim/monsters';
import { jobCounts } from './stockpiles';

const task = (kind: TaskKind) => TASK_KINDS.indexOf(kind) + 1;

/** The facts the main thread holds about a simulation, with the frame the worker would post. */
function factsOf(sim: Sim): Facts {
  return { map: sim.map, orders: sim.orders, fields: sim.fields, camp: sim.camp, frame: frameOf(sim).frame };
}

/** An open map of 40 tiles a side. */
const generateOpen = () => mapFrom(Array.from({ length: 40 }, () => '.'.repeat(40)));

const settler = (facts: Facts, id: number) => readPanel({ kind: 'villager', id }, facts).rows.find((row) => row.label === 'Doing')!.value;

/** Settler 0 of seed 7 is Merek, a man, and settler 1 is Elsi, a woman, of household 0. */
const SEED = 7;

function settlement(seed = 3, villagers = 8): Sim {
  const rows = Array.from({ length: 24 }, () => '.'.repeat(24).split(''));
  for (const [x, y] of [[3, 3], [4, 3], [3, 4], [4, 4]] as const) rows[y]![x] = 'T';
  for (const [x, y] of [[20, 3], [20, 4]] as const) rows[y]![x] = '#';
  const map = mapFrom(rows.map((row) => row.join('')), seed);
  const lying = [[6, 18, Good.Log, 8], [7, 18, Good.Log, 8], [8, 18, Good.Log, 8], [9, 18, Good.Stone, 8], [10, 18, Good.Stone, 4]] as const;
  for (const [x, y, good, size] of lying) {
    map.stackGood[at(map, x, y)] = good;
    map.stackSize[at(map, x, y)] = size;
  }
  const sim = createSim(map, { villagers, monsters: 0 });
  applyCommand(sim, { kind: 'markArea', order: 'chop', area: { x0: 3, y0: 3, x1: 4, y1: 4 } });
  applyCommand(sim, { kind: 'markArea', order: 'quarry', area: { x0: 20, y0: 3, x1: 20, y1: 4 } });
  applyCommand(sim, { kind: 'markArea', order: 'stockpile', area: { x0: 18, y0: 18, x1: 20, y1: 20 } });
  expect(applyCommand(sim, { kind: 'place', building: Building.House, x: 12, y: 6 })).toMatchObject({ ok: true });
  return sim;
}

interface Seen {
  readonly state: number;
  readonly task: number;
  readonly carried: number;
  /** The kind of the task's tile, or the good lying on it. */
  readonly kind: number;
  readonly good: number;
}

describe("a settler's panel", () => {
  it('says what each settler does through two days of a settlement that chops, quarries, stocks, supplies, and builds', () => {
    const sim = settlement();
    const seen = new Map<string, Seen>();
    for (let tick = 0; tick < TICKS_PER_DAY * 2; tick++) {
      step(sim);
      const facts = factsOf(sim);
      for (let id = 0; id < 8; id++) {
        const words = settler(facts, id);
        const tile = sim.villagers.taskTile[id]!;
        if (!seen.has(words)) {
          seen.set(words, {
            state: sim.villagers.state[id]!,
            task: sim.villagers.task[id]!,
            carried: sim.villagers.carried[id]!,
            kind: tile < 0 ? -1 : sim.map.kinds[tile]!,
            good: tile < 0 ? -1 : sim.map.stackGood[tile]!,
          });
        }
      }
    }
    const { Walking, Working } = VillagerState;
    const expected: Record<string, Partial<Seen>> = {
      Idle: { task: NO_TASK },
      'Walking to the camp': { state: VillagerState.GoingToCamp },
      'Resting at the camp': { state: VillagerState.Settling },
      'Walking home': { state: VillagerState.GoingIn },
      'At home': { state: VillagerState.Inside },
      'Walking to a tree': { state: Walking, task: task(GATHERING), kind: TileKind.Forest },
      'Chopping a tree': { state: Working, task: task(GATHERING), kind: TileKind.Forest },
      'Walking to the rock': { state: Walking, task: task(GATHERING), kind: TileKind.Rock },
      'Quarrying stone': { state: Working, task: task(GATHERING), kind: TileKind.Rock },
      'Walking to pick up a log': { task: task(CARRYING), carried: Good.None, good: Good.Log },
      'Walking to pick up stone': { task: task(CARRYING), carried: Good.None, good: Good.Stone },
      'Carrying a log to the stockpile': { task: task(CARRYING), carried: Good.Log },
      'Carrying stone to the stockpile': { task: task(CARRYING), carried: Good.Stone },
      'Walking to fetch a log for a house site': { task: task(SUPPLYING), carried: Good.None, good: Good.Log },
      'Walking to fetch stone for a house site': { task: task(SUPPLYING), carried: Good.None, good: Good.Stone },
      'Carrying a log to a house site': { task: task(SUPPLYING), carried: Good.Log },
      'Carrying stone to a house site': { task: task(SUPPLYING), carried: Good.Stone },
      'Walking to a house site': { state: Walking, task: task(BUILDING) },
      'Building a house': { state: Working, task: task(BUILDING) },
      'Walking to the camp for food': { task: task(STOCKING), carried: Good.None },
      'Carrying food home': { task: task(STOCKING), carried: Good.Food },
    };
    expect([...seen.keys()].sort()).toEqual(Object.keys(expected).sort());
    for (const [words, when] of Object.entries(expected)) expect(seen.get(words), words).toMatchObject(when);
  });

  it('says a waiting settler is idle, names goods it cannot see, and says what it carries', () => {
    const map = mapFrom(Array.from({ length: 12 }, () => '.'.repeat(12)));
    const facts = (state: number, taskValue: number, carried: Good): Facts => ({
      map,
      fields: createFieldTiles(map.size * map.size, frostTick(map.seed, 0)),
      orders: createOrders(map, at(map, 6, 6)),
      camp: at(map, 6, 6),
      frame: {
        tick: 0,
        villagers: Float32Array.of(3.5, 3.5),
        carried: Uint8Array.of(carried),
        states: Uint8Array.of(state),
        tasks: Uint8Array.of(taskValue),
        taskTiles: Int32Array.of(at(map, 2, 2)),
        destinations: Int32Array.of(-1),
        names: Uint16Array.of(0),
        sexes: Uint8Array.of(Sex.Man),
        households: Int16Array.of(0),
        lodgings: Int16Array.of(NO_HOME),
        children: Uint8Array.of(0),
        mothers: Int32Array.of(-1),
        fathers: Int32Array.of(-1),
        homes: Int16Array.of(NO_HOME),
        couples: Int32Array.of(0, -1),
        workplaces: Int16Array.of(-1),
        hired: Uint32Array.of(0),
        missedMeals: Uint8Array.of(0),
        coldNights: Uint8Array.of(0),
        health: Uint8Array.of(10),
        stockGoods: Uint8Array.of(carried),
        worn: Uint8Array.of(Good.None),
        leaves: Uint8Array.of(0),
        weapons: Uint8Array.of(Good.None),
        squads: Int16Array.of(-1),
        squadKinds: new Uint8Array(0),
        squadNumbers: new Uint16Array(0),
        squadPosts: new Uint8Array(0),
        squadMen: new Int32Array(0),
        squadTiles: new Int32Array(0),
        levyStands: false,
        causes: Uint8Array.of(Cause.None),
        ages: Uint8Array.of(24),
        bornThisYear: 0,
        diedThisYear: 0,
        storeFood: new Uint16Array(STORES),
        campFoodLimit: 40,
        storeInbound: new Uint16Array(STORES),
        storeFirewood: new Uint16Array(STORES),
        workshopHeld: new Uint16Array(MAX_SITES),
        firesLastNight: new Uint8Array(STORES),
        workshopStops: new Uint8Array(MAX_SITES),
        animals: new Float32Array(0),
        animalStates: new Uint8Array(0),
        monsters: new Float32Array(0),
        monsterStates: new Uint8Array(0),
        monsterHealth: new Uint8Array(0),
        workplaceBroughtIn: new Uint16Array(MAX_SITES),
        workplaceLost: new Uint16Array(MAX_SITES),
        workplaceBroughtInLastYear: new Uint16Array(MAX_SITES),
        workplaceLostLastYear: new Uint16Array(MAX_SITES),
      },
    });
    const panel = (state: number, taskValue: number, carried: Good) => readPanel({ kind: 'villager', id: 0 }, facts(state, taskValue, carried));

    expect(panel(VillagerState.Waiting, task(GATHERING), Good.None).rows.slice(0, 2)).toEqual([
      { label: 'Doing', value: 'Idle' },
      { label: 'Carries', value: 'Nothing' },
    ]);
    expect(panel(VillagerState.Walking, task(CARRYING), Good.None).rows[0]!.value).toBe('Walking to pick up goods');
    expect(panel(VillagerState.Walking, task(CARRYING), Good.Log)).toEqual({
      kind: 'villager',
      title: 'Edrik',
      rows: [
        { label: 'Doing', value: 'Carrying a log to the stockpile' },
        { label: 'Carries', value: '1 log' },
        { label: 'Job', value: 'None' },
        { label: 'Sex and age', value: 'Man, 24' },
        { label: 'Household', value: 'Edrik' },
        { label: 'Home', value: 'None, sleeps at the camp' },
        { label: 'Missed meals', value: 'None' },
        { label: 'Cold nights', value: 'None' },
      ],
    });
    expect(panel(VillagerState.Working, task(SUPPLYING), Good.Stone).rows[1]).toEqual({ label: 'Carries', value: '1 stone' });
    expect(panel(VillagerState.Walking, task(STOCKING), Good.Food).rows.slice(0, 2)).toEqual([
      { label: 'Doing', value: 'Carrying food home' },
      { label: 'Carries', value: '1 food' },
    ]);
  });

  it('is titled with the settler\'s name and says its sex and age, its household with the others in it, and its home once a house is finished', () => {
    const sim = settlement(SEED);
    const panel = (id: number) => readPanel({ kind: 'villager', id }, factsOf(sim));
    const rows = (id: number) => Object.fromEntries(panel(id).rows.slice(2).map(({ label, value }) => [label, value]));

    expect(panel(0).title).toBe('Merek');
    expect(rows(0)).toEqual({ Job: 'None', 'Sex and age': 'Man, 26', Household: 'Merek and Elsi', Home: 'None, sleeps at the camp', 'Missed meals': 'None', 'Cold nights': 'None' });
    expect(panel(1).title).toBe('Elsi');
    expect(rows(1)).toEqual({ Job: 'None', 'Sex and age': 'Woman, 29', Household: 'Merek and Elsi', Home: 'None, sleeps at the camp', 'Missed meals': 'None', 'Cold nights': 'None' });
    expect(rows(2)).toMatchObject({ 'Sex and age': 'Man, 23', Household: `${panel(2).title} and ${panel(3).title}` });

    while (sim.orders.sites.state[0] !== SiteState.Built) step(sim);
    expect(rows(0).Home).toBe('A house');
    expect(rows(1).Home).toBe('A house');
    expect(rows(2).Home).toBe('None, sleeps at the camp');
  });

  it('names a household of one settler alone', () => {
    const panel = readPanel({ kind: 'villager', id: 2 }, factsOf(settlement(SEED, 3)));
    expect(panel.rows.find((row) => row.label === 'Household')!.value).toBe(panel.title);
  });

  it('stays on a selected settler while it is in its house, reading At home, with no ring, and rings it again where it comes out at dawn', () => {
    const sim = settlement(SEED);
    const merek: Selection = { kind: 'villager', id: 0 };
    while (sim.villagers.state[0] !== VillagerState.Inside) step(sim);
    const door = { x: sim.villagers.x[0]!, y: sim.villagers.y[0]! };
    expect(settler(factsOf(sim), 0)).toBe('At home');
    expect(markPlace(merek, factsOf(sim))).toBeNull();

    while (sim.villagers.state[0] === VillagerState.Inside) {
      step(sim);
      expect(keepSelection(merek, sim.orders)).toBe(merek);
    }
    expect(settler(factsOf(sim), 0)).not.toBe('At home');
    const ring = markPlace(merek, factsOf(sim))!;
    expect(ring).toEqual({ x: sim.villagers.x[0], y: sim.villagers.y[0], radius: 0.55 });
    expect([Math.floor(ring.x), Math.floor(ring.y)]).toEqual([Math.floor(door.x), Math.floor(door.y)]);
  });

  it('counts the meals a settler missed in a row, says it is hungry, and stays open with no ring once it died of hunger', () => {
    const map = mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24)), SEED);
    const sim = createSim(map, { villagers: 2, monsters: 0, campFood: 0, settlers: [{ members: [{ sex: Sex.Man, age: 40 }, { sex: Sex.Woman, age: 38 }] }] });
    const merek: Selection = { kind: 'villager', id: 0 };
    const row = (label: string) => readPanel(merek, factsOf(sim)).rows.find((entry) => entry.label === label)!.value;
    const seen = [row('Missed meals')];
    while (sim.villagers.state[0] !== VillagerState.Dead) {
      step(sim);
      if (seen.at(-1) !== row('Missed meals')) seen.push(row('Missed meals'));
    }
    expect(seen).toEqual(['None', '1, hungry', '2, hungry', '3']);
    expect(row('Doing')).toBe('Died of hunger at 41');
    expect(keepSelection(merek, sim.orders)).toBe(merek);
    expect(markPlace(merek, factsOf(sim))).toBeNull();
    expect(readPanel({ kind: 'villager', id: 1 }, factsOf(sim)).rows.find((entry) => entry.label === 'Household')!.value).toBe('Elsi, 1 died');
  });

  it('says a settler that missed a meal walks home or to the camp to eat, and eats there', () => {
    const map = mapFrom(Array.from({ length: 32 }, () => '.'.repeat(32)), SEED);
    const sim = createSim(map, { villagers: 3, monsters: 0 });
    expect(applyCommand(sim, { kind: 'place', building: Building.House, x: 4, y: 4 })).toMatchObject({ ok: true });
    const house = sim.orders.siteOf[at(sim.map, 4, 4)]!;
    finishBuilding(sim, house);
    sim.stores.held[Good.Food - 1]![house] = 2;
    for (const id of [0, 2]) {
      sim.villagers.x[id] = sim.villagers.targetX[id] = 28.5;
      sim.villagers.y[id] = sim.villagers.targetY[id] = 28.5;
      sim.villagers.missedMeals[id] = 1;
    }
    const seen = [new Set<string>(), new Set<string>()];
    while (sim.tally.meals < 2) {
      step(sim);
      const facts = factsOf(sim);
      seen[0]!.add(settler(facts, 0));
      seen[1]!.add(settler(facts, 2));
    }
    expect(seen[0]).toEqual(new Set(['Idle', 'Walking home to eat']));
    expect(seen[1]).toEqual(new Set(['Idle', 'Walking to the camp to eat']));
    // A settler eats on the tick it arrives, so it reads Eating only when its half-rate skips that tick.
    const facts = factsOf(sim);
    facts.frame.states[2] = VillagerState.Working;
    facts.frame.tasks[2] = task(EATING);
    facts.frame.taskTiles[2] = sim.camp;
    expect(settler(facts, 2)).toBe('Eating');
  });
});

/**
 * Four settlers of seed 7 at the camp of an open map, a grove east of it, and
 * a forager's hut between them, finished at once, so its two places are
 * filled by the settlers nearest it.
 */
function hutSettlement(campFood?: number): { sim: Sim; slot: number } {
  const rows = Array.from({ length: 32 }, (_, y) => Array.from({ length: 32 }, (_, x) => (x >= 22 && x <= 28 && y >= 6 && y <= 26 ? 'T' : '.')).join(''));
  const sim = createSim(mapFrom(rows, SEED), { villagers: 4, monsters: 0, ...(campFood === undefined ? {} : { campFood }) });
  const x = (sim.camp % sim.map.size) + 4;
  const y = Math.floor(sim.camp / sim.map.size);
  expect(applyCommand(sim, { kind: 'place', building: Building.Hut, x, y })).toMatchObject({ ok: true });
  const slot = sim.orders.siteOf[at(sim.map, x, y)]!;
  finishBuilding(sim, slot);
  return { sim, slot };
}

/** The settlers that work at a slot, in the order they took their places. */
const workersOf = (sim: Sim, slot: number) =>
  [...sim.villagers.workplace.subarray(0, sim.villagers.count).keys()].filter((id) => sim.villagers.workplace[id] === slot).sort((a, b) => sim.villagers.hired[a]! - sim.villagers.hired[b]!);

const nameOfId = (sim: Sim, id: number) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!);

describe('the levy in the panels', () => {
  it("a workplace's Levy row reads that the bell calls its men, how many are levied while the levy stands, and its switch exempts them", () => {
    const { sim, slot } = hutSettlement();
    const hut: Selection = { kind: 'building', slot, anchor: sim.orders.sites.y[slot]! * sim.map.size + sim.orders.sites.x[slot]! };
    const levy = () => readPanel(hut, factsOf(sim)).rows.find(({ label }) => label === 'Levy')!;
    const men = workersOf(sim, slot).filter((id) => sim.villagers.sex[id] === Sex.Man).length;
    expect(levy()).toMatchObject({ value: 'Called by the bell', buttons: [{ text: 'Exempt', name: 'Exempt from the levy', disabled: false }] });
    applyCommand(sim, { kind: 'ringBell' });
    expect(levy().value).toBe(`${men} levied`);
    const command = levy().buttons![0]!.press();
    expect(command).toEqual({ kind: 'setSwitch', slot, switch: SiteSwitch.Exempt, on: true });
    applyCommand(sim, command);
    step(sim);
    expect(levy()).toMatchObject({ value: 'Exempt', buttons: [{ text: 'Call', name: 'Call to the levy' }] });
    expect(levy().buttons![0]!.press()).toEqual({ kind: 'setSwitch', slot, switch: SiteSwitch.Exempt, on: false });
  });

  it("a levied man's panel says he is levied and what he does in the levy, and his Carries row names his spear", () => {
    const sim = createSim(generateOpen(), { villagers: 2, monsters: 0, animals: false, strayNight: NO_STRAYS });
    const hutX = (sim.camp % sim.map.size) + 6;
    const hutY = Math.floor(sim.camp / sim.map.size);
    expect(applyCommand(sim, { kind: 'place', building: Building.Spearmaker, x: hutX, y: hutY })).toMatchObject({ ok: true });
    const slot = sim.orders.siteOf[at(sim.map, hutX, hutY)]!;
    finishBuilding(sim, slot);
    applyCommand(sim, { kind: 'setPlaces', slot, places: 0 });
    sim.stores.held[Good.Spear - 1]![slot] = 1;
    const row = (label: string) => readPanel({ kind: 'villager', id: 0 }, factsOf(sim)).rows.find((candidate) => candidate.label === label)!.value;
    applyCommand(sim, { kind: 'ringBell' });
    expect([row('Doing'), row('Carries')]).toEqual(['Levied, walking to fetch a spear', 'Nothing']);
    while (sim.villagers.weapon[0] === Good.None) step(sim);
    step(sim);
    expect([row('Doing'), row('Carries')]).toEqual(['Levied, walking to the camp', 'A spear']);
    while (sim.villagers.state[0] !== VillagerState.Standing) step(sim);
    expect(row('Doing')).toBe('Levied, standing at the camp');
    const standing = sim.villagers.x[0]!;
    sim.villagers.x[0] = standing + 10;
    expect(row('Doing')).toBe('Levied, walking to the camp');
    sim.villagers.x[0] = standing;
    sim.villagers.state[0] = VillagerState.Fighting;
    expect(row('Doing')).toBe('Levied, fighting a shambler');
    sim.villagers.state[0] = VillagerState.ShutOut;
    expect(row('Doing')).toBe('Levied, shut out by a closed gate');
    applyCommand(sim, { kind: 'ringBell' });
    sim.villagers.carried[0] = Good.Log;
    expect([row('Doing'), row('Carries')]).toEqual(['Idle', '1 log, spear']);
  });

  it('a settler a closed gate shuts out says so in his Doing row, by day and by night, whatever task he holds', () => {
    const sim = createSim(generateOpen(), { villagers: 2, monsters: 0, animals: false, strayNight: NO_STRAYS });
    const doing = () => settler(factsOf(sim), 0);
    sim.villagers.state[0] = VillagerState.ShutOut;
    expect(doing()).toBe('Shut out by a closed gate');
    sim.villagers.task[0] = task(GATHERING);
    expect(doing()).toBe('Shut out by a closed gate');
    sim.tick += TICKS_PER_DAY / 2;
    expect(doing()).toBe('Shut out by a closed gate');
  });
});

describe("a forager's hut's panel", () => {
  it('says what the hut does, names its two foragers in the order they came, and reads both its places filled', () => {
    const { sim, slot } = hutSettlement();
    const [first, second] = workersOf(sim, slot);
    const hut: Selection = { kind: 'building', slot, anchor: sim.orders.sites.y[slot]! * sim.map.size + sim.orders.sites.x[slot]! };
    expect(readPanel(hut, factsOf(sim))).toMatchObject({
      kind: 'hut',
      title: "Forager's hut",
      note: 'Its foragers pick food in the forest within 20 tiles and carry it to the nearest store with room.',
      rows: [
        { label: 'Foragers', value: `${nameOfId(sim, first!)} and ${nameOfId(sim, second!)}` },
        {
          label: 'Places',
          value: '2 of 2',
          buttons: [
            { text: '−', name: 'Fewer places', disabled: false },
            { text: '+', name: 'More places', disabled: true },
          ],
        },
        { label: 'Levy', value: 'Called by the bell', buttons: [{ text: 'Exempt', name: 'Exempt from the levy', disabled: false }] },
      ],
    });
  });

  it('sends one place fewer and one more with its buttons, frees the forager that came last, and stops at either end', () => {
    const { sim, slot } = hutSettlement();
    const [first, second] = workersOf(sim, slot);
    const hut: Selection = { kind: 'building', slot, anchor: sim.orders.sites.y[slot]! * sim.map.size + sim.orders.sites.x[slot]! };
    const rows = () => readPanel(hut, factsOf(sim)).rows;
    const press = (name: string) => {
      const button = rows()[1]!.buttons!.find((candidate) => candidate.name === name)!;
      expect(button.disabled, name).toBe(false);
      const command = button.press();
      applyCommand(sim, command);
      return command;
    };

    expect(press('Fewer places')).toEqual({ kind: 'setPlaces', slot, places: 1 });
    expect(rows().map(({ value }) => value)).toEqual([nameOfId(sim, first!), '1 of 2', 'Called by the bell']);
    expect(readPanel({ kind: 'villager', id: second! }, factsOf(sim)).rows.find(({ label }) => label === 'Job')!.value).toBe('None');
    expect(press('Fewer places')).toEqual({ kind: 'setPlaces', slot, places: 0 });
    expect(rows()[0]!.value).toBe('Nobody');
    expect(rows()[1]).toMatchObject({ value: '0 of 2', buttons: [{ disabled: true }, { disabled: false }] });
    expect(press('More places')).toEqual({ kind: 'setPlaces', slot, places: 1 });
    expect(press('More places')).toEqual({ kind: 'setPlaces', slot, places: 2 });
    expect(rows()[1]).toMatchObject({ value: '2 of 2', buttons: [{ disabled: false }, { disabled: true }] });
  });

  it('is the panel of a hut site, with its 8 logs and no stone, until the hut is finished', () => {
    const map = mapFrom(Array.from({ length: 16 }, () => '.'.repeat(16)));
    const orders = createOrders(map, at(map, 12, 12));
    expect(applyOrder(map, orders, { kind: 'place', building: Building.Hut, x: 4, y: 4 })).toMatchObject({ ok: true });
    const slot = orders.siteOf[at(map, 4, 4)]!;
    const site: Selection = { kind: 'building', slot, anchor: at(map, 4, 4) };
    const { frame } = siteFacts();
    const facts: Facts = {
      map,
      fields: createFieldTiles(map.size * map.size, frostTick(map.seed, 0)),
      orders,
      camp: at(map, 12, 12),
      frame: frame([4.5, 4.5, 8.5, 8.5], [task(BUILDING), task(SUPPLYING)], [at(map, 4, 4), at(map, 9, 9)], [VillagerState.Working, VillagerState.Walking]),
    };
    facts.frame.carried[1] = Good.Log;
    facts.frame.destinations[1] = at(map, 4, 4);
    expect(readPanel(site, facts)).toEqual({
      kind: 'hutSite',
      title: "Forager's hut site",
      rows: [
        { label: 'Logs', value: '0/8' },
        { label: 'Work', value: 'Waiting for materials' },
        { label: 'Builders', value: '1' },
      ],
    });
    expect(readPanel({ kind: 'villager', id: 0 }, facts).rows[0]).toEqual({ label: 'Doing', value: "Building a forager's hut" });
    expect(readPanel({ kind: 'villager', id: 1 }, facts).rows[0]).toEqual({ label: 'Doing', value: "Carrying a log to a forager's hut site" });
  });
});

describe("a forager's panel", () => {
  it('reads its job and what it does through a spring day: walking to a tree, foraging, and carrying the food to the camp', () => {
    const { sim, slot } = hutSettlement();
    const foragers = workersOf(sim, slot);
    const others = [0, 1, 2, 3].filter((id) => !foragers.includes(id));
    const row = (id: number, label: string) => readPanel({ kind: 'villager', id }, factsOf(sim)).rows.find((entry) => entry.label === label)!.value;
    expect(foragers.map((id) => row(id, 'Job'))).toEqual(['Forager', 'Forager']);
    expect(others.map((id) => row(id, 'Job'))).toEqual(['None', 'None']);

    const seen = new Set<string>();
    while (!isNight(sim.tick)) {
      step(sim);
      for (const id of foragers) seen.add(row(id, 'Doing'));
    }
    expect(seen).toEqual(new Set(['Walking to a tree to forage', 'Foraging', 'Carrying food to the camp', 'Looking for forage']));
  });

  it('says it finds nothing to forage in winter', () => {
    const { sim, slot } = hutSettlement(200);
    const foragers = workersOf(sim, slot);
    while (dateAt(sim.tick).season !== 'Winter' || dateAt(sim.tick).minuteOfDay < 12 * 60) step(sim);
    expect(foragers.map((id) => settler(factsOf(sim), id))).toEqual(['Idle, nothing grows until spring', 'Idle, nothing grows until spring']);
  });

  it('says it waits for room while no store has room, counting the food on its way into the camp', () => {
    const { sim, slot } = hutSettlement(39);
    const foragers = workersOf(sim, slot);
    const FORAGE = task(FORAGING);
    while (!foragers.some((id) => sim.villagers.task[id] === FORAGE)) step(sim);
    for (let tick = 0; tick < 50; tick++) step(sim);
    const idle = foragers.filter((id) => sim.villagers.task[id] !== FORAGE);
    expect([sim.stores.held[Good.Food - 1]![CAMP_STORE], idle.length]).toEqual([39, 1]);
    expect(settler(factsOf(sim), idle[0]!)).toBe('Idle, waiting for room in a store');
  });
});

/**
 * One hunter and one settler without a job at the camp of an open map of 38
 * by 38 tiles, too small for a deer of its own, with a hunter's lodge at
 * (4, 4) whose one filled place takes the settler nearest it.
 */
function lodgeSettlement(): { sim: Sim; slot: number; hunter: number } {
  const sim = createSim(mapFrom(Array.from({ length: 38 }, () => '.'.repeat(38)), SEED), { villagers: 2, monsters: 0 });
  expect(applyCommand(sim, { kind: 'place', building: Building.Lodge, x: 4, y: 4 })).toMatchObject({ ok: true });
  const slot = sim.orders.siteOf[at(sim.map, 4, 4)]!;
  finishBuilding(sim, slot);
  applyCommand(sim, { kind: 'setPlaces', slot, places: 1 });
  return { sim, slot, hunter: workersOf(sim, slot)[0]! };
}

/** Four settlers on open grass and a farm 4 tiles east of the camp, finished at once, whose two farmers are the nearest settlers. */
function farmSettlement(campFood?: number): { sim: Sim; slot: number; selection: Selection } {
  const sim = createSim(mapFrom(Array.from({ length: 48 }, () => '.'.repeat(48)), SEED), { villagers: 4, monsters: 0, ...(campFood === undefined ? {} : { campFood }) });
  const x = (sim.camp % sim.map.size) + 4;
  const y = Math.floor(sim.camp / sim.map.size);
  expect(applyCommand(sim, { kind: 'place', building: Building.Farm, x, y })).toMatchObject({ ok: true });
  const slot = sim.orders.siteOf[at(sim.map, x, y)]!;
  finishBuilding(sim, slot);
  return { sim, slot, selection: { kind: 'building', slot, anchor: at(sim.map, x, y) } };
}

describe("a farm's panel and a farmer's panel", () => {
  const field = (sim: Sim, x0: number, y0: number, x1: number, y1: number) =>
    expect(applyCommand(sim, { kind: 'markArea', order: 'field', area: { x0, y0, x1, y1 } })).toMatchObject({ ok: true });
  const farmRow = (sim: Sim, selection: Selection, label: string) => readPanel(selection, factsOf(sim)).rows.find((row) => row.label === label)!.value;

  it('says what the farm does, names its two farmers, reads its places, and says what they do', () => {
    const { sim, slot, selection } = farmSettlement();
    const [first, second] = workersOf(sim, slot);
    expect(readPanel(selection, factsOf(sim))).toMatchObject({
      kind: 'farm',
      title: 'Farm',
      note: 'Its farmers sow the fields within 20 tiles in spring and cut the crop once it is ripe.',
      rows: [
        { label: 'Farmers', value: `${nameOfId(sim, first!)} and ${nameOfId(sim, second!)}` },
        { label: 'Places', value: '2 of 2' }, { label: 'Levy', value: 'Called by the bell' },
        { label: 'Doing', value: 'Idle, no field within 20 tiles of the farm' },
        { label: 'Fields', value: 'None' },
        { label: 'This year', value: '0 food cut, 0 tiles lost' },
      ],
    });
    expect(farmRow(sim, { kind: 'building', slot, anchor: selection.kind === 'building' ? selection.anchor : 0 }, 'Doing')).toBe('Idle, no field within 20 tiles of the farm');
    applyCommand(sim, { kind: 'setPlaces', slot, places: 0 });
    expect(farmRow(sim, selection, 'Doing')).toBe('Nobody works here');
  });

  it('reads a farmer through a spring day: walking to a field, sowing it, and idle once the fields in reach are sown', () => {
    const { sim, slot, selection } = farmSettlement();
    const farmers = workersOf(sim, slot);
    const cx = sim.camp % sim.map.size;
    const cy = Math.floor(sim.camp / sim.map.size);
    field(sim, cx + 4, cy + 4, cx + 6, cy + 5);
    field(sim, cx - 18, cy + 1, cx - 17, cy + 1);
    expect(farmers.map((id) => readPanel({ kind: 'villager', id }, factsOf(sim)).rows.find((row) => row.label === 'Job')!.value)).toEqual(['Farmer', 'Farmer']);
    const seen = new Set<string>();
    const farm = new Set<string>();
    while (!isNight(sim.tick)) {
      step(sim);
      for (const id of farmers) seen.add(settler(factsOf(sim), id));
      farm.add(farmRow(sim, selection, 'Doing'));
    }
    expect(sim.tally.sown).toBe(6);
    expect(seen).toEqual(new Set(['Walking to a field to sow', 'Sowing a field', 'Looking for a field to sow', 'Idle, the fields are sown']));
    expect(farm).toContain('Sowing a field');
    expect(farm).toContain('Sowing a field; Walking to a field to sow');
    expect(farm).toContain('Idle, the fields are sown');
  });

  it('says nothing is sown until spring, in summer, with bare fields in reach', () => {
    const { sim, slot } = farmSettlement(100);
    const farmers = workersOf(sim, slot);
    while (dateAt(sim.tick).season !== 'Summer' || dateAt(sim.tick).minuteOfDay < 12 * 60) step(sim);
    const cx = sim.camp % sim.map.size;
    const cy = Math.floor(sim.camp / sim.map.size);
    field(sim, cx + 4, cy + 4, cx + 6, cy + 5);
    step(sim);
    expect(farmers.map((id) => settler(factsOf(sim), id))).toEqual(['Idle, nothing is sown until spring', 'Idle, nothing is sown until spring']);
  });
});

describe("a farmer's panel through the harvest", () => {
  /** Two settlers, both farmers of a farm 4 tiles east of the camp, and a field of 2 tiles they sow on day 1, so none but they carry its food. */
  function harvest(campFood: number): { sim: Sim; slot: number; farmers: number[]; selection: Selection } {
    const sim = createSim(mapFrom(Array.from({ length: 48 }, () => '.'.repeat(48)), SEED), { villagers: 2, monsters: 0, campFood, animals: false });
    const x = (sim.camp % sim.map.size) + 4;
    const y = Math.floor(sim.camp / sim.map.size);
    expect(applyCommand(sim, { kind: 'place', building: Building.Farm, x, y })).toMatchObject({ ok: true });
    const slot = sim.orders.siteOf[at(sim.map, x, y)]!;
    finishBuilding(sim, slot);
    expect(applyCommand(sim, { kind: 'markArea', order: 'field', area: { x0: x, y0: y + 4, x1: x + 1, y1: y + 4 } })).toMatchObject({ ok: true });
    while (sim.tally.sown < 2) step(sim);
    return { sim, slot, farmers: workersOf(sim, slot), selection: { kind: 'building', slot, anchor: at(sim.map, x, y) } };
  }
  const doing = (sim: Sim, selection: Selection) => readPanel(selection, factsOf(sim)).rows.find((row) => row.label === 'Doing')!.value;

  it('reads that the crop is growing in summer, then walking to cut, cutting, fetching and carrying the food in, and nothing to do once all is in', () => {
    const { sim, farmers, selection } = harvest(60);
    while (dateAt(sim.tick).day < 4 || dateAt(sim.tick).minuteOfDay < 12 * 60) step(sim);
    expect(farmers.map((id) => settler(factsOf(sim), id))).toEqual(['Idle, the crop is growing', 'Idle, the crop is growing']);
    expect(doing(sim, selection)).toBe('Idle, the crop is growing');
    const seen = new Set<string>();
    const farm = new Set<string>();
    while (sim.tally.reapedIn < 8) {
      step(sim);
      if (isNight(sim.tick)) continue;
      for (const id of farmers) seen.add(settler(factsOf(sim), id));
      farm.add(doing(sim, selection));
    }
    expect(seen).toEqual(
      new Set([
        'Idle, the crop is growing',
        'Resting at the camp',
        'Looking for a crop to cut',
        'Walking to a field to cut',
        'Cutting the crop',
        'Walking to a field to pick up food',
        'Carrying food to the camp',
        'Idle, nothing is sown until spring',
      ]),
    );
    expect(farm).toContain('Cutting the crop');
    expect(farm).toContain('Carrying food to the camp; Walking to a field to pick up food');
    step(sim);
    expect(farmers.map((id) => settler(factsOf(sim), id))).toEqual(['Idle, nothing is sown until spring', 'Idle, nothing is sown until spring']);
  });

  it('waits for room in a store while a ripe tile stands and every store is full, and looks for a crop to cut once there is room', () => {
    const { sim, farmers } = harvest(60);
    while (dateAt(sim.tick).day < 6 || dateAt(sim.tick).minuteOfDay < 12 * 60) {
      step(sim);
      if (dateAt(sim.tick).day >= 6) sim.stores.held[Good.Food - 1]![CAMP_STORE] = sim.stores.campLimit;
    }
    expect(sim.tally.cut).toBe(0);
    expect(farmers.map((id) => settler(factsOf(sim), id))).toEqual(['Idle, waiting for room in a store', 'Idle, waiting for room in a store']);
    sim.stores.held[Good.Food - 1]![CAMP_STORE] = 0;
    expect(settler(factsOf(sim), farmers[0]!)).toBe('Looking for a crop to cut');
  });
});

describe("a farmer's panel through the frost", () => {
  it('waits for room before the frost, says the ground is frozen from the frost to the first dawn of spring, and sows after it', () => {
    const sim = createSim(mapFrom(Array.from({ length: 48 }, () => '.'.repeat(48)), SEED), { villagers: 2, monsters: 0, campFood: 60, animals: false });
    const x = (sim.camp % sim.map.size) + 4;
    const y = Math.floor(sim.camp / sim.map.size);
    expect(applyCommand(sim, { kind: 'place', building: Building.Farm, x, y })).toMatchObject({ ok: true });
    const slot = sim.orders.siteOf[at(sim.map, x, y)]!;
    finishBuilding(sim, slot);
    expect(applyCommand(sim, { kind: 'place', building: Building.House, x: x - 8, y: y - 8 })).toMatchObject({ ok: true });
    const house = sim.orders.siteOf[at(sim.map, x - 8, y - 8)]!;
    finishBuilding(sim, house);
    sim.stores.held[Good.Firewood - 1]![house] = 12;
    expect(applyCommand(sim, { kind: 'markArea', order: 'field', area: { x0: x, y0: y + 4, x1: x + 1, y1: y + 4 } })).toMatchObject({ ok: true });
    const farmers = workersOf(sim, slot);
    const byDay = new Map<number, Set<string>>();
    while (sim.tally.sown < 4) {
      step(sim);
      const { day } = dateAt(sim.tick);
      if (day >= 6 && sim.tick < sim.fields.frostAt) sim.stores.held[Good.Food - 1]![CAMP_STORE] = sim.stores.campLimit;
      if (day < 9 || isNight(sim.tick)) continue;
      const seen = byDay.get(day) ?? new Set<string>();
      for (const id of farmers) seen.add(settler(factsOf(sim), id));
      byDay.set(day, seen);
    }
    expect(sim.fields.frostAt).toBe(frostTick(SEED, 1));
    const idle = (day: number) => [...byDay.get(day)!].filter((words) => words.startsWith('Idle')).sort();
    expect([9, 10, 11, 12].map(idle)).toEqual([['Idle, waiting for room in a store'], ['Idle, the ground is frozen'], ['Idle, the ground is frozen'], ['Idle, the ground is frozen']]);
    expect(byDay.get(13)).toContain('Sowing a field');
    expect(idle(13)).not.toContain('Idle, the ground is frozen');
    expect([sim.tally.lost, sim.tally.froze, sim.tally.starved]).toEqual([2, 0, 0]);
  });
});

describe("a farm's panel of its fields and its years", () => {
  const field = (sim: Sim, x0: number, y0: number, x1: number, y1: number) =>
    expect(applyCommand(sim, { kind: 'markArea', order: 'field', area: { x0, y0, x1, y1 } })).toMatchObject({ ok: true });
  const farmRow = (sim: Sim, selection: Selection, label: string) => readPanel(selection, factsOf(sim)).rows.find((row) => row.label === label)?.value;
  const runTo = (sim: Sim, done: () => boolean) => {
    while (!done()) step(sim);
  };
  /** The first tick of calendar year 2: a year from the midnight before the opening minute of day 1. */
  const YEAR_TWO = TICKS_PER_YEAR - (OPENING_MINUTE * TICKS_PER_DAY) / MINUTES_PER_DAY;

  it('counts the field tiles in its reach as bare, sown, ripe, cut, and killed, naming only the states that hold any, and the food cut and the tiles lost', () => {
    const { sim, selection } = farmSettlement(60);
    const cx = sim.camp % sim.map.size;
    const cy = Math.floor(sim.camp / sim.map.size);
    field(sim, cx + 4, cy + 4, cx + 7, cy + 5);
    field(sim, cx - 18, cy + 1, cx - 17, cy + 1);
    const fields = () => farmRow(sim, selection, 'Fields');
    expect(fields()).toBe('8 bare');
    runTo(sim, () => sim.tally.sown === 3);
    expect(fields()).toBe('5 bare, 3 sown');
    runTo(sim, () => sim.tally.sown === 8);
    expect(fields()).toBe('8 sown');
    runTo(sim, () => sim.tally.ripened === 8);
    expect(fields()).toBe('8 ripe');
    runTo(sim, () => sim.tally.cut === 3);
    expect([fields(), farmRow(sim, selection, 'This year')]).toEqual(['5 ripe, 3 cut', '12 food cut, 0 tiles lost']);
    sim.fields.frostAt = sim.tick;
    step(sim);
    expect([fields(), farmRow(sim, selection, 'This year')]).toEqual(['3 cut, 5 killed', '12 food cut, 5 tiles lost']);
  });

  it('reads 1 tile lost in the singular, and a field of killed tiles alone', () => {
    const { sim, selection } = farmSettlement();
    const cx = sim.camp % sim.map.size;
    const cy = Math.floor(sim.camp / sim.map.size);
    field(sim, cx + 4, cy + 4, cx + 4, cy + 4);
    runTo(sim, () => sim.tally.sown === 1);
    sim.fields.frostAt = sim.tick;
    step(sim);
    expect([farmRow(sim, selection, 'Fields'), farmRow(sim, selection, 'This year')]).toEqual(['1 killed', '0 food cut, 1 tile lost']);
  });

  it('counts the tiles in the reach of two farms on both panels, and the food of a cut only on the panel of the farm whose farmer cut it', () => {
    const { sim, slot, selection } = farmSettlement(60);
    const cx = sim.camp % sim.map.size;
    const cy = Math.floor(sim.camp / sim.map.size);
    expect(applyCommand(sim, { kind: 'place', building: Building.Farm, x: cx + 20, y: cy })).toMatchObject({ ok: true });
    const other = sim.orders.siteOf[at(sim.map, cx + 20, cy)]!;
    finishBuilding(sim, other);
    applyCommand(sim, { kind: 'setPlaces', slot: other, places: 0 });
    const otherSelection: Selection = { kind: 'building', slot: other, anchor: at(sim.map, cx + 20, cy) };
    field(sim, cx + 10, cy + 2, cx + 12, cy + 2);
    field(sim, cx - 12, cy + 2, cx - 12, cy + 2);
    runTo(sim, () => sim.tally.sown === 4);
    expect([farmRow(sim, selection, 'Fields'), farmRow(sim, otherSelection, 'Fields')]).toEqual(['4 sown', '3 sown']);
    runTo(sim, () => sim.tally.cut === 4);
    expect([farmRow(sim, selection, 'Fields'), farmRow(sim, otherSelection, 'Fields')]).toEqual(['4 cut', '3 cut']);
    expect([farmRow(sim, selection, 'This year'), farmRow(sim, otherSelection, 'This year')]).toEqual(['16 food cut, 0 tiles lost', '0 food cut, 0 tiles lost']);
    expect(workersOf(sim, other)).toEqual([]);
    expect(workersOf(sim, slot)).toHaveLength(2);
  });

  it('shows last year from the first tick of year 2, not a tick before, with what year 1 brought, and this year from 0', () => {
    const sim = createSim(mapFrom(Array.from({ length: 48 }, () => '.'.repeat(48)), SEED), { villagers: 1, monsters: 0, campFood: 60, animals: false });
    const x = (sim.camp % sim.map.size) + 4;
    const y = Math.floor(sim.camp / sim.map.size);
    expect(applyCommand(sim, { kind: 'place', building: Building.Farm, x, y })).toMatchObject({ ok: true });
    const slot = sim.orders.siteOf[at(sim.map, x, y)]!;
    finishBuilding(sim, slot);
    expect(applyCommand(sim, { kind: 'place', building: Building.House, x: x - 8, y: y - 8 })).toMatchObject({ ok: true });
    const house = sim.orders.siteOf[at(sim.map, x - 8, y - 8)]!;
    finishBuilding(sim, house);
    sim.stores.held[Good.Firewood - 1]![house] = 6;
    field(sim, x, y + 4, x + 1, y + 4);
    const selection: Selection = { kind: 'building', slot, anchor: at(sim.map, x, y) };
    const years = () => readPanel(selection, factsOf(sim)).rows.slice(4).map(({ label, value }) => [label, value]);
    runTo(sim, () => sim.tick === YEAR_TWO - 1);
    expect(sim.tally.cut).toBe(2);
    expect(years()).toEqual([['Fields', '2 cut'], ['This year', '8 food cut, 0 tiles lost']]);
    step(sim);
    expect(years()).toEqual([['Fields', '2 cut'], ['This year', '0 food cut, 0 tiles lost'], ['Last year', '8 food cut, 0 tiles lost']]);
  });
});

describe("a hunter's lodge's panel and a hunter's panel", () => {
  it('says what the lodge does and names its hunter, with its places', () => {
    const { sim, slot, hunter } = lodgeSettlement();
    const lodge: Selection = { kind: 'building', slot, anchor: at(sim.map, 4, 4) };
    expect(readPanel(lodge, factsOf(sim))).toMatchObject({
      kind: 'lodge',
      title: "Hunter's lodge",
      note: 'Its hunters hunt deer within 40 tiles and carry the food to the nearest store with room.',
      rows: [{ label: 'Hunters', value: nameOfId(sim, hunter) }, { label: 'Places', value: '1 of 2' }, { label: 'Levy', value: 'Called by the bell' }],
    });
    expect(readPanel({ kind: 'villager', id: hunter }, factsOf(sim)).rows.find(({ label }) => label === 'Job')!.value).toBe('Hunter');
  });

  it('reads what a hunter does through a hunt: stalking, aiming, idle once the only deer is killed, walking to its kill, and carrying the food to the camp', () => {
    const { sim, hunter } = lodgeSettlement();
    expect(settler(factsOf(sim), hunter)).toBe('Idle, no deer within 40 tiles of the lodge');
    const deer = addAnimal(sim.animals, AnimalKind.Deer, 30.5, 30.5);
    sim.animals.until[deer] = 1_000_000;
    expect(settler(factsOf(sim), hunter)).toBe('Looking for deer');
    while (!shotHits(sim.seed, sim.animals.shots)) sim.animals.shots++;
    const seen = new Set<string>();
    while (sim.tally.huntedIn === 0) {
      step(sim);
      seen.add(settler(factsOf(sim), hunter));
    }
    expect(seen).toEqual(
      new Set([
        'Looking for deer',
        'Stalking a deer',
        'Aiming at a deer',
        'Idle, no deer within 40 tiles of the lodge',
        'Walking to a kill to pick up food',
        'Carrying food to the camp',
      ]),
    );
  });

  it('says a hunter waits for room while no store has room', () => {
    const { sim, hunter } = lodgeSettlement();
    addAnimal(sim.animals, AnimalKind.Deer, 30.5, 30.5);
    sim.stores.held[Good.Food - 1]![CAMP_STORE] = sim.stores.campLimit;
    expect(settler(factsOf(sim), hunter)).toBe('Idle, waiting for room in a store');
  });
});

function siteFacts() {
  const map = mapFrom(Array.from({ length: 16 }, () => '.'.repeat(16)));
  const camp = at(map, 12, 12);
  const orders = createOrders(map, camp);
  expect(applyOrder(map, orders, { kind: 'place', building: Building.House, x: 4, y: 4 })).toMatchObject({ ok: true });
  const slot = orders.siteOf[at(map, 4, 4)]!;
  const building: Selection = { kind: 'building', slot, anchor: at(map, 4, 4) };
  const frame = (villagers: number[], tasks: number[], taskTiles: number[], states = tasks.map(() => VillagerState.Walking as number)) => ({
    tick: 0,
    villagers: Float32Array.from(villagers),
    carried: new Uint8Array(tasks.length),
    states: Uint8Array.from(states),
    tasks: Uint8Array.from(tasks),
    taskTiles: Int32Array.from(taskTiles),
    destinations: new Int32Array(tasks.length).fill(-1),
    names: new Uint16Array(tasks.length),
    sexes: new Uint8Array(tasks.length),
    households: Int16Array.from(tasks, (_, id) => id >> 1),
    lodgings: new Int16Array(tasks.length).fill(NO_HOME),
    children: new Uint8Array(tasks.length),
    mothers: new Int32Array(tasks.length).fill(-1),
    fathers: new Int32Array(tasks.length).fill(-1),
    homes: new Int16Array((tasks.length + 1) >> 1).fill(NO_HOME),
    couples: Int32Array.from({ length: ((tasks.length + 1) >> 1) * 2 }, (_, at) => (at < tasks.length ? at : -1)),
    workplaces: new Int16Array(tasks.length).fill(-1),
    hired: new Uint32Array(tasks.length),
    missedMeals: new Uint8Array(tasks.length),
    coldNights: new Uint8Array(tasks.length),
    health: new Uint8Array(tasks.length).fill(10),
    stockGoods: new Uint8Array(tasks.length),
    worn: new Uint8Array(tasks.length),
    leaves: new Uint8Array(tasks.length),
    weapons: new Uint8Array(tasks.length),
    squads: new Int16Array(tasks.length).fill(-1),
    squadKinds: new Uint8Array(0),
    squadNumbers: new Uint16Array(0),
    squadPosts: new Uint8Array(0),
    squadMen: new Int32Array(0),
    squadTiles: new Int32Array(0),
    levyStands: false,
    causes: new Uint8Array(tasks.length),
    ages: new Uint8Array(tasks.length),
    bornThisYear: 0,
    diedThisYear: 0,
    storeFood: new Uint16Array(STORES),
    campFoodLimit: 40,
    storeInbound: new Uint16Array(STORES),
    storeFirewood: new Uint16Array(STORES),
    workshopHeld: new Uint16Array(MAX_SITES),
    firesLastNight: new Uint8Array(STORES),
    workshopStops: new Uint8Array(MAX_SITES),
    animals: new Float32Array(0),
    animalStates: new Uint8Array(0),
    monsters: new Float32Array(0),
    monsterStates: new Uint8Array(0),
    monsterHealth: new Uint8Array(0),
    workplaceBroughtIn: new Uint16Array(MAX_SITES),
    workplaceLost: new Uint16Array(MAX_SITES),
    workplaceBroughtInLastYear: new Uint16Array(MAX_SITES),
    workplaceLostLastYear: new Uint16Array(MAX_SITES),
  });
  return { map, camp, orders, slot, building, frame };
}

/**
 * A woodcutter and a settler without a job at the camp of an open map of 38
 * by 38 tiles, with a woodshed, or another workshop that takes logs, at
 * (24, 12) whose one place takes the settler nearest it, and a stockpile of
 * `logs` logs at (28, 14).
 */
function woodshedSettlement(logs: number, building: Building = Building.Woodshed): { sim: Sim; slot: number; woodcutter: number; shed: Selection } {
  const sim = createSim(mapFrom(Array.from({ length: 38 }, () => '.'.repeat(38)), SEED), { villagers: 2, monsters: 0 });
  applyCommand(sim, { kind: 'markArea', order: 'stockpile', area: { x0: 28, y0: 14, x1: 28, y1: 14 } });
  sim.map.stackGood[at(sim.map, 28, 14)] = Good.Log;
  sim.map.stackSize[at(sim.map, 28, 14)] = logs;
  refreshStack(sim, at(sim.map, 28, 14));
  expect(applyCommand(sim, { kind: 'place', building, x: 24, y: 12 })).toMatchObject({ ok: true });
  const slot = sim.orders.siteOf[at(sim.map, 24, 12)]!;
  finishBuilding(sim, slot);
  return { sim, slot, woodcutter: workersOf(sim, slot)[0]!, shed: { kind: 'building', slot, anchor: at(sim.map, 24, 12) } };
}

const NO_LOG = 'Idle, no log in a stockpile within 30 tiles of the woodshed';

describe("a woodshed's panel and a woodcutter's panel", () => {
  it('says what the shed does, names its woodcutter, its firewood, and why the woodcutter stopped', () => {
    const { sim, woodcutter, shed } = woodshedSettlement(0);
    for (let tick = 0; tick < 10; tick++) step(sim);
    expect(readPanel(shed, factsOf(sim))).toMatchObject({
      kind: 'woodshed',
      title: 'Woodshed',
      note: 'Its woodcutter carries logs from the stockpiles within 30 tiles and splits each into 2 firewood.',
      rows: [
        { label: 'Woodcutter', value: nameOfId(sim, woodcutter) },
        { label: 'Places', value: '1 of 1' }, { label: 'Levy', value: 'Called by the bell' },
        { label: 'Firewood', value: '0 of 40' },
        { label: 'Doing', value: NO_LOG },
      ],
    });
    expect(readPanel({ kind: 'villager', id: woodcutter }, factsOf(sim)).rows.find(({ label }) => label === 'Job')!.value).toBe('Woodcutter');
    expect(settler(factsOf(sim), woodcutter)).toBe(NO_LOG);
  });

  it('reads what a woodcutter does through a split: to the stockpile for a log, carrying it to the shed, splitting it, then idle with 2 firewood in the shed', () => {
    const { sim, slot, woodcutter, shed } = woodshedSettlement(1);
    const seen = new Set<string>();
    const doing = new Set<string>();
    while (sim.workshops.stopped[slot] !== Stop.NoInput || sim.tally.made === 0) {
      step(sim);
      seen.add(settler(factsOf(sim), woodcutter));
      doing.add(readPanel(shed, factsOf(sim)).rows.find(({ label }) => label === 'Doing')!.value);
    }
    expect(seen).toEqual(new Set(['Looking for a log', 'Walking to a stockpile for a log', 'Carrying a log to the woodshed', 'Splitting a log', NO_LOG]));
    expect(doing).toEqual(seen);
    expect(readPanel(shed, factsOf(sim)).rows.find(({ label }) => label === 'Firewood')!.value).toBe('2 of 40');
  });

  it('says the woodshed is full, and that the building sites need the logs', () => {
    const full = woodshedSettlement(4);
    full.sim.stores.held[Good.Firewood - 1]![full.slot] = 39;
    for (let tick = 0; tick < 10; tick++) step(full.sim);
    expect(settler(factsOf(full.sim), full.woodcutter)).toBe('Idle, the woodshed is full');

    const kept = woodshedSettlement(4);
    expect(applyCommand(kept.sim, { kind: 'place', building: Building.House, x: 8, y: 30 })).toMatchObject({ ok: true });
    for (let tick = 0; tick < 10; tick++) step(kept.sim);
    expect(settler(factsOf(kept.sim), kept.woodcutter)).toBe('Idle, the building sites need the logs');
    expect(readPanel(kept.shed, factsOf(kept.sim)).rows.find(({ label }) => label === 'Doing')!.value).toBe('Idle, the building sites need the logs');
  });

  it('says nobody works at a shed whose place the player emptied', () => {
    const { sim, slot, shed } = woodshedSettlement(0);
    applyCommand(sim, { kind: 'setPlaces', slot, places: 0 });
    expect(readPanel(shed, factsOf(sim)).rows.filter(({ label }) => label !== 'Places' && label !== 'Levy' && label !== 'Firewood')).toEqual([
      { label: 'Woodcutter', value: 'Nobody' },
      { label: 'Doing', value: 'Nobody works here' },
    ]);
  });

  it('is the panel of a woodshed site, with its 6 logs and no stone, until the woodshed is finished', () => {
    const sim = createSim(mapFrom(Array.from({ length: 38 }, () => '.'.repeat(38)), SEED), { villagers: 0, monsters: 0 });
    expect(applyCommand(sim, { kind: 'place', building: Building.Woodshed, x: 24, y: 12 })).toMatchObject({ ok: true });
    const slot = sim.orders.siteOf[at(sim.map, 24, 12)]!;
    expect(readPanel({ kind: 'building', slot, anchor: at(sim.map, 24, 12) }, factsOf(sim))).toEqual({
      kind: 'woodshedSite',
      title: 'Woodshed site',
      rows: [
        { label: 'Logs', value: '0/6' },
        { label: 'Work', value: 'Waiting for materials' },
        { label: 'Builders', value: '0' },
      ],
    });
  });
});

const NO_LOG_FOR_SPEARS = "Idle, no log in a stockpile within 30 tiles of the spearmaker's hut";

describe("a spearmaker's hut's panel and a spearmaker's panel", () => {
  it('says what the hut does, names its spearmaker, its spears of 12, and what the spearmaker does through a spear', () => {
    const { sim, slot, woodcutter: spearmaker, shed: hut } = woodshedSettlement(1, Building.Spearmaker);
    const seen = new Set<string>();
    const doing = new Set<string>();
    while (sim.workshops.stopped[slot] !== Stop.NoInput || sim.tally.made === 0) {
      step(sim);
      seen.add(settler(factsOf(sim), spearmaker));
      doing.add(readPanel(hut, factsOf(sim)).rows.find(({ label }) => label === 'Doing')!.value);
    }
    expect(seen).toEqual(new Set(['Looking for a log', 'Walking to a stockpile for a log', "Carrying a log to the spearmaker's hut", 'Making a spear', NO_LOG_FOR_SPEARS]));
    expect(doing).toEqual(seen);
    expect(readPanel(hut, factsOf(sim))).toMatchObject({
      kind: 'spearmaker',
      title: "Spearmaker's hut",
      note: 'Its spearmaker carries logs from the stockpiles within 30 tiles and makes 1 spear from each.',
      rows: [
        { label: 'Spearmaker', value: nameOfId(sim, spearmaker) },
        { label: 'Places', value: '1 of 1' }, { label: 'Levy', value: 'Called by the bell' },
        { label: 'Spears', value: '1 of 12' },
        { label: 'Doing', value: NO_LOG_FOR_SPEARS },
      ],
    });
    expect(readPanel({ kind: 'villager', id: spearmaker }, factsOf(sim)).rows.find(({ label }) => label === 'Job')!.value).toBe('Spearmaker');
  });

  it("says the spearmaker's hut is full at 12 spears", () => {
    const { sim, slot, woodcutter: spearmaker, shed: hut } = woodshedSettlement(4, Building.Spearmaker);
    sim.stores.held[Good.Spear - 1]![slot] = 11;
    while (sim.workshops.stopped[slot] !== Stop.Full) step(sim);
    for (let tick = 0; tick < 10; tick++) step(sim);
    expect(settler(factsOf(sim), spearmaker)).toBe("Idle, the spearmaker's hut is full");
    expect(readPanel(hut, factsOf(sim)).rows.filter(({ label }) => label === 'Spears' || label === 'Doing')).toEqual([
      { label: 'Spears', value: '12 of 12' },
      { label: 'Doing', value: "Idle, the spearmaker's hut is full" },
    ]);
  });

  it("is the panel of a spearmaker's hut site, with its 6 logs and no stone, until the hut is finished", () => {
    const sim = createSim(mapFrom(Array.from({ length: 38 }, () => '.'.repeat(38)), SEED), { villagers: 0, monsters: 0 });
    expect(applyCommand(sim, { kind: 'place', building: Building.Spearmaker, x: 24, y: 12 })).toMatchObject({ ok: true });
    const slot = sim.orders.siteOf[at(sim.map, 24, 12)]!;
    expect(readPanel({ kind: 'building', slot, anchor: at(sim.map, 24, 12) }, factsOf(sim))).toEqual({
      kind: 'spearmakerSite',
      title: "Spearmaker's hut site",
      rows: [
        { label: 'Logs', value: '0/6' },
        { label: 'Work', value: 'Waiting for materials' },
        { label: 'Builders', value: '0' },
      ],
    });
  });
});

describe('the panel of a palisade segment', () => {
  it('reads the site with its 2 logs, and the finished segment with its removal, which frees it and ends the selection', () => {
    const sim = createSim(mapFrom(Array.from({ length: 38 }, () => '.'.repeat(38)), SEED), { villagers: 0, monsters: 0 });
    expect(applyCommand(sim, { kind: 'palisade', x0: 24, y0: 12, x1: 24, y1: 12 })).toMatchObject({ ok: true, tiles: 1 });
    const anchor = at(sim.map, 24, 12);
    const slot = sim.orders.siteOf[anchor]!;
    const selection = { kind: 'building', slot, anchor } as const;
    expect(readPanel(selection, factsOf(sim))).toEqual({
      kind: 'palisadeSite',
      title: 'Palisade site',
      rows: [
        { label: 'Logs', value: '0/2' },
        { label: 'Work', value: 'Waiting for materials' },
        { label: 'Builders', value: '0' },
      ],
    });
    finishBuilding(sim, slot);
    const built = readPanel(selection, factsOf(sim));
    expect(built).toMatchObject({
      kind: 'palisade',
      title: 'Palisade',
      note: 'A segment of the palisade. Removed, its logs are lost.',
      rows: [
        { label: 'Segment', value: 'Built', buttons: [{ text: 'Remove', name: 'Remove the segment', disabled: false }] },
        { label: 'Gate', value: 'No', buttons: [{ text: 'Make', name: 'Make a gate', disabled: false }] },
        { label: 'Health', value: '40 of 40' },
      ],
    });
    const command = built.rows[0]!.buttons![0]!.press();
    expect(command).toEqual({ kind: 'removeSegment', slot });
    applyCommand(sim, command);
    expect(keepSelection(selection, sim.orders)).toBeNull();
  });

  /**
   * A finished segment on (24, 12), whose switches and tile kind each step sets as the simulation would: the Gate
   * switch makes it a gate, its tile is `TileKind.Gate` while settlers may pass, and the Closed switch closes it.
   */
  function gateAt() {
    const sim = createSim(mapFrom(Array.from({ length: 38 }, () => '.'.repeat(38)), SEED), { villagers: 0, monsters: 0 });
    expect(applyCommand(sim, { kind: 'palisade', x0: 24, y0: 12, x1: 24, y1: 12 })).toMatchObject({ ok: true, tiles: 1 });
    const anchor = at(sim.map, 24, 12);
    const slot = sim.orders.siteOf[anchor]!;
    finishBuilding(sim, slot);
    const selection = { kind: 'building', slot, anchor } as const;
    const set = (gate: boolean, closed: boolean, passable: boolean) => {
      setSiteSwitch(sim.orders, slot, SiteSwitch.Gate, gate);
      setSiteSwitch(sim.orders, slot, SiteSwitch.Closed, closed);
      sim.map.kinds[anchor] = passable ? TileKind.Gate : TileKind.Built;
      return readPanel(selection, factsOf(sim));
    };
    const rows = (panel: ReturnType<typeof readPanel>) =>
      panel.rows.filter(({ label }) => label === 'Gate' || label === 'Doors').map(({ label, value, buttons }) => ({ label, value, buttons: buttons!.map(({ text, name }) => `${text}: ${name}`) }));
    return { slot, set, rows };
  }

  it("reads a gate open, closing while its tile still lets settlers through, and closed, each with the switch that turns it back", () => {
    const { slot, set, rows } = gateAt();
    const open = set(true, false, true);
    expect(open.title).toBe('Palisade');
    expect(open.rows.map(({ label }) => label)).toEqual(['Segment', 'Gate', 'Doors', 'Health']);
    expect(rows(open)).toEqual([
      { label: 'Gate', value: 'Yes', buttons: ['Wall up: Wall up the gate'] },
      { label: 'Doors', value: 'Open', buttons: ['Close: Close the gate'] },
    ]);
    expect(open.rows[2]!.buttons![0]!.press()).toEqual({ kind: 'setSwitch', slot, switch: SiteSwitch.Closed, on: true });
    expect(open.rows[1]!.buttons![0]!.press()).toEqual({ kind: 'setSwitch', slot, switch: SiteSwitch.Gate, on: false });

    const closing = set(true, true, true);
    expect(rows(closing)).toEqual([
      { label: 'Gate', value: 'Yes', buttons: ['Wall up: Wall up the gate'] },
      { label: 'Doors', value: 'Closing', buttons: ['Open: Open the gate'] },
    ]);
    expect(closing.rows[2]!.buttons![0]!.press()).toEqual({ kind: 'setSwitch', slot, switch: SiteSwitch.Closed, on: false });

    const closed = set(true, true, false);
    expect(rows(closed)).toEqual([
      { label: 'Gate', value: 'Yes', buttons: ['Wall up: Wall up the gate'] },
      { label: 'Doors', value: 'Closed', buttons: ['Open: Open the gate'] },
    ]);
  });

  it('reads a gate the player wants open as open before its tile opens, and a segment whose Gate switch went off as closing until its tile closes', () => {
    const { slot, set, rows } = gateAt();
    expect(rows(set(true, false, false))).toEqual([
      { label: 'Gate', value: 'Yes', buttons: ['Wall up: Wall up the gate'] },
      { label: 'Doors', value: 'Open', buttons: ['Close: Close the gate'] },
    ]);
    const walling = set(false, false, true);
    expect(rows(walling)).toEqual([{ label: 'Gate', value: 'No, closing', buttons: ['Make: Make a gate'] }]);
    expect(walling.rows[1]!.buttons![0]!.press()).toEqual({ kind: 'setSwitch', slot, switch: SiteSwitch.Gate, on: true });
    expect(rows(set(false, true, false))).toEqual([{ label: 'Gate', value: 'No', buttons: ['Make: Make a gate'] }]);
  });
});

describe('the panels of a shambler breaking a palisade segment', () => {
  /**
   * Rock, 40 tiles a side, with a corridor down column 19 from the north edge
   * to a room round the camp at (19, 19), a finished segment across it on
   * (19, 10), and a way round the segment 24 tiles longer than the way across,
   * with a stray on (19, 2) at dusk.
   */
  function strayAtTheWall() {
    const rows = Array.from({ length: 40 }, (_, y) =>
      Array.from({ length: 40 }, (_, x) => {
        const corridor = x === 19 && y >= 1 && y <= 17;
        const room = y >= 18 && y <= 22 && x >= 15 && x <= 25;
        const way = ((y === 9 || y === 11) && x >= 19 && x <= 31) || (y === 10 && x === 31);
        return corridor || room || way ? '.' : '#';
      }).join(''),
    );
    const sim = createSim(mapFrom(rows, SEED), { villagers: 0, monsters: 0, animals: false, strayNight: NO_STRAYS });
    expect(applyCommand(sim, { kind: 'palisade', x0: 19, y0: 10, x1: 19, y1: 10 })).toMatchObject({ ok: true, tiles: 1 });
    const anchor = at(sim.map, 19, 10);
    const slot = sim.orders.siteOf[anchor]!;
    finishBuilding(sim, slot);
    const start = firstTickOf(6);
    sim.tick = start + TICKS_PER_DAY - dawnTick(seasonAt(start));
    const { monsters } = sim;
    const tile = at(sim.map, 19, 2);
    monsters.state[0] = MonsterState.Walking;
    monsters.x[0] = 19.5;
    monsters.y[0] = 2.5;
    monsters.health[0] = SHAMBLER_HEALTH;
    monsters.home[0] = tile;
    monsters.target[0] = -1;
    monsters.trail[0] = tile;
    monsters.trailLength[0] = 1;
    monsters.used = 1;
    return { sim, segment: { kind: 'building', slot, anchor } as const satisfies Selection };
  }
  const value = (sim: Sim, selection: Selection, label: string) => readPanel(selection, factsOf(sim)).rows.find((row) => row.label === label)!.value;

  it("reads the shambler breaking the palisade and the segment's health falling with each blow", () => {
    const { sim, segment } = strayAtTheWall();
    const shambler: Selection = { kind: 'shambler', row: 0 };
    expect([value(sim, shambler, 'Doing'), value(sim, segment, 'Health')]).toEqual(['Walking to the settlement', '40 of 40']);
    for (let tick = 0; tick < 1000 && sim.monsters.state[0] !== MonsterState.Breaking; tick++) step(sim);
    expect(value(sim, shambler, 'Doing')).toBe('Breaking the palisade');
    for (let tick = 0; tick < 1000 && sim.orders.sites.health[segment.slot] === 40; tick++) step(sim);
    expect(value(sim, segment, 'Health')).toBe('38 of 40');
    for (let tick = 0; tick < 1000 && sim.orders.sites.health[segment.slot]! > 2; tick++) step(sim);
    expect([value(sim, shambler, 'Doing'), value(sim, segment, 'Health')]).toEqual(['Breaking the palisade', '2 of 40']);
    for (let tick = 0; tick < 1000 && sim.monsters.state[0] === MonsterState.Breaking; tick++) step(sim);
    expect(keepSelection(segment, sim.orders)).toBe(segment);
    expect(readPanel(segment, factsOf(sim)).kind).toBe('palisadeSite');
    expect(frameOf(sim).frame.segmentsFallen).toBe(1);
    expect(value(sim, shambler, 'Doing')).toBe('Walking to the settlement');
  });
});

/**
 * A tailor and a settler without a job at the camp of an open map of 38 by 38
 * tiles, with a tailor's hut at (24, 12) whose one place takes the settler
 * nearest it, and a stockpile of `hides` hides at (28, 14).
 */
/** A tailor's hut with its tailor and `hides` hides on a stockpile. Both settlers already wear clothing, so the pieces stay in the hut. */
function tailorSettlement(hides: number): { sim: Sim; slot: number; tailor: number; hut: Selection } {
  const sim = createSim(mapFrom(Array.from({ length: 38 }, () => '.'.repeat(38)), SEED), { villagers: 2, monsters: 0 });
  sim.villagers.worn.fill(Good.Clothing);
  applyCommand(sim, { kind: 'markArea', order: 'stockpile', area: { x0: 28, y0: 14, x1: 28, y1: 14 } });
  sim.map.stackGood[at(sim.map, 28, 14)] = Good.Hide;
  sim.map.stackSize[at(sim.map, 28, 14)] = hides;
  refreshStack(sim, at(sim.map, 28, 14));
  expect(applyCommand(sim, { kind: 'place', building: Building.Tailor, x: 24, y: 12 })).toMatchObject({ ok: true });
  const slot = sim.orders.siteOf[at(sim.map, 24, 12)]!;
  finishBuilding(sim, slot);
  return { sim, slot, tailor: workersOf(sim, slot)[0]!, hut: { kind: 'building', slot, anchor: at(sim.map, 24, 12) } };
}

const NO_HIDE = "Idle, no hide in a stockpile within 30 tiles of the tailor's hut";

describe("a tailor's hut's panel and a tailor's panel", () => {
  it('says what the hut does, names its tailor, its clothing, and why the tailor stopped', () => {
    const { sim, tailor, hut } = tailorSettlement(0);
    for (let tick = 0; tick < 10; tick++) step(sim);
    expect(readPanel(hut, factsOf(sim))).toMatchObject({
      kind: 'tailor',
      title: "Tailor's hut",
      note: 'Its tailor carries hides from the stockpiles within 30 tiles and makes 1 piece of clothing from each 2.',
      rows: [
        { label: 'Tailor', value: nameOfId(sim, tailor) },
        { label: 'Places', value: '1 of 1' }, { label: 'Levy', value: 'Called by the bell' },
        { label: 'Clothing', value: '0 of 8' },
        { label: 'Doing', value: NO_HIDE },
      ],
    });
    expect(readPanel({ kind: 'villager', id: tailor }, factsOf(sim)).rows.find(({ label }) => label === 'Job')!.value).toBe('Tailor');
    expect(settler(factsOf(sim), tailor)).toBe(NO_HIDE);
  });

  it('says, on the hut and on its tailor, that no hide has been carried to a stockpile yet while hides lie off every stockpile', () => {
    const { sim, tailor, hut } = tailorSettlement(0);
    expect(putDown(sim, at(sim.map, 4, 30), Good.Hide, 3)).toBe(true);
    for (let tick = 0; tick < 10; tick++) step(sim);
    expect(readPanel(hut, factsOf(sim)).rows.find(({ label }) => label === 'Doing')!.value).toBe('Idle, no hide carried to a stockpile yet');
    expect(settler(factsOf(sim), tailor)).toBe('Idle, no hide carried to a stockpile yet');
  });

  it('reads what a tailor does through a piece: to the stockpile for a hide, carrying it to the hut, twice, making clothing, then idle with 1 piece in the hut', () => {
    const { sim, slot, tailor, hut } = tailorSettlement(2);
    const seen = new Set<string>();
    const doing = new Set<string>();
    const carries = new Set<string>();
    while (sim.workshops.stopped[slot] !== Stop.NoInput || sim.tally.made === 0) {
      step(sim);
      seen.add(settler(factsOf(sim), tailor));
      doing.add(readPanel(hut, factsOf(sim)).rows.find(({ label }) => label === 'Doing')!.value);
      carries.add(readPanel({ kind: 'villager', id: tailor }, factsOf(sim)).rows.find(({ label }) => label === 'Carries')!.value);
    }
    expect(seen).toEqual(new Set(['Looking for a hide', 'Walking to a stockpile for a hide', "Carrying a hide to the tailor's hut", 'Making clothing', NO_HIDE]));
    expect(doing).toEqual(seen);
    expect(carries).toEqual(new Set(['Nothing', '1 hide']));
    expect(readPanel(hut, factsOf(sim)).rows.find(({ label }) => label === 'Clothing')!.value).toBe('1 of 8');
  });

  it("reads a settler's walk to the tailor's hut, then the clothing it wears beside its cold nights, while the hut's panel counts down", () => {
    const sim = createSim(mapFrom(Array.from({ length: 38 }, () => '.'.repeat(38)), SEED), { villagers: 1, monsters: 0 });
    expect(applyCommand(sim, { kind: 'place', building: Building.Tailor, x: 30, y: 12 })).toMatchObject({ ok: true });
    const slot = sim.orders.siteOf[at(sim.map, 30, 12)]!;
    finishBuilding(sim, slot);
    applyCommand(sim, { kind: 'setPlaces', slot, places: 0 });
    sim.stores.held[Good.Clothing - 1]![slot] = 2;
    const hut: Selection = { kind: 'building', slot, anchor: at(sim.map, 30, 12) };
    const row = (selection: Selection, label: string) => readPanel(selection, factsOf(sim)).rows.find((r) => r.label === label)!.value;
    const villager: Selection = { kind: 'villager', id: 0 };
    expect([row(villager, 'Cold nights'), row(hut, 'Clothing')]).toEqual(['None', '2 of 8']);
    const seen = new Set<string>();
    while (sim.villagers.worn[0] === Good.None) {
      step(sim);
      seen.add(`${row(villager, 'Doing')} | ${row(villager, 'Carries')} | ${row(villager, 'Cold nights')} | ${row(hut, 'Clothing')}`);
    }
    expect(seen).toContain("Walking to the tailor's hut for clothing | Nothing | None | 2 of 8");
    expect([...seen].at(-1)).toBe('Idle | Nothing | None, clothed | 1 of 8');
    sim.villagers.coldNights[0] = 2;
    expect(row(villager, 'Cold nights')).toBe('2, cold, clothed');
  });

  it("says the tailor's hut is full", () => {
    const full = tailorSettlement(4);
    full.sim.stores.held[Good.Clothing - 1]![full.slot] = 8;
    for (let tick = 0; tick < 10; tick++) step(full.sim);
    expect(settler(factsOf(full.sim), full.tailor)).toBe("Idle, the tailor's hut is full");
    expect(readPanel(full.hut, factsOf(full.sim)).rows.find(({ label }) => label === 'Doing')!.value).toBe("Idle, the tailor's hut is full");
  });

  it("is the panel of a tailor's hut site, with its 8 logs and no stone, until the hut is finished", () => {
    const sim = createSim(mapFrom(Array.from({ length: 38 }, () => '.'.repeat(38)), SEED), { villagers: 0, monsters: 0 });
    expect(applyCommand(sim, { kind: 'place', building: Building.Tailor, x: 24, y: 12 })).toMatchObject({ ok: true });
    const slot = sim.orders.siteOf[at(sim.map, 24, 12)]!;
    expect(readPanel({ kind: 'building', slot, anchor: at(sim.map, 24, 12) }, factsOf(sim))).toEqual({
      kind: 'tailorSite',
      title: "Tailor's hut site",
      rows: [
        { label: 'Logs', value: '0/8' },
        { label: 'Work', value: 'Waiting for materials' },
        { label: 'Builders', value: '0' },
      ],
    });
  });
});

describe('a building panel', () => {
  it('shows what has arrived at a site, its work, and its builders', () => {
    const { map, camp, orders, slot, building, frame } = siteFacts();
    const anchor = at(map, 4, 4);
    const elsewhere = at(map, 9, 9);
    const facts: Facts = {
      map,
      fields: createFieldTiles(map.size * map.size, frostTick(map.seed, 0)),
      orders,
      camp,
      frame: frame([3.5, 3.5, 5.5, 5.5, 1.5, 1.5, 4.5, 2.5], [task(BUILDING), task(BUILDING), task(SUPPLYING), task(BUILDING)], [anchor, anchor, anchor, elsewhere]),
    };
    expect(readPanel(building, facts)).toEqual({
      kind: 'houseSite',
      title: 'House site',
      rows: [
        { label: 'Logs', value: '0/12' },
        { label: 'Stone', value: '0/6' },
        { label: 'Work', value: 'Waiting for materials' },
        { label: 'Builders', value: '2' },
      ],
    });

    map.stackGood[at(map, 3, 3)] = Good.Log;
    map.stackSize[at(map, 3, 3)] = 8;
    map.stackGood[at(map, 4, 3)] = Good.Log;
    map.stackSize[at(map, 4, 3)] = 4;
    map.stackGood[at(map, 5, 5)] = Good.Stone;
    map.stackSize[at(map, 5, 5)] = 6;
    orders.sites.work[slot] = BUILDINGS[Building.House].workTicks / 2;
    expect(readPanel(building, facts).rows.slice(0, 3)).toEqual([
      { label: 'Logs', value: '12/12' },
      { label: 'Stone', value: '6/6' },
      { label: 'Work', value: '50%' },
    ]);

    orders.sites.state[slot] = SiteState.Built;
    facts.frame.storeFood[slot] = 7;
    expect(readPanel(building, facts)).toEqual({
      kind: 'house',
      title: 'House',
      note: 'A finished house.',
      rows: [
        { label: 'Household', value: 'Nobody' },
        { label: 'Food', value: '7 of 16' },
        { label: 'Firewood', value: '0 of 6' },
      ],
    });
  });

  it("says in winter whether a house's fire burned last night, and nothing of it outside winter", () => {
    const { map, camp, orders, slot, building, frame } = siteFacts();
    orders.sites.state[slot] = SiteState.Built;
    const facts: Facts = { map, orders, fields: createFieldTiles(map.size * map.size, frostTick(map.seed, 0)), camp, frame: frame([3.5, 3.5], [0], [-1]) };
    const at = (day: number, minute: number) => {
      let tick = 0;
      while (dateAt(tick).day < day || (dateAt(tick).day === day && dateAt(tick).minuteOfDay < minute)) tick += 1;
      return tick;
    };
    const fire = (day: number, minute: number, burned: number) => {
      (facts.frame as { tick: number }).tick = at(day, minute);
      facts.frame.firesLastNight[slot] = burned;
      return readPanel(building, facts).rows.find(({ label }) => label === 'Fire last night')?.value ?? null;
    };
    expect(fire(9, 12 * 60, 1)).toBeNull();
    expect(fire(10, 0, 0)).toBe('No winter night yet');
    expect(fire(10, 12 * 60, 0)).toBe('No winter night yet');
    expect(fire(11, 2 * 60, 0)).toBe('No winter night yet');
    expect(fire(11, 8 * 60, 1)).toBe('Burned');
    let dawn = at(11, 0);
    while (!isDawn(dawn)) dawn += 1;
    (facts.frame as { tick: number }).tick = dawn;
    facts.frame.firesLastNight[slot] = 0;
    expect(readPanel(building, facts).rows.at(-1), 'a frame at the dawn tick, before the copy of the fires').toEqual({ label: 'Fire last night', value: 'No winter night yet' });
    (facts.frame as { tick: number }).tick = dawn + 1;
    facts.frame.firesLastNight[slot] = 1;
    expect(readPanel(building, facts).rows.at(-1)).toEqual({ label: 'Fire last night', value: 'Burned' });
    expect(fire(12, 8 * 60, 0)).toBe('Did not burn');
    expect(fire(12, 23 * 60, 1)).toBe('Burned');
    expect(fire(13, 8 * 60, 1)).toBeNull();
    expect(readPanel(building, facts).rows.map(({ label }) => label)).toEqual(['Household', 'Food', 'Firewood']);
  });

  it("names the household that lives in a house, and nobody in a house past the last household's, by internals for the houses", () => {
    const sim = settlement(SEED, 2);
    expect(applyCommand(sim, { kind: 'place', building: Building.House, x: 6, y: 10 })).toMatchObject({ ok: true });
    const household = (slot: number) => readPanel({ kind: 'building', slot, anchor: 0 }, factsOf(sim)).rows;
    finishBuilding(sim, 0);
    finishBuilding(sim, 1);
    expect(household(0)[0]).toEqual({ label: 'Household', value: 'Merek and Elsi' });
    expect(household(1)[0]).toEqual({ label: 'Household', value: 'Nobody' });
  });

  it('says how much food a house and the camp hold, as the household stocks its home', () => {
    const sim = settlement(SEED, 2);
    finishBuilding(sim, 0);
    const food = (selection: Selection) => readPanel(selection, factsOf(sim)).rows.find((entry) => entry.label === 'Food')!.value;
    const house: Selection = { kind: 'building', slot: 0, anchor: 0 };
    expect([food(house), food({ kind: 'camp' })]).toEqual(['0 of 16', '24 of 40']);
    while (sim.stores.held[Good.Food - 1]![0]! < 6) step(sim);
    expect([food(house), food({ kind: 'camp' })]).toEqual(['6 of 16', '18 of 40']);
    die(sim, 0, Cause.Hunger);
    die(sim, 1, Cause.Hunger);
    expect(food(house)).toBe('6 of 16');
  });

  it('counts the settlers under the camp', () => {
    const { map, camp, orders, frame } = siteFacts();
    const facts: Facts = { map, orders, fields: createFieldTiles(map.size * map.size, frostTick(map.seed, 0)), camp, frame: frame([12.5, 12.5, 14.4, 12.5, 10.2, 11.1, 15.5, 12.5, 3.5, 3.5], [0, 0, 0, 0, 0], [-1, -1, -1, -1, -1]) };
    facts.frame.storeFood[CAMP_STORE] = 24;
    expect(readPanel({ kind: 'camp' }, facts)).toEqual({
      kind: 'camp',
      title: 'Camp',
      rows: [
        { label: 'Settlers here', value: '3' },
        { label: 'Food', value: '24 of 40' },
        { label: 'Firewood', value: '0 of 12' },
        { label: 'Children', value: '0' },
        { label: 'Workers', value: '5' },
        { label: '50 or older', value: '0' },
        { label: 'This year', value: '0 born, 0 died' },
      ],
    });
  });

  it('does not count a settler inside its house, or a dead one, as here, even on a camp tile', () => {
    const { map, camp, orders, frame } = siteFacts();
    const { Settling, Inside, Dead } = VillagerState;
    const facts: Facts = { map, orders, fields: createFieldTiles(map.size * map.size, frostTick(map.seed, 0)), camp, frame: frame([12.5, 12.5, 14.4, 12.5, 10.2, 11.1], [0, 0, 0], [-1, -1, -1], [Settling, Inside, Dead]) };
    expect(readPanel({ kind: 'camp' }, facts).rows[0]).toEqual({ label: 'Settlers here', value: '1' });
  });
});

describe('the mark of a building', () => {
  it("rings a house and a forager's hut over the middle of their own tiles, just clear of their corners", () => {
    const { map, camp, orders, frame, building: house } = siteFacts();
    expect(applyOrder(map, orders, { kind: 'place', building: Building.Hut, x: 9, y: 4 })).toMatchObject({ ok: true });
    const hut: Selection = { kind: 'building', slot: orders.siteOf[at(map, 9, 4)]!, anchor: at(map, 9, 4) };
    const facts: Facts = { map, orders, fields: createFieldTiles(map.size * map.size, frostTick(map.seed, 0)), camp, frame: frame([12.5, 12.5], [0], [-1]) };

    const houseRing = markPlace(house, facts)!;
    const hutRing = markPlace(hut, facts)!;
    expect([houseRing.x, houseRing.y]).toEqual([4.5, 4.5]);
    expect([hutRing.x, hutRing.y]).toEqual([10, 5]);
    const corner = (side: number) => (side / 2) * Math.SQRT2;
    expect(houseRing.radius).toBeGreaterThan(corner(3));
    expect(houseRing.radius).toBeLessThan(corner(3) + 0.25);
    expect(hutRing.radius).toBeGreaterThan(corner(2));
    expect(hutRing.radius).toBeLessThan(corner(2) + 0.25);
  });
});

describe("a shambler's panel", () => {
  it('reads its health and whether it walks to the settlement or turns back, and rings it where it stands', () => {
    const sim = createSim(mapFrom(Array.from({ length: 128 }, () => '.'.repeat(128))), { villagers: 0, monsters: 0, animals: false });
    const start = firstTickOf(6);
    sim.tick = start + TICKS_PER_DAY - dawnTick(seasonAt(start)) - 1;
    step(sim);
    step(sim);
    const shambler: Selection = { kind: 'shambler', row: 0 };
    expect(readPanel(shambler, factsOf(sim))).toEqual({
      kind: 'shambler',
      title: 'Shambler',
      note: 'A monster out of the wild. Daylight weakens it.',
      rows: [
        { label: 'Doing', value: 'Walking to the settlement' },
        { label: 'Health', value: `${SHAMBLER_HEALTH} of ${SHAMBLER_HEALTH}` },
      ],
    });
    expect(markPlace(shambler, factsOf(sim))).toMatchObject({ x: sim.monsters.x[0], y: sim.monsters.y[0] });
    while (!isDawn(sim.tick)) step(sim);
    for (let tick = 0; tick <= 3 * DAYLIGHT_TICKS; tick++) step(sim);
    expect(readPanel(shambler, factsOf(sim)).rows.map(({ value }) => value)).toEqual(['Turning back', `${SHAMBLER_HEALTH - 3} of ${SHAMBLER_HEALTH}`]);
    while (sim.monsters.state[0] !== MonsterState.Gone) step(sim);
    expect(markPlace(shambler, factsOf(sim))).toBeNull();
  });
});

describe('the panels of a fight at the camp', () => {
  /** Settlers resting at the camp on open grass on the night of day index 4, and a shambler walking in from 7 tiles east of the camp. */
  function campAtNight(members: readonly StartingSettler[]): Sim {
    const sim = createSim(mapFrom(Array.from({ length: 40 }, () => '.'.repeat(40))), {
      villagers: members.length,
      monsters: 0,
      animals: false,
      campFood: 1000,
      settlers: [{ members }],
      strayNight: NO_STRAYS,
    });
    const start = firstTickOf(4);
    sim.tick = start + TICKS_PER_DAY - dawnTick(seasonAt(start)) - 1;
    for (let tick = 0; tick < 100; tick++) step(sim);
    const { monsters } = sim;
    const x = (sim.flow.goal % sim.map.size) + 7.5;
    const y = Math.floor(sim.flow.goal / sim.map.size) + 0.5;
    const tile = Math.floor(y) * sim.map.size + Math.floor(x);
    monsters.state[0] = MonsterState.Walking;
    monsters.x[0] = x;
    monsters.y[0] = y;
    monsters.health[0] = SHAMBLER_HEALTH;
    monsters.home[0] = tile;
    monsters.trail[0] = tile;
    monsters.trailLength[0] = 1;
    monsters.used = 1;
    return sim;
  }
  const rows = (sim: Sim, selection: Selection) => Object.fromEntries(readPanel(selection, factsOf(sim)).rows.map(({ label, value }) => [label, value]));

  it('reads the adults fighting the shambler, the young keeping away, and the shambler attacking', () => {
    const sim = campAtNight([{ sex: Sex.Man, age: 30 }, { sex: Sex.Woman, age: 28 }, { sex: Sex.Man, age: 10 }]);
    expect([settler(factsOf(sim), 0), settler(factsOf(sim), 2)]).toEqual(['Resting at the camp', 'Resting at the camp']);
    while (!sim.monsters.campAwake) step(sim);
    step(sim);
    const facts = factsOf(sim);
    expect([0, 1, 2].map((id) => settler(facts, id))).toEqual(['Fighting a shambler', 'Fighting a shambler', 'Keeping away from a shambler']);
    expect(rows(sim, { kind: 'shambler', row: 0 }).Doing).toBe('Attacking a settler');
  });

  it("shows a settler's health only while it is wounded, and once it is dead says a shambler killed it", () => {
    const sim = campAtNight([{ sex: Sex.Man, age: 30 }]);
    const merek: Selection = { kind: 'villager', id: 0 };
    expect(rows(sim, merek)).not.toHaveProperty('Health');
    const seen: string[] = [];
    while (sim.villagers.state[0] !== VillagerState.Dead) {
      step(sim);
      const health = rows(sim, merek).Health;
      if (health !== undefined && seen.at(-1) !== health) seen.push(health);
    }
    expect(seen).toEqual(['8 of 10, wounded', '6 of 10, wounded', '4 of 10, wounded', '2 of 10, wounded']);
    expect(rows(sim, merek)).not.toHaveProperty('Health');
    expect(rows(sim, merek)).toMatchObject({ Doing: 'Killed by a shambler at 31', 'Sex and age': 'Man, 31' });
  });

  it('reads the health a wounded settler heals to at dawn', () => {
    const sim = campAtNight([{ sex: Sex.Man, age: 30 }]);
    sim.monsters.state[0] = MonsterState.Gone;
    sim.villagers.health[0] = 4;
    const merek: Selection = { kind: 'villager', id: 0 };
    expect(rows(sim, merek).Health).toBe('4 of 10, wounded');
    while (!isDawn(sim.tick)) step(sim);
    step(sim);
    expect(rows(sim, merek).Health).toBe('6 of 10, wounded');
  });
});

describe('keepSelection', () => {
  it('keeps a site through its finish, and clears it when the site is cancelled or its slot holds a site elsewhere', () => {
    const { map, orders, slot, building } = siteFacts();
    expect(keepSelection(building, orders)).toBe(building);

    expect(applyOrder(map, orders, { kind: 'markArea', order: 'cancel', area: { x0: 4, y0: 4, x1: 4, y1: 4 } })).toMatchObject({ ok: true });
    expect(keepSelection(building, orders)).toBeNull();

    expect(applyOrder(map, orders, { kind: 'place', building: Building.House, x: 10, y: 4 })).toMatchObject({ ok: true });
    expect(orders.siteOf[at(map, 10, 4)]).toBe(slot);
    expect(keepSelection(building, orders)).toBeNull();

    const moved: Selection = { kind: 'building', slot, anchor: at(map, 10, 4) };
    expect(keepSelection(moved, orders)).toBe(moved);
    orders.sites.state[slot] = SiteState.Built;
    expect(keepSelection(moved, orders)).toBe(moved);
  });

  it('keeps a shambler while it lives, and clears it once it is gone', () => {
    const { orders } = siteFacts();
    const shambler: Selection = { kind: 'shambler', row: 1 };
    expect(keepSelection(shambler, orders, Uint8Array.of(MonsterState.Gone, MonsterState.TurningBack))).toBe(shambler);
    expect(keepSelection(shambler, orders, Uint8Array.of(MonsterState.Gone, MonsterState.Gone))).toBeNull();
    expect(keepSelection(shambler, orders)).toBeNull();
  });

  it('keeps a settler or the camp', () => {
    const { orders } = siteFacts();
    expect(keepSelection({ kind: 'villager', id: 3 }, orders)).toEqual({ kind: 'villager', id: 3 });
    expect(keepSelection({ kind: 'camp' }, orders)).toEqual({ kind: 'camp' });
  });
});

describe("a squad's selection and panel", () => {
  /** Sixteen settlers on an open map with the bell rung by day, so the levy forms its squads. */
  function levied(): Sim {
    const sim = createSim(generateOpen(), { villagers: 16, monsters: 0, animals: false, strayNight: NO_STRAYS });
    applyCommand(sim, { kind: 'ringBell' });
    return sim;
  }
  const firstMan = (sim: Sim) => sim.squads.men[0]!;
  const rows = (sim: Sim, selection: Selection) => Object.fromEntries(readPanel(selection, factsOf(sim)).rows.map(({ label, value }) => [label, value]));
  const menOf = (sim: Sim) => [...sim.squads.men.subarray(0, 6)].filter((id) => id >= 0);

  it("selects a levied man's squad with a click on him, the man with a second click, and the squad again with a third", () => {
    const sim = levied();
    const man = firstMan(sim);
    const { squads } = frameOf(sim).frame;
    const picked: Selection = { kind: 'villager', id: man };
    const squad = clickSelection(picked, null, squads);
    expect(squad).toEqual({ kind: 'squad', squad: 0, id: man });
    const himself = clickSelection(picked, squad, squads);
    expect(himself).toEqual(picked);
    expect(clickSelection(picked, himself, squads)).toEqual(squad);
    const other = sim.squads.men[1]!;
    expect(clickSelection({ kind: 'villager', id: other }, squad, squads), 'another man of the same squad picks the squad by him').toEqual({ kind: 'squad', squad: 0, id: other });
    const woman = [...sim.villagers.squad.subarray(0, sim.villagers.count)].indexOf(-1);
    expect(clickSelection({ kind: 'villager', id: woman }, squad, squads)).toEqual({ kind: 'villager', id: woman });
    expect(clickSelection({ kind: 'camp' }, squad, squads)).toEqual({ kind: 'camp' });
    expect(clickSelection(null, squad, squads)).toBeNull();
  });

  it('keeps a squad while the man it was picked by serves in it, and rings him', () => {
    const sim = levied();
    const man = firstMan(sim);
    const squad: Selection = { kind: 'squad', squad: 0, id: man };
    expect(keepSelection(squad, sim.orders, undefined, frameOf(sim).frame.squads)).toBe(squad);
    expect(markPlace(squad, factsOf(sim))).toEqual(markPlace({ kind: 'villager', id: man }, factsOf(sim)));
    die(sim, man, Cause.Shambler);
    expect(keepSelection(squad, sim.orders, undefined, frameOf(sim).frame.squads)).toBeNull();
    const other: Selection = { kind: 'squad', squad: 0, id: sim.squads.men[1]! };
    expect(keepSelection(other, sim.orders, undefined, frameOf(sim).frame.squads)).toBe(other);
    applyCommand(sim, { kind: 'ringBell' });
    expect(keepSelection(other, sim.orders, undefined, frameOf(sim).frame.squads), 'the dismissed levy has no squads').toBeNull();
  });

  it('names the squad, counts its men, spears and wounded, says it has no post, and what it does at the camp', () => {
    const sim = levied();
    const squad: Selection = { kind: 'squad', squad: 0, id: firstMan(sim) };
    const panel = readPanel(squad, factsOf(sim));
    expect(panel).toMatchObject({ kind: 'squad', title: 'Levy, first squad', note: 'Right-click a tile to post it.' });
    expect(panel.rows.find(({ label }) => label === 'Post')!.buttons).toEqual([]);
    expect(rows(sim, squad)).toEqual({ Men: '6', Spears: '0 of 6', Wounded: '0', Post: 'None, at the camp', Doing: 'Walking to the camp' });
    expect(readPanel({ kind: 'squad', squad: 1, id: sim.squads.men[6]! }, factsOf(sim)).title).toBe('Levy, second squad');
    while (rows(sim, squad).Doing === 'Walking to the camp') step(sim);
    expect(rows(sim, squad).Doing).toBe('Standing at the camp');
    const [first, second, third] = menOf(sim);
    sim.villagers.weapon[first!] = Good.Spear;
    sim.villagers.health[second!] = 4;
    die(sim, third!, Cause.Shambler);
    expect(rows(sim, squad)).toMatchObject({ Men: '5', Spears: '1 of 5', Wounded: '1' });
    sim.villagers.state[first!] = VillagerState.Fighting;
    expect(rows(sim, squad).Doing).toBe('Fighting');
  });

  it('says where a posted squad stands, what it does on its way and at its post, and takes it off with a button', () => {
    const sim = levied();
    const man = firstMan(sim);
    const squad: Selection = { kind: 'squad', squad: 0, id: man };
    const settlerDoing = () => settler(factsOf(sim), man);
    const x = sim.camp % sim.map.size;
    const y = Math.floor(sim.camp / sim.map.size) + 8;
    expect(lineOf(squad, factsOf(sim)), 'a squad with no post marks no line').toBeNull();
    expect(applyCommand(sim, { kind: 'postSquad', squad: 0, x, y })).toMatchObject({ ok: true, post: PostKind.Ground, tiles: 6 });
    expect(Array.from(lineOf(squad, factsOf(sim))!)).toEqual(Array.from(sim.squads.tiles.subarray(0, 6)));
    expect(lineOf(squad, factsOf(sim))).toContain(y * sim.map.size + x);
    expect(lineOf({ kind: 'villager', id: man }, factsOf(sim))).toBeNull();
    step(sim);
    expect(rows(sim, squad)).toMatchObject({ Post: 'Open ground', Doing: 'Walking to its post' });
    expect(settlerDoing()).toBe('Levied, walking to his post');
    const post = readPanel(squad, factsOf(sim)).rows.find(({ label }) => label === 'Post')!;
    expect(post.buttons).toMatchObject([{ text: 'Take off', name: 'Take the squad off its post', disabled: false }]);
    let ticks = 0;
    while (rows(sim, squad).Doing === 'Walking to its post' && ticks++ < 2000) step(sim);
    expect(rows(sim, squad).Doing).toBe('Holding its post');
    expect(menOf(sim).map((id) => settler(factsOf(sim), id))).toEqual(Array(6).fill('Levied, holding his post'));
    sim.villagers.state[menOf(sim)[3]!] = VillagerState.Fighting;
    expect(rows(sim, squad).Doing).toBe('Fighting');

    const press = post.buttons![0]!.press();
    expect(press).toEqual({ kind: 'unpostSquad', squad: 0 });
    expect(applyCommand(sim, press)).toMatchObject({ ok: true, post: PostKind.None });
    expect(rows(sim, squad)).toMatchObject({ Post: 'None, at the camp', Doing: 'Walking to the camp' });
    expect(settlerDoing()).toBe('Levied, walking to the camp');
  });

  it('posts the selected squad at the tile a right-click is on, and gives no order off the map or with no squad selected', () => {
    const squad: Selection = { kind: 'squad', squad: 3, id: 7 };
    expect(postCommand(squad, { x: 12, y: 30, onMap: true })).toEqual({ kind: 'postSquad', squad: 3, x: 12, y: 30 });
    expect(postCommand(squad, { x: 0, y: 30, onMap: false })).toBeNull();
    expect(postCommand({ kind: 'villager', id: 7 }, { x: 12, y: 30, onMap: true })).toBeNull();
    expect(postCommand(null, { x: 12, y: 30, onMap: true })).toBeNull();
  });

  it('names each post', () => {
    const sim = levied();
    const squad: Selection = { kind: 'squad', squad: 0, id: firstMan(sim) };
    const named = [PostKind.Gate, PostKind.Gap, PostKind.Section, PostKind.Ground].map((post) => {
      sim.squads.post[0] = post;
      return rows(sim, squad).Post;
    });
    expect(named).toEqual(['A gate', 'A gap', 'A section of the palisade', 'Open ground']);
  });

  it('numbers squads in words to the twelfth and in figures after', () => {
    expect([1, 2, 3, 11, 12, 13, 21, 22, 23, 24, 101, 111, 112, 113, 122].map(ordinal)).toEqual(
      ['first', 'second', 'third', 'eleventh', 'twelfth', '13th', '21st', '22nd', '23rd', '24th', '101st', '111th', '112th', '113th', '122nd'],
    );
  });
});

/** Runs to the first tick of the night that falls at the dusk of `day`. */
function toDusk(sim: Sim, day: number): void {
  while (!(dateAt(sim.tick).day === day && isNight(sim.tick) && tickOfDay(sim.tick) >= TICKS_PER_DAY / 2)) step(sim);
}

describe("an old settler's panel", () => {
  it('reads its sex and age, and once it died of old age the age it died at', () => {
    const map = mapFrom(Array.from({ length: 32 }, () => '.'.repeat(32)), SEED);
    const sim = createSim(map, { villagers: 2, monsters: 0, campFood: 200, animals: false, settlers: [{ members: [{ sex: Sex.Man, age: 69, span: 70 }, { sex: Sex.Woman, age: 66 }] }] });
    const row = (id: number, label: string) => readPanel({ kind: 'villager', id }, factsOf(sim)).rows.find((entry) => entry.label === label)!.value;
    expect([row(0, 'Sex and age'), row(1, 'Sex and age')]).toEqual(['Man, 69', 'Woman, 66']);
    while (sim.villagers.state[0] !== VillagerState.Dead) step(sim);
    expect([row(0, 'Doing'), row(0, 'Sex and age'), row(1, 'Sex and age')]).toEqual(['Died of old age at 70', 'Man, 70', 'Woman, 67']);
    expect(row(1, 'Household')).toBe('Elsi, 1 died');
  });
});

describe("a settler's panel in winter", () => {
  it('counts the cold nights a settler had in a row, says it is cold, and says it died of cold', () => {
    const sim = createSim(mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24)), SEED), { villagers: 2, monsters: 0, campFood: 100, animals: false });
    const merek: Selection = { kind: 'villager', id: 0 };
    const row = (label: string) => readPanel(merek, factsOf(sim)).rows.find((entry) => entry.label === label)!.value;
    const seen = [row('Cold nights')];
    while (!sim.over) {
      step(sim);
      if (seen.at(-1) !== row('Cold nights')) seen.push(row('Cold nights'));
    }
    expect(seen).toEqual(['None', '1, cold', '2, cold', '3']);
    expect(row('Doing')).toBe('Died of cold at 30');
    expect(row('Missed meals')).toBe('None');
  });

  it('says a settler with two cold nights that starves on a winter night died of hunger, and one that freezes there died of cold', () => {
    const sim = createSim(mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24)), SEED), { villagers: 2, monsters: 0, campFood: 100, animals: false });
    toDusk(sim, 12);
    sim.villagers.missedMeals[0] = 2;
    sim.stores.held[Good.Food - 1]![CAMP_STORE] = 0;
    while (!sim.over) step(sim);
    const rows = (id: number) => Object.fromEntries(readPanel({ kind: 'villager', id }, factsOf(sim)).rows.map(({ label, value }) => [label, value]));
    expect(rows(0)).toMatchObject({ Doing: 'Died of hunger at 30', 'Missed meals': '3', 'Cold nights': '2' });
    expect(rows(1)).toMatchObject({ Doing: 'Died of cold at 33', 'Missed meals': '1', 'Cold nights': '3' });
  });

  it('says a settler walks to a woodshed for firewood, carries it home, and one without a job carries it to the camp', () => {
    const sim = createSim(mapFrom(Array.from({ length: 40 }, () => '.'.repeat(40)), SEED), { villagers: 4, monsters: 0, campFood: 100, animals: false });
    for (const [kind, x, y] of [[Building.House, 16, 14], [Building.Woodshed, 23, 14]] as const) {
      expect(applyCommand(sim, { kind: 'place', building: kind, x, y })).toMatchObject({ ok: true });
      finishBuilding(sim, sim.orders.siteOf[at(sim.map, x, y)]!);
    }
    const shed = sim.orders.siteOf[at(sim.map, 23, 14)]!;
    sim.stores.held[Good.Firewood - 1]![shed] = 30;
    const seen = new Map<string, string>();
    while (!isNight(sim.tick)) {
      step(sim);
      const facts = factsOf(sim);
      for (let id = 0; id < 4; id++) {
        if (sim.villagers.task[id] !== task(STOCKING)) continue;
        const panel = Object.fromEntries(readPanel({ kind: 'villager', id }, facts).rows.map(({ label, value }) => [label, value]));
        seen.set(panel.Doing!, panel.Carries!);
      }
    }
    expect(Object.fromEntries(seen)).toEqual({
      'Walking to the camp for food': 'Nothing',
      'Carrying food home': '1 food',
      'Walking to a woodshed for firewood': 'Nothing',
      'Carrying firewood home': '1 firewood',
      'Carrying firewood to the camp': '1 firewood',
    });
  });
});

describe("a child's panel and the household line", () => {
  /** On seed 7, Merek and Elsi with their children of 6 and 4 in a house, and Ulvar and Ysa at the camp. */
  function family(): { sim: Sim; house: number } {
    const map = mapFrom(Array.from({ length: 32 }, () => '.'.repeat(32)), SEED);
    const settlers = [
      { members: [{ sex: Sex.Man, age: 30 }, { sex: Sex.Woman, age: 28 }, { sex: Sex.Woman, age: 6 }, { sex: Sex.Man, age: 4 }] },
      { members: [{ sex: Sex.Man, age: 25 }, { sex: Sex.Woman, age: 24 }] },
    ];
    const sim = createSim(map, { villagers: 6, monsters: 0, campFood: 100, animals: false, settlers });
    expect(applyCommand(sim, { kind: 'place', building: Building.House, x: 6, y: 6 })).toMatchObject({ ok: true });
    const house = sim.orders.siteOf[at(sim.map, 6, 6)]!;
    finishBuilding(sim, house);
    return { sim, house };
  }
  const row = (sim: Sim, id: number, label: string) => readPanel({ kind: 'villager', id }, factsOf(sim)).rows.find((entry) => entry.label === label)!.value;
  const name = (sim: Sim, id: number) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!);
  const counts = (sim: Sim) => {
    const { frame } = frameOf(sim);
    return jobCounts(sim.orders, frame.states, frame.workplaces, frame.children);
  };

  it('titles a child with its parents, says it is a child who works at 10, and reads a girl or a boy', () => {
    const { sim } = family();
    const girl = readPanel({ kind: 'villager', id: 2 }, factsOf(sim));
    expect(girl.title).toBe(`${name(sim, 2)}, daughter of Merek and Elsi`);
    expect(readPanel({ kind: 'villager', id: 3 }, factsOf(sim)).title).toBe(`${name(sim, 3)}, son of Merek and Elsi`);
    expect([row(sim, 2, 'Job'), row(sim, 2, 'Sex and age'), row(sim, 3, 'Sex and age'), row(sim, 2, 'Doing')]).toEqual(['Child, works at 10', 'Girl, 6', 'Boy, 4', 'Playing by the house']);
    expect([readPanel({ kind: 'villager', id: 0 }, factsOf(sim)).title, row(sim, 0, 'Job'), row(sim, 0, 'Sex and age')]).toEqual(['Merek', 'None', 'Man, 30']);
    expect(row(sim, 4, 'Household')).toBe('Ulvar and Ysa');
  });

  it('reads a settler who started to work by its job and what it does, a girl or a boy until 16 and a woman or a man from then, and keeps its parents in its title', () => {
    const { sim } = family();
    const ten = 10 * TICKS_PER_YEAR_OF_AGE;
    sim.villagers.born[2] = sim.tick - ten;
    while (!isDawn(sim.tick)) step(sim);
    const before = { Job: row(sim, 2, 'Job'), 'Sex and age': row(sim, 2, 'Sex and age'), counts: counts(sim) };
    step(sim);
    expect(before).toEqual({ Job: 'Child, works at 10', 'Sex and age': 'Girl, 10', counts: { withJob: 0, withoutJob: 4, children: 2 } });
    expect([readPanel({ kind: 'villager', id: 2 }, factsOf(sim)).title, row(sim, 2, 'Job'), row(sim, 2, 'Sex and age'), row(sim, 2, 'Doing')]).toEqual([
      `${name(sim, 2)}, daughter of Merek and Elsi`,
      'None',
      'Girl, 10',
      row(sim, 4, 'Doing'),
    ]);
    expect(counts(sim), 'one child fewer and one settler more').toEqual({ withJob: 0, withoutJob: 5, children: 1 });
    sim.villagers.born[2] = sim.tick - (GROWN_AGE * TICKS_PER_YEAR_OF_AGE - 1);
    expect(row(sim, 2, 'Sex and age')).toBe('Girl, 15');
    sim.villagers.born[2] = sim.tick - GROWN_AGE * TICKS_PER_YEAR_OF_AGE;
    expect(row(sim, 2, 'Sex and age')).toBe('Woman, 16');
  });

  it('reads a household as its living couple by name and its other members and its dead by count, alike on the settler and on its house', () => {
    const { sim, house } = family();
    const housePanel = () => readPanel({ kind: 'building', slot: house, anchor: 0 }, factsOf(sim)).rows.find((entry) => entry.label === 'Household')!.value;
    expect([row(sim, 0, 'Household'), row(sim, 2, 'Household'), housePanel()]).toEqual(Array(3).fill('Merek and Elsi, 2 children'));
    die(sim, 3, Cause.Hunger);
    expect([row(sim, 1, 'Household'), housePanel()]).toEqual(Array(2).fill('Merek and Elsi, 1 child, 1 died'));
    die(sim, 0, Cause.Cold);
    expect([row(sim, 1, 'Household'), housePanel()]).toEqual(Array(2).fill('Elsi, 1 child, 2 died'));
    die(sim, 1, Cause.Cold);
    expect([row(sim, 2, 'Household'), housePanel()], 'the dead are counted and not named').toEqual(Array(2).fill('1 child, 3 died'));
  });
});

describe('the panels of a new household while no house stands empty', () => {
  it("read each of its two as living in its parents' house, counted among that house's children, or at the camp, until it moves into its own", () => {
    const map = mapFrom(Array.from({ length: 32 }, () => '.'.repeat(32)), SEED);
    const parents = (child: StartingSettler) => ({ members: [{ sex: Sex.Man, age: 50 }, { sex: Sex.Woman, age: 48 }, child] });
    const settlers = [parents({ sex: Sex.Man, age: 20 }), parents({ sex: Sex.Woman, age: 21 }), parents({ sex: Sex.Woman, age: 22 })];
    const sim = createSim(map, { villagers: 9, monsters: 0, campFood: 100, animals: false, settlers });
    const build = (x: number) => {
      expect(applyCommand(sim, { kind: 'place', building: Building.House, x, y: 6 })).toMatchObject({ ok: true });
      const slot = sim.orders.siteOf[at(sim.map, x, 6)]!;
      finishBuilding(sim, slot);
      return slot;
    };
    const [first, second] = [build(4), build(12)];
    const row = (id: number, label: string) => readPanel({ kind: 'villager', id }, factsOf(sim)).rows.find((entry) => entry.label === label)!.value;
    const house = (slot: number) => readPanel({ kind: 'building', slot, anchor: 0 }, factsOf(sim)).rows.find((entry) => entry.label === 'Household')!.value;
    const name = (id: number) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!);
    const [son, daughter] = [2, 8];
    expect([row(son, 'Home'), house(first)]).toEqual(['A house', `${name(0)} and ${name(1)}, 1 child`]);
    while (sim.tally.paired === 0) step(sim);
    expect(sim.households.man[3]).toBe(son);
    expect(sim.households.woman[3]).toBe(daughter);
    const couple = `${name(son)} and ${name(daughter)}`;
    expect([row(son, 'Household'), row(son, 'Home'), row(daughter, 'Household'), row(daughter, 'Home')]).toEqual([couple, "Parents' house", couple, 'None, sleeps at the camp']);
    expect([row(0, 'Household'), house(first), house(second)]).toEqual([`${name(0)} and ${name(1)}`, `${name(0)} and ${name(1)}, 1 child`, `${name(3)} and ${name(4)}, 1 child`]);
    const forTheCamp = build(20);
    const forThePair = build(28);
    expect([house(forTheCamp), house(forThePair), row(son, 'Home'), row(daughter, 'Home'), house(first)]).toEqual([`${name(6)} and ${name(7)}`, couple, 'A house', 'A house', `${name(0)} and ${name(1)}`]);
  });
});

describe("the panel of a house that a lodging household inherited", () => {
  it('reads a sibling still lodging there as kin of the new couple, not as their child', () => {
    const map = mapFrom(Array.from({ length: 32 }, () => '.'.repeat(32)), SEED);
    const settlers = [
      { members: [{ sex: Sex.Man, age: 50 }, { sex: Sex.Woman, age: 48 }, { sex: Sex.Man, age: 20 }, { sex: Sex.Woman, age: 19 }] },
      { members: [{ sex: Sex.Man, age: 51 }, { sex: Sex.Woman, age: 49 }, { sex: Sex.Woman, age: 20 }] },
      { members: [{ sex: Sex.Man, age: 52 }, { sex: Sex.Woman, age: 50 }, { sex: Sex.Man, age: 19 }] },
    ];
    const sim = createSim(map, { villagers: 10, monsters: 0, campFood: 100, animals: false, settlers });
    expect(applyCommand(sim, { kind: 'place', building: Building.House, x: 6, y: 6 })).toMatchObject({ ok: true });
    const house = sim.orders.siteOf[at(sim.map, 6, 6)]!;
    finishBuilding(sim, house);
    const [son, daughter, wife, husband] = [2, 3, 6, 9];
    const panel = () => readPanel({ kind: 'building', slot: house, anchor: 0 }, factsOf(sim)).rows.find((entry) => entry.label === 'Household')!.value;
    const name = (id: number) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!);
    while (sim.tally.paired < 2) step(sim);
    expect([sim.households.man[3], sim.households.woman[3], sim.households.man[4], sim.households.woman[4]]).toEqual([son, wife, husband, daughter]);
    expect(panel()).toBe(`${name(0)} and ${name(1)}, 2 children`);
    die(sim, 0, Cause.OldAge);
    die(sim, 1, Cause.OldAge);
    expect([sim.households.home[3], sim.villagers.lodging[daughter]]).toEqual([house, house]);
    expect(panel()).toBe(`${name(son)} and ${name(wife)}, 1 kin`);
  });
});

describe('the panels of a household whose couple is whole again', () => {
  it("read the widow and the man who joined her as its couple, her children as its children, and her dead husband as 1 died, and children of neither of a later couple as kin", () => {
    const map = mapFrom(Array.from({ length: 32 }, () => '.'.repeat(32)), SEED);
    const settlers = [
      { members: [{ sex: Sex.Man, age: 40 }, { sex: Sex.Woman, age: 38 }, { sex: Sex.Woman, age: 8 }, { sex: Sex.Man, age: 6 }] },
      { members: [{ sex: Sex.Man, age: 50 }, { sex: Sex.Woman, age: 48 }, { sex: Sex.Man, age: 30 }] },
      { members: [{ sex: Sex.Man, age: 51 }, { sex: Sex.Woman, age: 49 }, { sex: Sex.Woman, age: 29 }] },
    ];
    const sim = createSim(map, { villagers: 10, monsters: 0, campFood: 100, animals: false, settlers });
    expect(applyCommand(sim, { kind: 'place', building: Building.House, x: 6, y: 6 })).toMatchObject({ ok: true });
    const house = sim.orders.siteOf[at(sim.map, 6, 6)]!;
    finishBuilding(sim, house);
    const [husband, widow, joined, third] = [0, 1, 6, 9];
    const row = (id: number, label: string) => readPanel({ kind: 'villager', id }, factsOf(sim)).rows.find((entry) => entry.label === label)!.value;
    const panel = () => readPanel({ kind: 'building', slot: house, anchor: 0 }, factsOf(sim)).rows.find((entry) => entry.label === 'Household')!.value;
    const name = (id: number) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!);
    die(sim, husband, Cause.Hunger);
    expect([panel(), row(widow, 'Household')]).toEqual([`${name(widow)}, 2 children, 1 died`, `${name(widow)}, 2 children, 1 died`]);
    while (sim.tally.widowedPaired === 0) step(sim);
    const couple = `${name(joined)} and ${name(widow)}`;
    expect([panel(), row(widow, 'Household'), row(joined, 'Household'), row(joined, 'Home')]).toEqual([`${couple}, 2 children, 1 died`, `${couple}, 2 children, 1 died`, `${couple}, 2 children, 1 died`, 'A house']);
    die(sim, widow, Cause.Hunger);
    expect(panel()).toBe(`${name(joined)}, 2 children, 2 died`);
    while (sim.tally.widowedPaired === 1) step(sim);
    expect([sim.households.man[0], sim.households.woman[0], panel()]).toEqual([joined, third, `${name(joined)} and ${name(third)}, 2 kin, 2 died`]);
  });
});

describe("the camp's panel of the settlement's people", () => {
  const open = (size: number) => Array.from({ length: size }, () => '.'.repeat(size));
  const man = (age: number, span?: number): StartingSettler => (span === undefined ? { sex: Sex.Man, age } : { sex: Sex.Man, age, span });
  const woman = (age: number): StartingSettler => ({ sex: Sex.Woman, age });
  const people = (sim: Sim) => Object.fromEntries(readPanel({ kind: 'camp' }, factsOf(sim)).rows.slice(3).map(({ label, value }) => [label, value]));
  const reading = (children: number, workers: number, older: number, year: string) => ({ Children: String(children), Workers: String(workers), '50 or older': String(older), 'This year': year });
  /** Households of stated members on an open map of `seed` with food at the camp and no animals, none of them in a house. */
  const settlers = (households: readonly (readonly StartingSettler[])[], seed = SEED) =>
    createSim(mapFrom(open(32), seed), { villagers: households.flat().length, monsters: 0, campFood: 200, animals: false, settlers: households.map((members) => ({ members, dawnsSeen: BIRTH_GAP })) });
  const toDawn = (sim: Sim, day: number) => {
    while (!(isDawn(sim.tick) && dateAt(sim.tick).day === day)) step(sim);
  };

  it(`reads the children, the workers, and the settlers of ${OLDER_AGE} or older of a page's settlers setting, after its stores, with no birth or death yet`, () => {
    const stated = parseSettlers('m60:60,w52;m30,w28,w5,m2,w9');
    const sim = createSim(mapFrom(open(32), SEED), populationFor(null, '200', null, stated));
    expect(readPanel({ kind: 'camp' }, factsOf(sim)).rows.map(({ label }) => label)).toEqual(['Settlers here', 'Food', 'Firewood', 'Children', 'Workers', '50 or older', 'This year']);
    expect(people(sim)).toEqual(reading(3, 4, 2, '0 born, 0 died'));
  });

  it('counts a birth and a death at the dawn they come, the newborn among the children and the dead in no count', () => {
    let seed = 1;
    while (birthDraw(seed, 0, 1) >= BIRTH_CHANCE) seed++;
    const sim = settlers([[man(30), woman(28)], [man(60, 60), woman(50)]], seed);
    expect(applyCommand(sim, { kind: 'place', building: Building.House, x: 6, y: 6 })).toMatchObject({ ok: true });
    const house = sim.orders.siteOf[at(sim.map, 6, 6)]!;
    finishBuilding(sim, house);
    sim.stores.held[Good.Food - 1]![house] = 16;
    toDawn(sim, 2);
    expect(people(sim)).toEqual(reading(0, 4, 2, '0 born, 0 died'));
    step(sim);
    expect([sim.villagers.cause[2], sim.villagers.child[4]]).toEqual([Cause.OldAge, 1]);
    expect(people(sim)).toEqual(reading(1, 3, 1, '1 born, 1 died'));
  });

  it('moves a child who starts to work from the children to the workers at its dawn', () => {
    const sim = settlers([[man(30), woman(28), man(9)]]);
    toDawn(sim, 4);
    expect([people(sim).Children, people(sim).Workers]).toEqual(['1', '2']);
    step(sim);
    expect([people(sim).Children, people(sim).Workers]).toEqual(['0', '3']);
  });

  it(`counts a settler among the ${OLDER_AGE} or older from the tick it turns ${OLDER_AGE}, the age its panel shows`, () => {
    const sim = settlers([[man(OLDER_AGE - 1), woman(30)]]);
    while (sim.tick < TICKS_PER_YEAR_OF_AGE - 1) step(sim);
    expect([people(sim)['50 or older'], readPanel({ kind: 'villager', id: 0 }, factsOf(sim)).rows.find(({ label }) => label === 'Sex and age')!.value]).toEqual(['0', 'Man, 49']);
    step(sim);
    expect([people(sim)['50 or older'], readPanel({ kind: 'villager', id: 0 }, factsOf(sim)).rows.find(({ label }) => label === 'Sex and age')!.value]).toEqual(['1', 'Man, 50']);
  });

  it('reads the dead in no count, and nobody once the settlement has died out', () => {
    const sim = settlers([[man(30), woman(52), man(5)]]);
    die(sim, 1, Cause.Hunger);
    expect(people(sim)).toEqual(reading(1, 1, 0, '0 born, 1 died'));
    die(sim, 0, Cause.Cold);
    die(sim, 2, Cause.Hunger);
    expect(sim.over).toBe(true);
    expect(people(sim)).toEqual(reading(0, 0, 0, '0 born, 3 died'));
  });
});

describe('the panel of a settler repairing the palisade', () => {
  it('reads the walk to the log, the walk with it to the segment, and the repair', () => {
    const sim = createSim(generateOpen(), { villagers: 1, monsters: 0, animals: false, strayNight: NO_STRAYS });
    applyCommand(sim, { kind: 'palisade', x0: 1, y0: 10, x1: 38, y1: 10 });
    for (let slot = 0; slot < sim.orders.sites.used; slot++) if (sim.orders.sites.state[slot] === SiteState.Site) finishBuilding(sim, slot);
    const pile = at(sim.map, 6, 30);
    sim.map.stackGood[pile] = Good.Log;
    sim.map.stackSize[pile] = 1;
    refreshStack(sim, pile);
    const slot = sim.orders.siteOf[at(sim.map, 20, 10)]!;
    setSiteHealth(sim.orders, slot, 20);
    refreshRepair(sim, slot);
    const doing = new Set<string>();
    for (let tick = 0; tick < 2000 && sim.orders.sites.health[slot] !== 40; tick++) {
      step(sim);
      doing.add(readPanel({ kind: 'villager', id: 0 }, factsOf(sim)).rows.find((row) => row.label === 'Doing')!.value);
    }
    expect(sim.orders.sites.health[slot]).toBe(40);
    expect([...doing].filter((words) => words.includes('repair') || words.includes('Repair'))).toEqual([
      'Walking to fetch a log to repair the palisade',
      'Carrying a log to repair the palisade',
      'Repairing the palisade',
    ]);
  });
});
