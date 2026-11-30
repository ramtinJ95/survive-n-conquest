// The lines the news can show, written by the game's own news module, so a check can fill the log with its longest.
// Run from the checkout root: bun .claude/skills/verify-survive-n-conquest/scripts/newsLines.ts '<names>' <day>
// With no arguments it prints the names a settler can have and the most lines the log shows. With the names, widest
// first, it prints one line of every kind at 23:59 on that day: one naming the 8 widest settlers, and one naming 1,500,
// as the swarm does, which names the 7 widest and counts the rest. A line of births gives each child the second and
// third widest names as its parents. A line of couples names each couple by the two widest names. A line about the
// settlement that counts tiles counts 1 in the first, and in the second every tile of the map, more than a field holds.
// The alarm of a shambler gives one line for each side it can name.
import { MINUTES_PER_DAY, OPENING_MINUTE, TICKS_PER_DAY } from '../../../../src/sim/calendar';
import { DEFAULT_MAP_SIZE } from '../../../../src/sim/map';
import { NAMES } from '../../../../src/sim/names';
import { ALARM, COUPLE_KINDS, MOST_LINES, NEWS_KINDS, SIDE_WORDS, lineWords } from '../../../../src/ui/news';

const [namesText, dayText] = process.argv.slice(2);
if (!namesText) {
  console.log(JSON.stringify({ names: [...new Set(NAMES.flat())], mostLines: MOST_LINES }));
} else {
  const widest: string[] = JSON.parse(namesText);
  const tick = (Number(dayText) - 1) * TICKS_PER_DAY + Math.ceil(((MINUTES_PER_DAY - 1 - OPENING_MINUTE) * TICKS_PER_DAY) / MINUTES_PER_DAY);
  const swarm = [...widest.slice(0, 7), ...Array.from({ length: 1493 }, () => widest[7]!)];
  const parents = (names: readonly string[]) => names.map(() => `${widest[1]} and ${widest[2]}`);
  const couples = (names: readonly string[]) => names.map(() => `${widest[0]} and ${widest[1]}`);
  const line = (kind: string, names: readonly string[], tiles: number) =>
    COUPLE_KINDS.includes(kind) ? lineWords(kind, tick, couples(names)) : lineWords(kind, tick, names, parents(names), tiles);
  const sides = Object.keys(SIDE_WORDS).map(Number);
  console.log(
    JSON.stringify(
      NEWS_KINDS.flatMap((kind) => (kind === ALARM ? sides.map((side) => line(kind, [], side)) : [line(kind, widest.slice(0, 8), 1), line(kind, swarm, DEFAULT_MAP_SIZE ** 2)])),
    ),
  );
}
