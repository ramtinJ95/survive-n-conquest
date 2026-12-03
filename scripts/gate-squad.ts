// The stage 8 question on the closed ring of `gate-strays.ts`, played in `src/sim`: `bun scripts/gate-squad.ts [nights]`.
// The same game and ring as `gate-ring.ts` lays, its one gate closed on (117, 127), but at the start each man the bell
// would call is handed a spear: no spearmaker's hut stands, and the brief's estimate of a squad at a gate assumes spears.
// In the tick after each night's alarm the player rings the bell and posts the squad of the first levied man, the
// lowest row, at the gate's own tile, as a click on the gate does; the tile just inside it, (118, 127), lays the same
// line, since both start it at the gate. At the next dawn the player rings the bell again and dismisses the levy. The game
// runs until `nights` nights with a stray have passed, 6 unless given. For each stray it prints gate-strays' row and then:
// its first blow on the gate, its death, the ticks between, whether the gate fell, the gate's health at its death, and
// each man who struck it with the ticks of his blows from its first blow on the gate. Then it answers whether the squad
// posted at the gate a stray goes for kills it before the gate falls.
import { MINUTES_PER_DAY, OPENING_MINUTE, TICKS_PER_DAY } from '../src/sim/calendar';
import { isDawn, isNight } from '../src/sim/daylight';
import { Good } from '../src/sim/goods';
import { eligible } from '../src/sim/levy';
import { MonsterState, campSide, nextTileIn } from '../src/sim/monsters';
import { SiteState } from '../src/sim/orders';
import { applyCommand, step } from '../src/sim/sim';
import { PostKind, SQUAD_MEN } from '../src/sim/squads';
import { Cause, Leave } from '../src/sim/villagerState';
import { SIDE_WORDS } from '../src/ui/news';
import { RING, SEED, SIZE, clock, ringed, xy } from './gate-ring';

const NIGHTS = Number(process.argv[2] ?? 6);
const LAST_DAY = 60;
const POST_NAMES: Record<PostKind, string> = { [PostKind.None]: 'no post', [PostKind.Gate]: 'the gate', [PostKind.Gap]: 'a gap', [PostKind.Section]: 'a section', [PostKind.Ground]: 'open ground' };

interface Stray {
  readonly row: number;
  readonly out: number;
  readonly tile: number;
  readonly side: string;
  struck: number;
  firstBlow: number;
  gateBlow: number;
  fell: number;
  gateFell: number;
  gateHealthAtEnd: number;
  walkedIn: boolean;
  end: number;
  ended: string;
  readonly blows: Map<number, number[]>;
}

interface Bell {
  readonly at: number;
  readonly men: number;
  readonly armed: number;
  readonly squads: number;
  readonly squad: number;
  readonly squadMen: number;
  readonly post: PostKind;
  readonly tiles: number;
  dismissed: number;
}

const { sim, gate, segments, gaps } = ringed();
const builtAtStart = sim.tally.built;
const { monsters, tally, villagers, squads } = sim;
const gateTile = sim.orders.sites.y[gate]! * SIZE + sim.orders.sites.x[gate]!;
const gateStands = () => sim.orders.sites.state[gate] === SiteState.Built;
let spears = 0;
for (let id = 0; id < villagers.count; id++) {
  if (!eligible(sim, id)) continue;
  villagers.weapon[id] = Good.Spear;
  spears++;
}
const cx = sim.camp % SIZE;
const cy = Math.floor(sim.camp / SIZE);
const inside = (x: number, y: number) => Math.abs(x - cx - 0.5) < RING && Math.abs(y - cy - 0.5) < RING;
const strays: Stray[] = [];
const live = new Map<number, Stray>();
const bells: Bell[] = [];
let bellFor = -1;
let nights = 0;
let strayThisNight = false;
for (let tick = 0; tick < LAST_DAY * TICKS_PER_DAY && nights < NIGHTS; tick++) {
  if (isNight(sim.tick) && !isNight(sim.tick - 1)) strayThisNight = false;
  if (isDawn(sim.tick) && strayThisNight) nights++;
  if (isDawn(sim.tick) && sim.levy.stands) {
    applyCommand(sim, { kind: 'ringBell' });
    bells[bells.length - 1]!.dismissed = sim.tick;
  }
  if (monsters.duskAt >= 0 && monsters.alarmAt >= monsters.duskAt && bellFor !== monsters.alarmAt && !sim.levy.stands) {
    bellFor = monsters.alarmAt;
    applyCommand(sim, { kind: 'ringBell' });
    let first = 0;
    while (first < villagers.count && villagers.leave[first] !== Leave.Levy) first++;
    const squad = first < villagers.count ? villagers.squad[first]! : -1;
    const outcome = squad < 0 ? undefined : applyCommand(sim, { kind: 'postSquad', squad, x: gateTile % SIZE, y: Math.floor(gateTile / SIZE) });
    let squadMen = 0;
    for (let place = 0; squad >= 0 && place < SQUAD_MEN; place++) if (squads.men[squad * SQUAD_MEN + place]! >= 0) squadMen++;
    bells.push({
      at: sim.tick,
      men: sim.levy.men,
      armed: sim.levy.armed,
      squads: squads.levyCount,
      squad,
      squadMen,
      post: outcome?.order === 'post' ? outcome.post : PostKind.None,
      tiles: outcome?.order === 'post' ? outcome.tiles : 0,
      dismissed: -1,
    });
  }
  const fallen = tally.segmentsFallen;
  const gateStood = gateStands();
  step(sim);
  const ran = sim.tick - 1;
  for (let id = 0; id < villagers.count; id++) {
    if (villagers.blowAt[id] !== ran) continue;
    const stray = live.get(villagers.foe[id]!);
    if (!stray) continue;
    const ticks = stray.blows.get(id) ?? [];
    ticks.push(ran);
    stray.blows.set(id, ticks);
  }
  if (gateStood && !gateStands()) for (const stray of live.values()) if (stray.gateBlow >= 0 && stray.gateFell < 0) stray.gateFell = ran;
  for (let row = 0; row < monsters.used; row++) {
    const state = monsters.state[row];
    const known = live.get(row);
    if (state === MonsterState.Gone || state === MonsterState.Looping) {
      if (known) {
        known.end = ran;
        known.ended ||= isNight(ran) ? 'killed in the night' : 'fell in the daylight';
        known.gateHealthAtEnd = gateStands() ? sim.orders.sites.health[gate]! : 0;
        live.delete(row);
      }
      continue;
    }
    if (!known) {
      const stray: Stray = {
        row,
        out: ran,
        tile: monsters.home[row]!,
        side: SIDE_WORDS[campSide(sim, monsters.x[row]!, monsters.y[row]!)],
        struck: -1,
        firstBlow: -1,
        gateBlow: -1,
        fell: -1,
        gateFell: -1,
        gateHealthAtEnd: -1,
        walkedIn: false,
        end: -1,
        ended: '',
        blows: new Map(),
      };
      strays.push(stray);
      live.set(row, stray);
      strayThisNight = true;
      continue;
    }
    if (state === MonsterState.Breaking) {
      const tile = nextTileIn(sim, row);
      if (known.struck < 0) {
        known.struck = tile;
        known.firstBlow = ran;
      }
      if (tile === gateTile && known.gateBlow < 0) known.gateBlow = ran;
    }
    if (inside(monsters.x[row]!, monsters.y[row]!)) known.walkedIn = true;
  }
  if (tally.segmentsFallen > fallen) {
    for (const stray of live.values()) if (stray.struck >= 0 && stray.fell < 0 && sim.orders.sites.state[sim.orders.siteOf[stray.struck]!] !== SiteState.Built) stray.fell = ran;
  }
}

const died = (cause: Cause) => Array.from(villagers.cause.subarray(0, villagers.count)).filter((c) => c === cause).length;
console.log(
  `seed ${SEED}, ${SIZE} map: a closed ring ${RING} tiles from the camp at ${xy(sim.camp)}, ${segments} segments with ${gaps} of its tiles left as gaps, its one gate on ${xy(gateTile)}, closed from 08:00 on day 1 (minute ${OPENING_MINUTE} of ${MINUTES_PER_DAY}); ${spears} men handed a spear at the start; ${strays.length} strays over ${nights} nights with a stray; ${tally.segmentsFallen} segments fell, ${tally.segmentsRepaired} were repaired, ${tally.built - builtAtStart} were built again, ${sim.living} living at the end, dead of cold ${died(Cause.Cold)}, of hunger ${died(Cause.Hunger)}, killed by shamblers ${died(Cause.Shambler)}, ${tally.shamblersKilled} shamblers killed by settlers, ${clock(sim.tick)}`,
);
console.log('');
for (const b of bells) {
  console.log(
    `- the bell at ${clock(b.at)}, the tick after the alarm: ${b.men} men called, ${b.armed} with a spear, ${b.squads} squads formed; the first levied man's squad, row ${b.squad}, of ${b.squadMen} men, posted at ${xy(gateTile)}, at ${POST_NAMES[b.post]}, ${b.tiles} men got a tile; dismissed ${b.dismissed < 0 ? 'never' : `at the dawn, ${clock(b.dismissed)}`}`,
  );
}
console.log('');
console.log(
  '| Night of | Came out on | Side | Struck | First blow | Out to first blow, ticks | Fell | First blow to fall, ticks | Walked in | Its end | First blow on the gate | Its death | Gate blow to death, ticks | Gate fell | Gate health at its death | Men who struck it, ticks from its first gate blow |',
);
console.log('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
for (const s of strays) {
  const struck = s.struck < 0 ? 'nothing' : `${s.struck === gateTile ? 'the gate' : 'a segment'} on ${xy(s.struck)}`;
  const from = s.gateBlow >= 0 ? s.gateBlow : s.out;
  const men =
    s.blows.size === 0
      ? 'none'
      : Array.from(s.blows)
          .map(([id, ticks]) => `villager ${id}: ${ticks.map((t) => (t - from >= 0 ? `+${t - from}` : `${t - from}`)).join(', ')}`)
          .join('; ') + (s.gateBlow < 0 ? ' (ticks from its coming out)' : '');
  console.log(
    `| ${clock(s.out).replace(/ \d\d:\d\d$/, '')} | ${xy(s.tile)} at ${clock(s.out).slice(-5)} | ${s.side} | ${struck} | ${s.firstBlow < 0 ? '-' : clock(s.firstBlow)} | ${s.firstBlow < 0 ? '-' : s.firstBlow - s.out} | ${s.fell < 0 ? 'no' : clock(s.fell)} | ${s.fell < 0 ? '-' : s.fell - s.firstBlow} | ${s.walkedIn ? 'yes' : 'no'} | ${s.ended || 'out at the end'}${s.end >= 0 ? `, ${clock(s.end)}` : ''} | ` +
      `${s.gateBlow < 0 ? '-' : clock(s.gateBlow)} | ${s.end < 0 ? '-' : clock(s.end)} | ${s.gateBlow < 0 || s.end < 0 ? '-' : s.end - s.gateBlow} | ${s.gateBlow < 0 ? '-' : s.gateFell < 0 ? 'no' : `yes, ${clock(s.gateFell)}`} | ${s.gateBlow < 0 || s.end < 0 ? '-' : s.gateHealthAtEnd === 0 ? '0, fallen' : `${s.gateHealthAtEnd} of 40`} | ${men} |`,
  );
}
const atGate = strays.filter((s) => s.gateBlow >= 0);
const killedFirst = atGate.filter((s) => s.end >= 0 && isNight(s.end) && s.blows.size > 0 && (s.gateFell < 0 || s.gateFell > s.end));
console.log('');
console.log(
  `Answer: ${atGate.length > 0 && killedFirst.length === atGate.length ? 'yes' : 'no'}, the squad posted at the gate killed ${killedFirst.length} of the ${atGate.length} strays that went for the gate before the gate fell.`,
);
