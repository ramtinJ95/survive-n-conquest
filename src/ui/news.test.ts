import { describe, expect, it } from 'vitest';
import { frameOf } from '../frame';
import { finishBuilding } from '../sim/building';
import { Building } from '../sim/buildings';
import { TICKS_PER_DAY, dateAt, tickOfDay } from '../sim/calendar';
import { isNight } from '../sim/daylight';
import { Good, type Unit, putDown } from '../sim/goods';
import { generateMap } from '../sim/mapgen';
import { Sex, nameOf } from '../sim/names';
import { HUNGER } from '../sim/needs';
import { die } from '../sim/villagers';
import { createOrders } from '../sim/orders';
import { SETTLERS, type Sim, applyCommand, createSim, step } from '../sim/sim';
import { CAMP_STORE } from '../sim/stores';
import { at, mapFrom } from '../sim/testMaps';
import { Cause, VillagerState } from '../sim/villagerState';
import { ALARM, LINE_MS, SIDE_WORDS, createNews, lineWords, listNames } from './news';
import { MonsterState, Side } from '../sim/monsters';
import { firstTickOf, seasonAt } from '../sim/calendar';
import { dawnTick } from '../sim/daylight';

/** Runs a simulation, hearing a frame after every tick at 100 ms of wall time apiece, and keeps every line the news ever showed in its last words. */
function listen(sim: Sim, ticks: number, each: () => void = () => {}) {
  const news = createNews(sim.orders);
  const said = new Map<object, string>();
  news.hear(frameOf(sim).frame, 0);
  for (let tick = 0; tick < ticks && !sim.over; tick++) {
    step(sim);
    each();
    news.hear(frameOf(sim).frame, sim.tick * 100);
    for (const line of news.lines()) said.set(line, line.text);
  }
  return { news, said: [...said.values()] };
}

describe('the news of the harvest', () => {
  it('says at the dawn of day 6 that the first crop of the year is ripe, and says it once though more tiles ripen at the next dawn', () => {
    const sim = createSim(mapFrom(Array.from({ length: 30 }, () => '.'.repeat(30))), { villagers: 2, monsters: 0, campFood: 100, animals: false });
    expect(applyCommand(sim, { kind: 'place', building: Building.Farm, x: 20, y: 20 })).toMatchObject({ ok: true });
    finishBuilding(sim, sim.orders.siteOf[at(sim.map, 20, 20)]!);
    expect(applyCommand(sim, { kind: 'markArea', order: 'field', area: { x0: 10, y0: 10, x1: 19, y1: 19 } })).toMatchObject({ ok: true });
    const { said } = listen(sim, 6 * TICKS_PER_DAY);
    const ripe = said.filter((line) => line.endsWith('The first crop of the year is ripe.'));
    expect(sim.tally.ripened).toBeGreaterThan(ripe.length);
    expect(ripe).toEqual(['Day 6, 03:36. The first crop of the year is ripe.']);
    expect(lineWords('first ripe', 6 * TICKS_PER_DAY, ['Merek', 'Elsi'])).toBe('Day 7, 08:00. The first crop of the year is ripe.');
  });
});

describe('the news of a shambler', () => {
  it('says once a night that a shambler comes, and from which side', () => {
    const sim = createSim(mapFrom(Array.from({ length: 128 }, () => '.'.repeat(128))), { villagers: 1, monsters: 0, campFood: 100, animals: false });
    expect(applyCommand(sim, { kind: 'place', building: Building.House, x: 64, y: 56 })).toMatchObject({ ok: true });
    finishBuilding(sim, sim.orders.siteOf[at(sim.map, 64, 56)]!);
    const start = firstTickOf(6);
    sim.tick = start + TICKS_PER_DAY - dawnTick(seasonAt(start)) - 1;
    const { said } = listen(sim, 2 * TICKS_PER_DAY);
    const alarms = said.filter((line) => line.includes('shambler'));
    expect(alarms).toHaveLength(2);
    expect(alarms[0]).toMatch(/^Day 7, \d\d:\d\d\. A shambler comes from the (north|south|east|west|north east|north west|south east|south west)\.$/);
    expect(alarms[1]).toMatch(/^Day 8, /);
    expect(sim.monsters.state.subarray(0, sim.monsters.used)).not.toContain(MonsterState.Walking);
    expect(lineWords(ALARM, 0, [], [], Side.SouthWest)).toBe('Day 1, 08:00. A shambler comes from the south west.');
    expect(Object.values(SIDE_WORDS)).toHaveLength(8);
  });
});

describe('the news of the frost', () => {
  it('warns at the dawn of the day of the frost, and only then, and after it says how many tiles it killed', () => {
    const sim = createSim(mapFrom(Array.from({ length: 30 }, () => '.'.repeat(30))), { villagers: 1, monsters: 0, campFood: 10, animals: false });
    expect(applyCommand(sim, { kind: 'place', building: Building.Farm, x: 16, y: 16 })).toMatchObject({ ok: true });
    finishBuilding(sim, sim.orders.siteOf[at(sim.map, 16, 16)]!);
    expect(applyCommand(sim, { kind: 'markArea', order: 'field', area: { x0: 10, y0: 10, x1: 19, y1: 19 } })).toMatchObject({ ok: true });
    const { said } = listen(sim, 9 * TICKS_PER_DAY);
    expect(dateAt(sim.fields.frostAt)).toMatchObject({ day: 8, minuteOfDay: 19 * 60 + 12 });
    expect(sim.tally.lost).toBeGreaterThan(1);
    expect(said.filter((line) => line.includes('frost'))).toEqual([
      'Day 8, 04:48. A frost comes tonight.',
      `Day 8, 19:12. The frost killed the crop on ${sim.tally.lost} tiles.`,
    ]);
  });

  it('warns of the frost on a map with a field though no crop stands, and then says nothing of a loss', () => {
    const sim = createSim(mapFrom(Array.from({ length: 30 }, () => '.'.repeat(30))), { villagers: 2, monsters: 0, campFood: 40, animals: false });
    expect(applyCommand(sim, { kind: 'markArea', order: 'field', area: { x0: 10, y0: 10, x1: 13, y1: 13 } })).toMatchObject({ ok: true });
    const { said } = listen(sim, 9 * TICKS_PER_DAY);
    expect(sim.tick).toBeGreaterThan(sim.fields.frostAt);
    expect([sim.tally.sown, sim.tally.lost]).toEqual([0, 0]);
    expect(said.filter((line) => line.includes('frost'))).toEqual(['Day 8, 04:48. A frost comes tonight.']);
  });

  it('says nothing of a frost on a map with no field', () => {
    const sim = createSim(mapFrom(Array.from({ length: 30 }, () => '.'.repeat(30))), { villagers: 2, monsters: 0, campFood: 40, animals: false });
    const { said } = listen(sim, 9 * TICKS_PER_DAY);
    expect(sim.tick).toBeGreaterThan(sim.fields.frostAt);
    expect(said.filter((line) => line.includes('frost'))).toEqual([]);
    expect(sim.tally.lost).toBe(0);
  });

  it('counts the tiles the frost killed, one tile and many', () => {
    const dusk = 22_400;
    expect(lineWords('frost killed', dusk, [], [], 1)).toBe('Day 8, 19:12. The frost killed the crop on 1 tile.');
    expect(lineWords('frost killed', dusk, [], [], 14)).toBe('Day 8, 19:12. The frost killed the crop on 14 tiles.');
    expect(lineWords('frost killed', dusk, [], [], 1493)).toBe('Day 8, 19:12. The frost killed the crop on 1,493 tiles.');
    expect(lineWords('frost coming', 20_600, [])).toBe('Day 8, 04:48. A frost comes tonight.');
  });
});

describe('the news of the palisade', () => {
  /** A frame of a settlement with nobody in it, at `tick`, after `fallen` segments fell. */
  const frame = (tick: number, fallen: number) => ({
    ...frameOf(createSim(mapFrom(Array.from({ length: 8 }, () => '.'.repeat(8))), { villagers: 0, monsters: 0, animals: false })).frame,
    tick,
    segmentsFallen: fallen,
  });
  const segmentLines = (news: ReturnType<typeof createNews>) => news.lines().map(({ text }) => text);

  it('says a segment fell, once, and counts the segments that fell between two frames', () => {
    const news = createNews(createOrders(mapFrom(Array.from({ length: 8 }, () => '.'.repeat(8)))));
    news.hear(frame(1000, 0), 0);
    expect(news.hear(frame(1001, 1), 100)).toBe(true);
    expect(news.hear(frame(1002, 1), 200)).toBe(false);
    expect(segmentLines(news)).toEqual(['Day 1, 16:00. A palisade segment fell.']);

    const many = createNews(createOrders(mapFrom(Array.from({ length: 8 }, () => '.'.repeat(8)))));
    many.hear(frame(1000, 2), 0);
    many.hear(frame(1001, 5), 100);
    expect(segmentLines(many)).toEqual(['Day 1, 16:00. 3 palisade segments fell.']);
  });

  it('counts the segments that fall soon after in the line of the first, and a later fall in a line of its own', () => {
    const news = createNews(createOrders(mapFrom(Array.from({ length: 8 }, () => '.'.repeat(8)))));
    news.hear(frame(1000, 0), 0);
    news.hear(frame(1001, 1), 100);
    news.hear(frame(1050, 1), 200);
    news.hear(frame(1051, 3), 300);
    expect(segmentLines(news)).toEqual(['Day 1, 16:00. 3 palisade segments fell.']);
    news.hear(frame(1000 + TICKS_PER_DAY / 2, 3), 400);
    news.hear(frame(1001 + TICKS_PER_DAY / 2, 4), 500);
    expect(segmentLines(news)).toEqual(['Day 1, 16:00. 3 palisade segments fell.', 'Day 2, 04:00. A palisade segment fell.']);
    expect(lineWords('segment fell', 0, [], [], 1493)).toBe('Day 1, 08:00. 1,493 palisade segments fell.');
  });
});

describe('listNames', () => {
  it('names up to eight settlers, the whole of a new game, and counts the rest', () => {
    expect(listNames(['Merek'])).toBe('Merek');
    expect(listNames(['Merek', 'Elsi'])).toBe('Merek and Elsi');
    expect(listNames(['Merek', 'Elsi', 'Ulvar', 'Ysa'])).toBe('Merek, Elsi, Ulvar and Ysa');
    const eight = ['Merek', 'Elsi', 'Ulvar', 'Ysa', 'Jorrin', 'Fenna', 'Dorran', 'Nella'];
    expect(listNames(eight)).toBe('Merek, Elsi, Ulvar, Ysa, Jorrin, Fenna, Dorran and Nella');
    expect(listNames([...eight, ...Array(1492).fill('Ysa')])).toBe('Merek, Elsi, Ulvar, Ysa, Jorrin, Fenna, Dorran and 1,493 others');
  });
});

describe('the news of a birth', () => {
  it('names one child and its parents, two with theirs, and counts the rest, in no more rows than the longest line', () => {
    const tick = 2600;
    expect(lineWords('born', tick, ['Tova'], ['Ulvar and Ysa'])).toBe('Day 2, 04:48. Tova was born to Ulvar and Ysa.');
    expect(lineWords('born', tick, ['Tova', 'Bodo'], ['Ulvar and Ysa', 'Merek and Elsi'])).toBe('Day 2, 04:48. Tova was born to Ulvar and Ysa, and Bodo to Merek and Elsi.');
    expect(lineWords('born', tick, ['Tova', 'Bodo', 'Lova', 'Osk'], ['Ulvar and Ysa', 'Merek and Elsi', 'Jorrin and Fenna', 'Dorran and Nella'])).toBe(
      'Day 2, 04:48. Tova was born to Ulvar and Ysa, Bodo to Merek and Elsi, and 2 others.',
    );
  });

  it('says who was born and to whom at the dawn of the birth, by the frames', () => {
    const map = mapFrom(Array.from({ length: 32 }, () => '.'.repeat(32)), 7);
    const settlers = [{ members: [{ sex: Sex.Man, age: 30 }, { sex: Sex.Woman, age: 28 }], dawnsSeen: 400 }];
    const sim = createSim(map, { villagers: 2, monsters: 0, campFood: 200, animals: false, settlers, mostLiving: 3 });
    expect(applyCommand(sim, { kind: 'place', building: Building.House, x: 6, y: 6 })).toMatchObject({ ok: true });
    finishBuilding(sim, sim.orders.siteOf[6 * 32 + 6]!);
    const { said } = listen(sim, 3000 * 12);
    const born = said.filter((line) => line.includes('born'));
    expect(born).toHaveLength(1);
    const child = nameOf(sim.villagers.sex[2] as Sex, sim.villagers.name[2]!);
    expect(born[0]).toMatch(new RegExp(`^Day \\d+, \\d\\d:\\d\\d\\. ${child} was born to Merek and Elsi\\.$`));
  });
});

describe('the news of a new household', () => {
  it('names one couple, two, and counts the rest, the man of each first', () => {
    const tick = 2600;
    expect(lineWords('formed', tick, ['Merek and Elsi'])).toBe('Day 2, 04:48. Merek and Elsi formed a household.');
    expect(lineWords('formed', tick, ['Merek and Elsi', 'Ulvar and Ysa'])).toBe('Day 2, 04:48. Merek and Elsi formed a household, and so did Ulvar and Ysa.');
    expect(lineWords('formed', tick, ['Merek and Elsi', 'Ulvar and Ysa', 'Jorrin and Fenna'])).toBe('Day 2, 04:48. Merek and Elsi formed a household, and so did Ulvar and Ysa and 1 other couple.');
    expect(lineWords('formed', tick, ['Merek and Elsi', 'Ulvar and Ysa', 'Jorrin and Fenna', 'Dorran and Nella', 'Bodo and Tova'])).toBe(
      'Day 2, 04:48. Merek and Elsi formed a household, and so did Ulvar and Ysa and 3 other couples.',
    );
  });

  it('says who formed a household once, at the dawn of the pairing, by the frames', () => {
    const map = mapFrom(Array.from({ length: 32 }, () => '.'.repeat(32)), 7);
    const parents = [{ sex: Sex.Man, age: 50 }, { sex: Sex.Woman, age: 48 }];
    const settlers = [{ members: [...parents, { sex: Sex.Man, age: 20 }] }, { members: [...parents, { sex: Sex.Woman, age: 19 }] }];
    const sim = createSim(map, { villagers: 6, monsters: 0, campFood: 200, animals: false, settlers });
    const { said } = listen(sim, 3000 * 3);
    const formed = said.filter((line) => line.includes('household'));
    const name = (id: number) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!);
    expect([sim.households.man[2], sim.households.woman[2]]).toEqual([2, 5]);
    expect(formed).toHaveLength(1);
    expect(formed[0]).toMatch(new RegExp(`^Day 2, \\d\\d:\\d\\d\\. ${name(2)} and ${name(5)} formed a household\\.$`));
  });
});

describe('the news of a couple in a household that was there before', () => {
  it('names the couple in the form of a new household\'s line', () => {
    const tick = 2600;
    expect(lineWords('paired again', tick, ['Sten and Ysa'])).toBe('Day 2, 04:48. Sten and Ysa formed a couple.');
    expect(lineWords('paired again', tick, ['Sten and Ysa', 'Ulvar and Elsi', 'Jorrin and Fenna'])).toBe('Day 2, 04:48. Sten and Ysa formed a couple, and so did Ulvar and Elsi and 1 other couple.');
  });

  it('says once that a widow formed a couple with a single man, at the dawn they pair, and nothing of a new household', () => {
    const map = mapFrom(Array.from({ length: 32 }, () => '.'.repeat(32)), 7);
    const settlers = [{ members: [{ sex: Sex.Man, age: 40 }, { sex: Sex.Woman, age: 38 }] }, { members: [{ sex: Sex.Man, age: 50 }, { sex: Sex.Woman, age: 48 }, { sex: Sex.Man, age: 30 }] }];
    const sim = createSim(map, { villagers: 5, monsters: 0, campFood: 200, animals: false, settlers });
    die(sim, 0, Cause.Hunger);
    const { said } = listen(sim, 3000 * 3);
    const name = (id: number) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!);
    expect([sim.households.count, sim.households.man[0], sim.households.woman[0]]).toEqual([2, 4, 1]);
    expect(said.filter((line) => line.includes('couple') || line.includes('household'))).toEqual([expect.stringMatching(new RegExp(`^Day 2, \\d\\d:\\d\\d\\. ${name(4)} and ${name(1)} formed a couple\\.$`))]);
  });

  it('says that two widowed settlers formed a couple when she joins his household of the lower number', () => {
    const map = mapFrom(Array.from({ length: 32 }, () => '.'.repeat(32)), 7);
    const settlers = [{ members: [{ sex: Sex.Man, age: 40 }, { sex: Sex.Woman, age: 38 }] }, { members: [{ sex: Sex.Man, age: 42 }, { sex: Sex.Woman, age: 40 }] }];
    const sim = createSim(map, { villagers: 4, monsters: 0, campFood: 200, animals: false, settlers });
    die(sim, 1, Cause.Hunger);
    die(sim, 2, Cause.Hunger);
    const { said } = listen(sim, 3000 * 3);
    const name = (id: number) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!);
    expect([sim.villagers.household[3], sim.households.man[0], sim.households.woman[0]]).toEqual([0, 0, 3]);
    expect(said.filter((line) => line.includes('couple') || line.includes('household'))).toEqual([expect.stringMatching(new RegExp(`^Day 2, \\d\\d:\\d\\d\\. ${name(0)} and ${name(3)} formed a couple\\.$`))]);
  });
});

describe('the settlement news', () => {
  it('names a settler that died of old age at the dawn it died', () => {
    const map = mapFrom(Array.from({ length: 32 }, () => '.'.repeat(32)), 7);
    const settlers = [{ members: [{ sex: Sex.Man, age: 24 }, { sex: Sex.Woman, age: 22 }] }, { members: [{ sex: Sex.Man, age: 69, span: 70 }, { sex: Sex.Woman, age: 20 }] }];
    const sim = createSim(map, { villagers: 4, monsters: 0, campFood: 200, animals: false, settlers });
    const { said } = listen(sim, 3000 * 4);
    expect(said).toEqual(['Day 4, 03:36. Ulvar died of old age.']);
  });

  it('names the children who started to work at the dawn they started, in one line', () => {
    const map = mapFrom(Array.from({ length: 32 }, () => '.'.repeat(32)), 7);
    const settlers = [{ members: [{ sex: Sex.Man, age: 30 }, { sex: Sex.Woman, age: 28 }, { sex: Sex.Man, age: 9 }, { sex: Sex.Woman, age: 9 }, { sex: Sex.Man, age: 8 }] }];
    const sim = createSim(map, { villagers: 5, monsters: 0, campFood: 200, animals: false, settlers, mostLiving: 5 });
    const [boy, girl] = [2, 3].map((id) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!));
    const { said } = listen(sim, 3000 * 4);
    expect(said).toEqual([`Day 4, 03:36. ${boy} and ${girl} started to work.`]);
    expect(lineWords('started work', 0, ['Merek', 'Elsi', 'Ulvar', 'Ysa', 'Jorrin', 'Fenna', 'Dorran', ...Array(1493).fill('Nella')])).toBe(
      'Day 1, 08:00. Merek, Elsi, Ulvar, Ysa, Jorrin, Fenna, Dorran and 1,493 others started to work.',
    );
  });

  it('says on seed 7 with no orders who went hungry on day 4 and who starved on day 6, one line for each dusk', () => {
    const { said } = listen(createSim(generateMap(7), SETTLERS), 3000 * 7);
    expect(said).toEqual([
      'Day 4, 20:29. Merek, Elsi, Ulvar, Ysa, Jorrin, Fenna, Dorran and Nella went hungry.',
      'Day 6, 20:24. Merek, Elsi, Ulvar, Ysa, Jorrin, Fenna, Dorran and Nella starved.',
    ]);
  });

  it('says who ate again when food came in the night', () => {
    const sim = createSim(mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24))), { villagers: 2, monsters: 0, campFood: 0 });
    const { said } = listen(sim, 3000, () => {
      if (sim.tick === 2000) sim.stores.held[Good.Food - 1]![CAMP_STORE] = 1;
    });
    expect(said).toHaveLength(2);
    const [first, second] = [0, 1].map((id) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!));
    expect(said[0]).toMatch(new RegExp(`^Day 1, 19:\\d\\d\\. ${first} and ${second} went hungry\\.$`));
    expect(said[1]).toBe(`Day 2, 04:48. ${first} ate again.`);
  });

  it('shows at most four lines, keeps a fifth waiting until one has shown long enough, and then shows it for as long', () => {
    const news = createNews(createOrders(mapFrom(Array.from({ length: 8 }, () => '.'.repeat(8)))));
    const frame = (tick: number, missedMeals: number[], alarmAt = -1) => ({
      children: new Uint8Array(missedMeals.length),
      tick,
      states: new Uint8Array(missedMeals.length),
      causes: new Uint8Array(missedMeals.length),
      missedMeals: Uint8Array.from(missedMeals),
      coldNights: new Uint8Array(missedMeals.length),
      names: Uint16Array.from(missedMeals, (_, id) => id),
      sexes: new Uint8Array(missedMeals.length),
      mothers: new Int32Array(missedMeals.length).fill(-1),
      fathers: new Int32Array(missedMeals.length).fill(-1),
      households: new Int16Array(missedMeals.length),
      couples: new Int32Array(0),
      workplaces: new Int16Array(missedMeals.length).fill(-1),
      workshopStops: new Uint8Array(0),
      workshopWorked: new Uint8Array(0),
      leaves: new Uint8Array(missedMeals.length),
      levyStands: false,
      levyMen: 0,
      alarmAt,
      alarmSide: Side.East,
      ripeThisYear: 0,
      frostAt: 25_400,
      fieldTiles: 0,
      frostLostThisYear: 0,
      segmentsFallen: 0,
    });
    news.hear(frame(0, [0, 0, 0, 0, 0]), 0);
    for (let id = 0; id < 5; id++) news.hear(frame(1000 * (id + 1), [0, 1, 2, 3, 4].map((other) => (other <= id ? 1 : 0))), id * 1000);
    expect(news.lines().map(({ ids }) => ids)).toEqual([[0], [1], [2], [3]]);
    expect(news.prune(LINE_MS - 1)).toBe(false);
    expect(news.prune(LINE_MS + 500)).toBe(true);
    expect(news.lines().map(({ ids }) => ids)).toEqual([[1], [2], [3], [4]]);
    expect(news.prune(LINE_MS + 3500)).toBe(true);
    expect(news.lines().map(({ ids }) => ids)).toEqual([[4]]);
    expect(news.prune(2 * LINE_MS + 400)).toBe(false);
    expect(news.prune(2 * LINE_MS + 600)).toBe(true);
    expect(news.lines()).toHaveLength(0);
  });

  it('shows the alarm at once in place of the oldest line when four show, and keeps the waiting lines waiting', () => {
    const news = createNews(createOrders(mapFrom(Array.from({ length: 8 }, () => '.'.repeat(8)))));
    const frame = (tick: number, missedMeals: number[], alarmAt = -1) => ({
      children: new Uint8Array(missedMeals.length),
      tick,
      states: new Uint8Array(missedMeals.length),
      causes: new Uint8Array(missedMeals.length),
      missedMeals: Uint8Array.from(missedMeals),
      coldNights: new Uint8Array(missedMeals.length),
      names: Uint16Array.from(missedMeals, (_, id) => id),
      sexes: new Uint8Array(missedMeals.length),
      mothers: new Int32Array(missedMeals.length).fill(-1),
      fathers: new Int32Array(missedMeals.length).fill(-1),
      households: new Int16Array(missedMeals.length),
      couples: new Int32Array(0),
      workplaces: new Int16Array(missedMeals.length).fill(-1),
      workshopStops: new Uint8Array(0),
      workshopWorked: new Uint8Array(0),
      leaves: new Uint8Array(missedMeals.length),
      levyStands: false,
      levyMen: 0,
      alarmAt,
      alarmSide: Side.South,
      ripeThisYear: 0,
      frostAt: 25_400,
      fieldTiles: 0,
      frostLostThisYear: 0,
      segmentsFallen: 0,
    });
    news.hear(frame(0, [0, 0, 0, 0, 0]), 0);
    for (let id = 0; id < 5; id++) news.hear(frame(1000 * (id + 1), [0, 1, 2, 3, 4].map((other) => (other <= id ? 1 : 0))), id * 1000);
    expect(news.hear(frame(6000, [1, 1, 1, 1, 1], 5999), 5000)).toBe(true);
    expect(news.lines().map(({ kind, ids }) => (kind === ALARM ? 'alarm' : ids[0]))).toEqual([1, 2, 3, 'alarm']);
    expect(news.lines().at(-1)!.text).toBe('Day 3, 07:59. A shambler comes from the south.');
    news.prune(LINE_MS + 1500);
    expect(news.lines().map(({ kind, ids }) => (kind === ALARM ? 'alarm' : ids[0]))).toEqual([2, 3, 'alarm', 4]);
  });

  it('says at each dusk that the woodcutter split no firewood that day and why, once a day, and nothing on a day it split a log', () => {
    const idle = createSim(mapFrom(Array.from({ length: 48 }, () => '.'.repeat(48))), { villagers: 1, monsters: 0, campFood: 100, animals: false });
    expect(applyCommand(idle, { kind: 'place', building: Building.House, x: 10, y: 10 })).toMatchObject({ ok: true });
    expect(applyCommand(idle, { kind: 'place', building: Building.Woodshed, x: 30, y: 30 })).toMatchObject({ ok: true });
    finishBuilding(idle, idle.orders.siteOf[at(idle.map, 30, 30)]!);
    const name = nameOf(idle.villagers.sex[0] as Sex, idle.villagers.name[0]!);
    const idleDays = listen(idle, TICKS_PER_DAY * 2).said;
    expect(idleDays).toHaveLength(2);
    expect(idleDays[0]).toMatch(new RegExp(`^Day 1, 19:1\\d\\. ${name} split no firewood: sites need the logs\\.$`));
    expect(idleDays[1]).toMatch(new RegExp(`^Day 2, 19:1\\d\\. ${name} split no firewood: sites need the logs\\.$`));

    const alone = createSim(mapFrom(Array.from({ length: 48 }, () => '.'.repeat(48))), { villagers: 1, monsters: 0, campFood: 100, animals: false });
    expect(applyCommand(alone, { kind: 'place', building: Building.Woodshed, x: 30, y: 30 })).toMatchObject({ ok: true });
    finishBuilding(alone, alone.orders.siteOf[at(alone.map, 30, 30)]!);
    expect(listen(alone, TICKS_PER_DAY).said).toEqual([expect.stringMatching(/split no firewood: no log in reach\.$/)]);

    const working = createSim(mapFrom(Array.from({ length: 48 }, () => '.'.repeat(48))), { villagers: 1, monsters: 0, campFood: 100, animals: false });
    expect(applyCommand(working, { kind: 'markArea', order: 'stockpile', area: { x0: 26, y0: 30, x1: 26, y1: 30 } })).toMatchObject({ ok: true });
    expect(putDown(working, at(working.map, 26, 30), Good.Log, 1)).toBe(true);
    expect(applyCommand(working, { kind: 'place', building: Building.Woodshed, x: 30, y: 30 })).toMatchObject({ ok: true });
    finishBuilding(working, working.orders.siteOf[at(working.map, 30, 30)]!);
    const workedDays = listen(working, TICKS_PER_DAY * 2).said;
    expect(workedDays).toEqual([expect.stringMatching(/^Day 2, 19:1\d\. .+ split no firewood: no log in reach\.$/)]);
  });

  it("says at dusk that a workshop's worker made nothing because no unit of its input has been carried to a stockpile yet", () => {
    const loose = (building: Building, good: Unit) => {
      const sim = createSim(mapFrom(Array.from({ length: 48 }, () => '.'.repeat(48))), { villagers: 1, monsters: 0, campFood: 100, animals: false });
      expect(applyCommand(sim, { kind: 'markArea', order: 'stockpile', area: { x0: 26, y0: 30, x1: 26, y1: 30 } })).toMatchObject({ ok: true });
      expect(putDown(sim, at(sim.map, 10, 40), good, 2)).toBe(true);
      expect(applyCommand(sim, { kind: 'place', building, x: 30, y: 30 })).toMatchObject({ ok: true });
      finishBuilding(sim, sim.orders.siteOf[at(sim.map, 30, 30)]!);
      return { said: listen(sim, TICKS_PER_DAY).said, name: nameOf(sim.villagers.sex[0] as Sex, sim.villagers.name[0]!) };
    };
    const tailor = loose(Building.Tailor, Good.Hide);
    expect(tailor.said).toEqual([expect.stringMatching(new RegExp(`^Day 1, 19:1\\d\\. ${tailor.name} made no clothing: no hide carried yet\\.$`))]);
    const woodcutter = loose(Building.Woodshed, Good.Log);
    expect(woodcutter.said).toEqual([expect.stringMatching(new RegExp(`^Day 1, 19:1\\d\\. ${woodcutter.name} split no firewood: no log carried yet\\.$`))]);
  });

  it('reads the day of work from the frame that crosses dusk, so work taken in the ticks between two frames counts', () => {
    const sim = createSim(mapFrom(Array.from({ length: 48 }, () => '.'.repeat(48))), { villagers: 1, monsters: 0, campFood: 100, animals: false });
    expect(applyCommand(sim, { kind: 'markArea', order: 'stockpile', area: { x0: 26, y0: 30, x1: 26, y1: 30 } })).toMatchObject({ ok: true });
    expect(applyCommand(sim, { kind: 'place', building: Building.Woodshed, x: 30, y: 30 })).toMatchObject({ ok: true });
    const shed = sim.orders.siteOf[at(sim.map, 30, 30)]!;
    finishBuilding(sim, shed);
    const news = createNews(sim.orders);
    while (!isNight(sim.tick + 40)) step(sim);
    expect(sim.workshops.worked[shed]).toBe(0);
    news.hear(frameOf(sim).frame, 0);
    expect(putDown(sim, at(sim.map, 26, 30), Good.Log, 1)).toBe(true);
    while (!isNight(sim.tick)) step(sim);
    expect(sim.workshops.worked[shed]).toBe(1);
    news.hear(frameOf(sim).frame, 1000);
    expect(news.lines()).toEqual([]);
  });

  it("says who became foragers at a finished hut, who left it when its places were lowered, and who took a dead forager's place", () => {
    const sim = createSim(mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24))), { villagers: 4, monsters: 0 });
    const name = (id: number) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!);
    const workers = () => [0, 1, 2, 3].filter((id) => sim.villagers.workplace[id]! >= 0).sort((a, b) => sim.villagers.hired[a]! - sim.villagers.hired[b]!);
    let slot = -1;
    const events: number[][] = [];
    const { said } = listen(sim, 2400, () => {
      if (sim.tick === 100) {
        expect(applyCommand(sim, { kind: 'place', building: Building.Hut, x: 4, y: 4 })).toMatchObject({ ok: true });
        slot = sim.orders.siteOf[at(sim.map, 4, 4)]!;
        finishBuilding(sim, slot);
        events.push(workers());
      } else if (sim.tick === 1000) {
        applyCommand(sim, { kind: 'setPlaces', slot, places: 1 });
        events.push(workers());
      } else if (sim.tick === 2000) {
        const [dead] = workers();
        die(sim, dead!, Cause.Hunger);
        events.push([dead!, ...workers()]);
      }
    });
    const [hired, kept, [dead, heir]] = events as [number[], number[], number[]];
    const freed = hired.find((id) => !kept.includes(id))!;
    expect(said).toEqual([
      `Day 1, 08:47. ${name(hired[0]!)} and ${name(hired[1]!)} became foragers.`,
      `Day 1, 15:59. ${name(freed)} left the forager's hut.`,
      `Day 1, 23:59. ${name(dead!)} starved.`,
      `Day 1, 23:59. ${name(heir!)} became a forager.`,
    ]);
  });

  it('says who left one hut and took a place at another when lowering the places moves a forager there', () => {
    const sim = createSim(mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24))), { villagers: 2, monsters: 0 });
    const name = (id: number) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!);
    const slots: number[] = [];
    let moved = -1;
    const { said } = listen(sim, 1200, () => {
      if (sim.tick === 100) {
        for (const [x, y] of [[4, 4], [18, 18]] as const) {
          expect(applyCommand(sim, { kind: 'place', building: Building.Hut, x, y })).toMatchObject({ ok: true });
          slots.push(sim.orders.siteOf[at(sim.map, x, y)]!);
          finishBuilding(sim, slots.at(-1)!);
        }
      } else if (sim.tick === 1000) {
        applyCommand(sim, { kind: 'setPlaces', slot: slots[0]!, places: 1 });
        moved = [0, 1].find((id) => sim.villagers.workplace[id] === slots[1])!;
      }
    });
    expect(moved).toBeGreaterThanOrEqual(0);
    expect(said).toEqual([
      `Day 1, 08:47. ${name(0)} and ${name(1)} became foragers.`,
      `Day 1, 15:59. ${name(moved)} left the forager's hut.`,
      `Day 1, 15:59. ${name(moved)} became a forager.`,
    ]);
  });

  it('says who became the woodcutter at a finished woodshed', () => {
    const sim = createSim(mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24))), { villagers: 3, monsters: 0 });
    const name = (id: number) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!);
    let woodcutter = -1;
    const { said } = listen(sim, 200, () => {
      if (sim.tick !== 100) return;
      expect(applyCommand(sim, { kind: 'place', building: Building.Woodshed, x: 4, y: 4 })).toMatchObject({ ok: true });
      const slot = sim.orders.siteOf[at(sim.map, 4, 4)]!;
      finishBuilding(sim, slot);
      woodcutter = sim.villagers.workplace.indexOf(slot);
    });
    expect(said).toEqual([`Day 1, 08:47. ${name(woodcutter)} became a woodcutter.`]);
  });

  it("says who became the tailor at a finished tailor's hut", () => {
    const sim = createSim(mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24))), { villagers: 3, monsters: 0 });
    const name = (id: number) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!);
    let tailor = -1;
    const { said } = listen(sim, 200, () => {
      if (sim.tick !== 100) return;
      expect(applyCommand(sim, { kind: 'place', building: Building.Tailor, x: 4, y: 4 })).toMatchObject({ ok: true });
      const slot = sim.orders.siteOf[at(sim.map, 4, 4)]!;
      finishBuilding(sim, slot);
      tailor = sim.villagers.workplace.indexOf(slot);
    });
    expect(said).toEqual([`Day 1, 08:47. ${name(tailor)} became a tailor.`]);
  });

  it('says who had a cold night at each winter dusk and who froze at the last, by name', () => {
    const sim = createSim(mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24))), { villagers: 2, monsters: 0, campFood: 100, animals: false });
    while (dateAt(sim.tick).day < 10) step(sim);
    const [first, second] = [0, 1].map((id) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!));
    const { said } = listen(sim, TICKS_PER_DAY * 4);
    expect(sim.tally).toMatchObject({ froze: 2, starved: 0 });
    expect(said).toHaveLength(3);
    expect(said[0]).toMatch(new RegExp(`^Day 10, \\d\\d:\\d\\d\\. ${first} and ${second} had a cold night\\.$`));
    expect(said[1]).toMatch(new RegExp(`^Day 11, \\d\\d:\\d\\d\\. ${first} and ${second} had a cold night\\.$`));
    expect(said[2]).toMatch(new RegExp(`^Day 12, \\d\\d:\\d\\d\\. ${first} and ${second} froze\\.$`));
  });

  it('says a settler with two cold nights who starves on a winter night starved, and one who freezes there froze', () => {
    const sim = createSim(mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24))), { villagers: 2, monsters: 0, campFood: 100, animals: false });
    while (!(dateAt(sim.tick).day === 12 && isNight(sim.tick) && tickOfDay(sim.tick) >= TICKS_PER_DAY / 2)) step(sim);
    expect(Array.from(sim.villagers.coldNights.subarray(0, sim.villagers.count))).toEqual([2, 2]);
    sim.villagers.missedMeals[0] = HUNGER.diesAt - 1;
    sim.stores.held[Good.Food - 1]![CAMP_STORE] = 0;
    const [first, second] = [0, 1].map((id) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!));
    const { said } = listen(sim, TICKS_PER_DAY);
    expect(Array.from(sim.villagers.state.subarray(0, sim.villagers.count))).toEqual([VillagerState.Dead, VillagerState.Dead]);
    expect(sim.tally).toMatchObject({ starved: 1, froze: 1 });
    expect(said).toHaveLength(2);
    expect(said).toEqual(
      expect.arrayContaining([
        expect.stringMatching(new RegExp(`^Day 12, \\d\\d:\\d\\d\\. ${first} starved\\.$`)),
        expect.stringMatching(new RegExp(`^Day 12, \\d\\d:\\d\\d\\. ${second} froze\\.$`)),
      ]),
    );
  });

  it('names the settlers a shambler killed, one or more, as it names the starved and the frozen', () => {
    const sim = createSim(mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24))), { villagers: 4, monsters: 0, campFood: 100, animals: false });
    const name = (id: number) => nameOf(sim.villagers.sex[id] as Sex, sim.villagers.name[id]!);
    const { said } = listen(sim, 1200, () => {
      if (sim.tick === 100) die(sim, 0, Cause.Shambler);
      if (sim.tick === 1000) {
        die(sim, 1, Cause.Shambler);
        die(sim, 2, Cause.Shambler);
      }
    });
    expect(said).toEqual([`Day 1, 08:47. ${name(0)} was killed by a shambler.`, `Day 1, 15:59. ${name(1)} and ${name(2)} were killed by a shambler.`]);
  });
});

describe('the news of the levy', () => {
  it('says when the bell rings and how many men it called, and when the levy is dismissed, at the minute the clock shows when the player rang', () => {
    const sim = createSim(mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24))), { villagers: 4, monsters: 0, campFood: 100, animals: false });
    const { said } = listen(sim, 300, () => {
      if (sim.tick === 100 || sim.tick === 200) applyCommand(sim, { kind: 'ringBell' });
    });
    expect(said).toEqual(['Day 1, 08:48. The bell rang, 2 men called to the camp.', 'Day 1, 09:36. The levy is dismissed.']);
  });

  it('counts one man in the singular', () => {
    const sim = createSim(mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24))), { villagers: 1, monsters: 0, campFood: 100, animals: false });
    const { said } = listen(sim, 20, () => {
      if (sim.tick === 10) applyCommand(sim, { kind: 'ringBell' });
    });
    expect(said).toEqual(['Day 1, 08:04. The bell rang, 1 man called to the camp.']);
  });

  it('makes a line of each bell, rung again soon after, so the latest line says what stands', () => {
    const sim = createSim(mapFrom(Array.from({ length: 24 }, () => '.'.repeat(24))), { villagers: 2, monsters: 0, campFood: 100, animals: false });
    const { said } = listen(sim, 40, () => {
      if (sim.tick === 10 || sim.tick === 20 || sim.tick === 30) applyCommand(sim, { kind: 'ringBell' });
    });
    expect(said.map((line) => line.slice(14))).toEqual(['The bell rang, 1 man called to the camp.', 'The levy is dismissed.', 'The bell rang, 1 man called to the camp.']);
  });
});
