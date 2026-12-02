// The measured pair of walls of stage 8's brief, played in `src/sim` on seed 7's 256 map: `bun scripts/palisade-pair.ts`.
// One stray comes out at the dusk of day 7, as `strayNight` sets it, with no settler on the map, south of the camp. At
// once a palisade stands across its way, its tiles cleared of trees and finished as the bench's warm-up finishes its
// ring: a row of segments on `WALL_ROW`, centered on the tile where the stray's way crosses that row, with open ground
// past both ends. Of the walls of every half-length from 1 to `LONGEST_HALF` tiles, it plays alone the one whose way
// round is nearest 10 tiles longer than the way through, and the one nearest 30. For each it prints a markdown table
// row: the way through, the walk to the camp from the stray's tile on a copy of the map with the wall's segments open;
// the way round, the settlers' field's walk with the wall standing; the monsters' field's walk, which crosses a segment
// at 20 times a step's cost; what the stray did; the tick it arrived at the wall, its first tick breaking or its first
// tick in a gap, on the wall's row past an end; and for a break the ticks from that to the fall. Then it prints the
// differences at which the monsters' field turns from the way round to the way through.
import { finishBuilding } from '../src/sim/building';
import { Building } from '../src/sim/buildings';
import { TICKS_PER_DAY, firstTickOf, seasonAt } from '../src/sim/calendar';
import { dawnTick, isDawn } from '../src/sim/daylight';
import { createFlowField } from '../src/sim/flowField';
import { TileKind, copyMap, tileAt } from '../src/sim/map';
import { generateMap } from '../src/sim/mapgen';
import { MonsterState, nextTileIn } from '../src/sim/monsters';
import { SiteState } from '../src/sim/orders';
import { type Population, type Sim, applyCommand, createSim, step } from '../src/sim/sim';

const SEED = 7;
const SIZE = 256;
/** The night of day 7, whose stray comes out on (119, 163) and walks north up column 127 to the camp. */
const STRAY_DAY = 6;
const POPULATION: Population = { villagers: 0, monsters: 0, animals: false, strayNight: { day: STRAY_DAY, strays: 1 } };
/** Seven tiles south of the camp, where the ground is open for 30 tiles to each side of the stray's way. */
const WALL_ROW = 134;
const LONGEST_HALF = 30;
const TARGETS = [10, 30];
const DUSK = firstTickOf(STRAY_DAY) + TICKS_PER_DAY - dawnTick(seasonAt(firstTickOf(STRAY_DAY)));
const STRAY = 0;

const xy = (tile: number) => `(${tile % SIZE}, ${Math.floor(tile / SIZE)})`;
const tiles = (walk: number) => walk.toFixed(1);

/** A sim at the dusk of the stray's night, stepped once, so the stray stands on the tile it came out on. */
function atDusk(): Sim {
  const sim = createSim(generateMap(SEED, SIZE), POPULATION);
  sim.tick = DUSK;
  step(sim);
  if (sim.monsters.state[STRAY] !== MonsterState.Walking) throw new Error('no stray came out at the dusk');
  return sim;
}

const base = atDusk();
const home = base.monsters.home[STRAY]!;
let crossing = home;
while (Math.floor(crossing / SIZE) !== WALL_ROW) crossing = base.flow.next[crossing]!;
const CROSS_X = crossing % SIZE;

interface Wall {
  readonly half: number;
  readonly x0: number;
  readonly x1: number;
  readonly through: number;
  readonly round: number;
  readonly monsters: number;
}

/** Clears the wall's tiles of trees, orders it, and finishes every segment of it. */
function raise(sim: Sim, half: number): { x0: number; x1: number } {
  const x0 = CROSS_X - half;
  const x1 = CROSS_X + half;
  sim.map.trees.fill(0, WALL_ROW * SIZE + x0, WALL_ROW * SIZE + x1 + 1);
  const outcome = applyCommand(sim, { kind: 'palisade', x0, y0: WALL_ROW, x1, y1: WALL_ROW })!;
  if (!outcome.ok || outcome.order !== 'palisade' || outcome.refused > 0) throw new Error(`the wall from x ${x0} to ${x1} was refused: ${JSON.stringify(outcome)}`);
  const { sites } = sim.orders;
  for (let slot = 0; slot < sites.used; slot++) if (sites.kind[slot] === Building.Palisade && sites.state[slot] === SiteState.Site) finishBuilding(sim, slot);
  return { x0, x1 };
}

/** The walk to the camp from a tile on a copy of the map whose segments are open grass. */
function wayThrough(sim: Sim, tile: number): number {
  const map = copyMap(sim.map);
  for (let at = 0; at < sim.segments.length; at++) if (sim.segments[at] === 1) map.kinds[at] = TileKind.Grass;
  return createFlowField(map, sim.camp).walk[tile]!;
}

function measureWall(half: number): Wall {
  const sim = atDusk();
  const { x0, x1 } = raise(sim, half);
  return { half, x0, x1, through: wayThrough(sim, home), round: sim.flow.walk[home]!, monsters: sim.monsterFlow.walk[home]! };
}

/** Plays the night with the wall standing, until the stray stands beside the camp or the dawn. */
function playWall(wall: Wall): string {
  const sim = atDusk();
  raise(sim, wall.half);
  const { monsters, map, camp } = sim;
  let arrived = -1;
  let broken = -1;
  let fell = -1;
  let gap = -1;
  while (!isDawn(sim.tick)) {
    step(sim);
    const ran = sim.tick - 1;
    const here = tileAt(map, monsters.x[STRAY]!, monsters.y[STRAY]!);
    if (broken < 0 && monsters.state[STRAY] === MonsterState.Breaking) {
      broken = nextTileIn(sim, STRAY);
      arrived = ran;
    }
    if (fell < 0 && sim.tally.segmentsFallen > 0) fell = ran;
    const x = here % SIZE;
    if (gap < 0 && broken < 0 && Math.floor(here / SIZE) === WALL_ROW && (x < wall.x0 || x > wall.x1)) {
      gap = here;
      arrived = ran;
    }
    if (sim.monsterFlow.next[here] === camp) break;
  }
  const did = broken >= 0 ? `broke the segment on ${xy(broken)}` : gap >= 0 ? `walked round through the gap on ${xy(gap)}` : 'neither broke a segment nor reached a gap by the dawn';
  const at = arrived < 0 ? 'never' : `tick ${arrived}, ${arrived - DUSK} after the dusk`;
  const toFall = broken < 0 ? 'none' : fell < 0 ? 'no fall by the dawn' : `${fell - arrived}`;
  const length = wall.x1 - wall.x0 + 1;
  return `| ${length} tiles, x ${wall.x0} to ${wall.x1} | ${tiles(wall.through)} | ${tiles(wall.round)} | ${tiles(wall.round - wall.through)} | ${tiles(wall.monsters)} | ${did} | ${at} | ${toFall} |`;
}

const walls = Array.from({ length: LONGEST_HALF }, (_, i) => measureWall(i + 1));
const longer = (wall: Wall) => wall.round - wall.through;
const chosen = TARGETS.map((target) => walls.reduce((best, wall) => (Math.abs(longer(wall) - target) < Math.abs(longer(best) - target) ? wall : best)));
console.log(
  `Seed ${SEED}, ${SIZE} map. One stray comes out at the dusk of day ${STRAY_DAY + 1}, tick ${DUSK}, on ${xy(home)}; its walk to the camp on ${xy(base.camp)} is ${tiles(base.flow.walk[home]!)} tiles and crosses row ${WALL_ROW} on ${xy(crossing)}. ` +
    `Each wall stands on row ${WALL_ROW} from that tick, centered on that tile. Walks are in tiles from the stray's tile to the camp.\n`,
);
console.log("| Wall | Way through | Way round | Round less through | Monsters' field | The stray | Arrived at the wall | Arrival to the fall, ticks |");
console.log('| --- | --- | --- | --- | --- | --- | --- | --- |');
for (const wall of chosen) console.log(playWall(wall));
const round = walls.filter((wall) => wall.monsters === wall.round);
const through = walls.filter((wall) => wall.monsters < wall.round);
console.log(
  `\nOf the ${walls.length} walls, the monsters' field goes round ${round.length}, the longest way round ${tiles(Math.max(...round.map(longer)))} tiles longer than the way through, ` +
    `and through ${through.length}, the shortest way round ${through.length === 0 ? 'none' : tiles(Math.min(...through.map(longer)))} tiles longer.`,
);
