# Stage 8: fortification and command

Stage 8 gives the settlement a wall and gives the player command of its fighters. At the end, the player draws a palisade of logs around the settlement, one tile at a time along a line, and makes some of its tiles gates. A gate lets the settlers through and keeps the shamblers out, and the player can close it. A shambler goes round a palisade through a gap, or breaks a segment when the way round is long, and settlers repair the damage by day. The levy forms squads, and the player posts a squad at a gap, a gate, a section of the palisade or on open ground, where its men stand in a line and fight what comes within their reach. A few men stand guard all year in a barracks: they work at no other job, carry spears, fight better than the levy, and are on duty every night.

The stage exists to settle four things that later stages build on: how a building that blocks monsters changes the ways across the map, and how a gate lets one side through; how a monster attacks a building; how the player orders a group of men to a place and they hold it; and how a fighter who never works fits into a settlement of workers. Stage 9 sends the first assault against this palisade and these squads. Stage 10 adds watchtowers on the palisade and hunters who serve as archers in the squads.

The owner decided on 2026-11-30 that the orchestrator builds stages 7 to 10 to the design and its milestone, and that the owner plays the game once they are built. The questions that stage 6 and stage 7 left open (`docs/design/stage-6-demo.md` and `docs/design/stage-7-demo.md`, "Left open for the owner") wait for that playtest, and the rules stay as built. Among them: the drop to 1× at every alarm, and a bell that, with stage 6's orders, loses men and saves nobody.

The owner decided on 2026-11-15 that the look is not tuned further until the mechanics can be playtested. A palisade, a gate, a barracks and a squad get plain shapes and colors built in code, and no pull request of this stage is a look pass.

## Rules and numbers

These values come from `docs/design.md`, from the code on `main`, or are new in this brief. New values are marked as proposals. A measurement in this stage can replace a proposal.

| Value | Number | Source |
| --- | --- | --- |
| A palisade segment | 1 by 1 tile for 2 logs, built in 100 ticks by one builder. It stops settlers and monsters. | Proposal |
| A segment's health | 40 | Proposal |
| A gate | A segment whose Gate switch is on. It costs and holds as a segment. Open, it lets settlers through and stops monsters. Closed, it stops everyone. | Design, "Fortification". The switch is the per-building switch of stage 7. |
| The monsters' way | Its own flow field, in which a step onto a segment or a gate costs 20 tiles of walk, where a step onto open land costs 1. A shambler follows the cheaper way: it goes round through a gap when that way's cost is lower than the way through the segment, so when the way round is less than 19 tiles longer, and breaks the segment otherwise, a tie included. | Proposal |
| A shambler at the palisade | When the next tile of its way is a segment or a gate, it strikes it with its blow until the segment falls. A fallen segment leaves its tile open. | Proposal |
| Repair | By day a settler without a job repairs a damaged segment that still stands: 1 log restores it to full health in 50 ticks. A fallen segment becomes a site again and needs its 2 logs and its work. | Design, "Fortification". The numbers are a proposal. |
| Where men fight at the palisade | At its gaps and its gates. A man with a spear behind a gate reaches a shambler within 2 tiles across the gate. Nobody reaches across a segment that is not a gate, and fists never reach across. A shambler's blow never reaches across. | Design: "Men fight at its gaps and gates." The reach is a proposal. |
| A squad | Up to 6 men. At the bell the levy forms squads in the order its men are called. The guards of a barracks form one squad. | Proposal |
| A squad's formation | A line, one man to a tile, laid as below. | Proposal. The design asks for formations; this stage brings one. |
| A squad's ground | A posted squad fights a shambler within 4 tiles of any tile of its line and does not chase it beyond, nor through a gate. A levy squad with no post keeps the levy's ground of stage 7, 15 tiles from the camp's center. | Proposal. The levy's ground is stage 7's. |
| A barracks | 2 by 2 tiles for 8 logs and 4 stone, built in 300 ticks, 4 places, for men aged 16 or more | Proposal |
| A guard | His spear strikes 3 health every 10 ticks, within 1.5 tiles. His fists strike 1 every 20 ticks, within 1 tile. He has 10 health. | Design: guards fight better than levies. The numbers are a proposal. |
| The alarm and a stray's spawn | A segment and a gate count as buildings for the 20-tile rules of stage 7 | The orchestrator's reading |
| Tick time limit for the benchmark | 99th percentile under 4 ms on the owner's machine | Stage 1 |

The orchestrator's estimate, which nothing has measured. On seed 7 the buildings stand 2.8 to 13.0 tiles from the camp's center at the end of year 1 and 2.8 to 22.2 at the end of year 2. A square ring one tile outside them takes 64 segments in year 1 and 82 in year 2, so 128 and 164 logs; a square ring centered on the camp takes 112 and 184, so 224 and 368 logs. In autumn of year 1 the stockpiles hold 0 or 1 log, so a palisade needs its own chop orders, at 2 logs a tree. A single stray strikes a segment at ticks 0, 20, and so on, and its 20th blow fells it at tick 380, a third of a spring night. Two men with spears at a gate or a gap strike 6 at ticks 0, 15 and 30 and kill a shambler of 15 health at tick 30; a guard alone with a spear strikes 3 at ticks 0, 10, 20, 30 and 40 and kills it at tick 40. So a squad posted at the gate a stray goes for kills it before the gate falls. A stray that breaks a plain segment away from any squad walks in, and a squad posted at that section meets it in the gap.

### The palisade

- The player draws a palisade with one tool. The drag runs from the tile where the pointer goes down to the tile where it comes up, snapped to the nearest row, column or diagonal, and orders a segment on every tile of that line that accepts one. The preview shows which tiles accept a segment and which refuse, as the other tools do.
- Each segment is a site of its own, with its own slot, and settlers supply and build it as any site. One builder works a segment, from a tile beside it. A diagonal line of segments stops a walker, because a step between two tiles that touch at a corner is not allowed when both side tiles are blocked.
- A segment refuses the tiles a building refuses. A segment that would cut land off from the camp for the settlers is refused. Until gates exist, that keeps every palisade open somewhere; from 8.3, a gate keeps the land reachable and a ring can close.
- A segment counts against the 1,024 site slots.
- Cancel removes a segment that is not finished, as it removes any site. The player can also remove a finished segment from its panel; its tile opens and its logs are not returned.
- When a segment finishes on a tile where someone stands, that one steps to the nearest open tile on the camp's side, as builders are moved off a building today.

### The two ways

- From 8.2 there are two flow fields. The settlers' field is today's field: segments block it, and from 8.3 an open gate is open in it and a closed gate is not. The monsters' field weighs every segment and gate as 20 tiles of walk, so it reaches the camp from every tile that the land reaches, however the palisade is drawn.
- The monsters' field is read by a shambler's walk in, its chase when a straight step is blocked, and a stray's spawn rule (a tile with a way to the camp). Everything else reads the settlers' field: the walk home, the levy's march, the sites' reach, `nearestDoor`, the arming task, the land a building closes, `divides`, and the route planner's landmark. The pull request that adds the second field lists each reader and its field.
- A segment's change (built, fallen, removed) changes both fields. A gate's change (made, opened, closed) changes only the settlers' field, because a gate stops monsters in every state. A field is not rebuilt in full in the tick of a change if the benchmark shows the cost, and each pull request reports the largest tick at a change.

### Shamblers at the palisade

- A shambler follows the monsters' field. Where its next tile is a segment or a gate, it stands and strikes it. When the segment falls, the shambler walks on through the opening.
- A shambler takes as its target only a settler on its side, and a settler on its side becomes its target as in stage 7 even while it strikes a segment, so it leaves the segment for him. "On its side" means that the settler's tile and the shambler's tile lie in one region of the land when every segment and gate counts as blocked. A settler behind a closed ring is never on the side of a shambler outside it; a settler behind an open palisade is, because a gap joins the two. The shambler chases its target as in stage 7: straight when it can, and along the monsters' field when the straight step is blocked.
- At dawn a shambler turns back along its trail, as in stage 7. Wherever its trail is blocked, by a segment built or repaired at any time or by a gate, it stands, and daylight kills it.

### Gates

- A segment's panel has the Gate switch. A gate is open when it is made. Its panel has a switch that closes it and opens it again.
- Settlers walk through an open gate. A closed gate stops everyone.
- Every change that makes a gate's tile stop settlers, closing it or turning its Gate switch off, waits for the tile to be empty: until then the panel says it is closing. Such a change is never refused: the player may shut people out. Turning off the Gate switch of the last gate of a closed ring makes it a segment like any other.
- A settler who stands on land that a closed gate cuts off from the camp stays on that land. He is not moved to the camp's side. At dusk, if he cannot reach his house or the camp, he settles on the nearest tile he can reach to his house or the camp, sleeps in the open, and is judged at dawn as one who never came home. The same holds for a levied man or a guard who cannot reach his post.

### Squads and formations

- A squad is a group of men with a post. The levy forms its squads at the bell, up to 6 men each, in the order its men are called. A man called later, as one who turns 16, joins the last squad with room, or forms a new one. A man who dies leaves his place in the squad empty. The guards of a barracks form one squad, which gains and loses men as the barracks hires and lets go.
- The player selects a squad by clicking one of its men, and a second click on the same man selects the man himself, with his settler's panel. The squad's panel shows how many men it has, how many hold spears, how many are wounded, its post, and what it does: walking to its post, holding it, or fighting. The panel's name for a squad, such as `Levy, first squad` or `Guard`, is the pull request's to choose.
- The player posts a squad: with the squad selected, the player orders it to a tile. A tile beside the palisade posts it at the gap, gate or section nearest that tile. Any other tile posts it on open ground. The men walk there by the settlers' ways and take the tiles of the line.
- The line. Its tiles are as many as the squad's men, on walkable tiles, and each tile holds one man.
  - At the palisade, the inside of a segment is found from the run it stands in. Along a run of segments in a row, its two neighbors across the run, above and below, are its sides; along a column, left and right; along a diagonal, the two neighbors across a side that are not in the run. Its inside neighbor is the one of those two sides that lies nearer the camp's center in a straight line. A tile of the palisade is never an inside neighbor. The line starts at the segment, gap or gate nearest the chosen tile and follows the palisade's connected tiles both ways, one tile to each side in turn, taking each tile's inside neighbor. At a corner it takes the inside neighbors of both arms. At a gap or a gate it takes the opening's own tile first, then the inside neighbors.
  - On open ground the line runs across the straight way from the camp's center to the chosen tile, centered on the chosen tile, or east to west when the chosen tile is the camp's center. The first man takes the chosen tile, and the others take the next tiles along the line, one to each side in turn.
  - A tile that is not walkable, or already in another squad's line, is passed over, and the line goes on beyond it, up to 6 tiles from the chosen tile. Each man left over then takes the walkable tile nearest the chosen tile that no line holds, nearest first, and between tiles at the same distance the lowest tile index.
- The line is laid when the squad is posted. A man's tile stays his while he lives, and a dead man's tile stays empty. A man who joins a posted squad takes its first empty tile, or else the next tile the rule above would give, or else a left-over tile. When a segment of the section falls, the line keeps its tiles, and the breach is in its ground.
- A posted squad fights a shambler that comes within its ground, by the settlers' ways, and goes back to its tiles when none is left. It does not cross a gate to fight. It stays out through the night, as the levy does.
- The player can take a squad off its post. A levy squad with no post stands at the camp as stage 7's levy does. The guard squad with no post stands at its barracks, in a line beside its door, with the ground of a posted squad.
- A post given to a levy squad sends its men at once. A post given to the guard squad by night sends it at once, and by day is where it goes at the next dusk.
- The bell still calls and dismisses the whole levy. Dismissing the levy ends its squads, wherever they stand, and each man goes back as in stage 7.

### The night and the stores

- A man's night is judged once, as in stage 7, and a judgement once made stands, whatever happens to him later that night.
- A levied man who has not been judged this night walks to the camp first and is judged there, as in stage 7: at the bell if it rings by night, and at the dusk if the levy stands then. Then he goes to his post. A levied man posted before he is judged walks by the camp on his way.
- The barracks is a store, like a house: carriers stock it with food and firewood for its guards, and it burns firewood at night. At dusk each guard eats there and his night is judged there, with its store and its fire, before he walks to his post.
- One who never reaches the camp or the barracks before the dawn is judged at the dawn as one who never came home.

### The standing core

- The player orders a barracks with one tool. Its places are filled as any workplace's are, by the nearest settler with no job, but only by a man aged 16 or more. As today, nobody leaves a job to take a place.
- A guard is not called by the bell; his barracks is exempt from it. When he is hired, and at each dusk when he holds no spear, he takes one from the nearest spearmaker's hut that holds one. A guard with no spear fights with his fists, at his fists' numbers above, and his fists never reach across a gate.
- By day a guard rests at the barracks and does no other work.
- When the player takes a place from the barracks, the last hired guard leaves, as today, and comes back with no job and keeps his spear.

### What the player reads

- A segment's panel shows its health, whether it is a gate and whether it is open, closing or closed, and its switches. A damaged segment shows its damage on the map, by a plain mark that reads at night.
- A shambler's panel says when it is breaking a segment.
- A squad's panel, as above. A settler's panel says when he is a guard and when he is on a post, without growing: the settler's panel fills 253 of its 255 px at 960 by 540, so a new reading replaces or shares a row that exists.
- The Stockpiles panel counts the guards, the segments and the gates.
- The toolbar gets two tools, Palisade and Barracks. At 960 by 540 it holds 13 tools in 478 of its 540 px today, with room for one more. The pull request that adds the fifteenth makes all fifteen fit at 960 by 540 without hiding a tool, measures it, and says how much room a sixteenth would have. N, U and Y are the free keys.
- Every new reading goes into the word tables of `src/ui/selection.ts` and passes the checks of `readiness` and `selecting` at the three window sizes.

## Structure the stage sets up

- A site kind of one tile, with health, that blocks settlers and monsters, and a gate that lets the settlers through. Stage 10's watchtowers stand on the palisade line.
- Two flow fields, the settlers' and the monsters', and a monster way that weighs breaking against walking round. Stage 9's assault uses them.
- A monster target that can be a building, and a health column on the sites.
- A squad table: its men, its post, its line's tiles, and its ground. Stage 10's archers join squads.
- A new kind of leave, the guard's, beside the levy's on the `leave` column of stage 7, and a workplace whose workers never work.

## The benchmark

The spring, winter and harvest runs stay comparable with `main`. The night run grows with the stage, and each pull request reports what it adds, the night run's p99, and its largest ticks at the dusk and at the dawn.

- 8.1 adds a palisade ring with gaps around the bench's camp, with gaps where the houses meet it.
- 8.2 lengthens the ring's sections so that strays break segments, and reports the largest tick while segments break and at a segment's fall.
- 8.3 makes gates of some segments, opens and closes one gate at fixed ticks of the night, and reports the largest tick at a gate's change.
- 8.4 posts the levy's squads at sections and gates of the ring.
- 8.5 adds a barracks of guards posted at a gate.

Where a measurement cannot exist yet, the pull request says so.

## Pull requests

The six run one after another. Every pull request that touches the simulation reports the benchmark output. Every pull request ends in something the owner can try in the running game, named under "Play it". 8.2 and 8.4 are the largest. Their workers keep each to the behavior it names, put every refactor that the behavior needs first in its own commit, and tell the orchestrator before the pull request opens if it still cannot be reviewed in about fifteen minutes.

### 8.1 Draw a palisade

- **Behavior.** The player draws a palisade along a line. Settlers bring its logs and build it, one segment a tile. A finished segment stops settlers and shamblers. A shambler goes round through a gap. A segment that would cut land off from the camp is refused.
- **Also in this pull request.** The tool and its key, the line drag and its preview, the one-tile site and its builder, the segment's look by day and at night, its panel and its removal, the 20-tile rules with segments, and the Stockpiles count.
- **Play it.** Chop trees, draw a palisade across the way a stray comes, with a gap, and watch the stray walk round through the gap.
- **Proof.** A clip of a palisade being drawn and built, a clip of a stray going through a gap, the toolbar at 960 by 540, and the benchmark output.
- **Worker.** Claude Code on the default model.

### 8.2 Break the palisade

- **Behavior.** A shambler whose way round through a gap is long breaks the segment in its way. A segment loses health and falls, and the shambler walks in.
- **Also in this pull request.** The monsters' flow field and which code reads which field, the shambler's state and target for a segment, "on its side", the segments' health, the damage mark, the news line when a segment falls, and the shambler's panel. A measured pair of walls on one map: one whose gap makes the stray's whole way about 10 tiles longer than its way through the segment, which it walks round, and one about 30 tiles longer, which it breaks, each with both ways' lengths and the ticks from its arrival at the wall to the fall.
- **Play it.** Draw a long palisade across a stray's way with its gap far off, let the stray come, and watch it break a segment and walk in.
- **Proof.** A clip of a stray breaking a segment and walking in, the damage mark by day and at night, the measured pair, and the benchmark output.
- **Worker.** Claude Code on the default model.

### 8.3 Open and close the gates, and repair the palisade

- **Behavior.** The player makes a segment a gate. Settlers walk through an open gate and shamblers do not. The player closes a gate and nobody passes. A ring with a gate can close, and strays still come and break in where the way is shortest. By day settlers repair damaged segments with logs and rebuild fallen ones.
- **Also in this pull request.** The gate in the settlers' field and the route planner, the Gate and Closed switches, the closing that waits for an empty tile, the gate's look open and closed, the settler shut out at dusk, the repair task, and the largest tick at a gate's change.
- **Play it.** Draw a ring with a gate around the houses, watch settlers come and go through it by day, close it at dusk, watch a stray break a segment, and watch the settlers repair it the next day.
- **Proof.** A clip of settlers through a gate and a stray at the closed ring, the gate's panel open, closing and closed, the repair, the strays of a closed ring on seed 7, and the benchmark output.
- **Worker.** Claude Code on the default model.

### 8.4 Post squads in a line

- **Behavior.** At the bell the levy forms squads. The player selects a squad and posts it at a gate, a gap, a section or on open ground. Its men walk there, stand in a line, and fight what comes within their ground, with spears across a gate.
- **Also in this pull request.** The squad table and its membership, the squad's panel and the second click to its man, the post order and its gesture, the line's tiles, the ground and the reach across a gate, the walk by the camp, and the squads in the benchmark's night run. The scenario selects and posts a squad at 960 by 540 at 1×, end to end, as a player does.
- **Play it.** Ring the bell at the alarm, post a squad at the gate the stray comes to, and watch the squad kill it there.
- **Proof.** A clip of a squad that walks to its post, forms its line and kills a stray at a gate, the line at a gap, a section, a corner and on open ground, the squad's panel, and the benchmark output.
- **Worker.** Claude Code on the default model.

### 8.5 Keep a standing guard

- **Behavior.** The player orders a barracks. Men take its places and spears, rest there by day, eat there at dusk, and stand guard at their post every night without the bell.
- **Also in this pull request.** The barracks and its tool and key, its store, the guard's job and leave, his spear and his blows, the guard squad and its post by day and by night, the toolbar's fifteen tools at 960 by 540, and the barracks in the benchmark.
- **Play it.** Build a spearmaker's hut and a barracks, post the guard at the gate, and watch the guards kill a stray at night with nobody else woken.
- **Proof.** A clip of a guard squad at night killing a stray, the barracks's panel and a guard's panel, the toolbar at 960 by 540, and the benchmark output.
- **Worker.** Claude Code on the default model.

### 8.6 Measure two years behind a palisade

- **Behavior.** Scripts only. They run the first two years on seed 7 with the first-year orders of stage 6 and the farm rule of #67, as #77 does, and report each night with a stray: where it came out, whether it went round, broke in, or was killed at the wall, whom it attacked, and who died.
- **The ring.** Ordered on the first morning of autumn of year 1: the square ring one tile outside the box of every building and site at that moment, with a gate at the middle of each side. A tile that refuses a segment is passed over, and the script reports each such gap. The ring is not moved in year 2, and the script reports every building outside it. The ring's chop orders mark the trees nearest the camp's center until they hold its logs.
- **The ways.** Four, from #77's: no levy and no ring, #77's base; the ring alone; the ring, a spearmaker's hut and a barracks of guards, ordered with the ring, with the hut exempt from the levy and chop orders for both; and the ring, the same hut, and the levy. The guards are posted, and the levy is rung, in the tick after each alarm, using only what the alarm tells, the side the stray comes from: at the gate of the ring's side that faces it. The levy is dismissed at the next dawn, as in #77. A second stray of the same night gets no order of its own. The rule of each way is stated in full and held in the script's code.
- **For each way and year.** Deaths by cause, wounds, segments broken and repaired, the logs and work the palisade took and what that took from the firewood and the houses, the guards and the spears they held at each dusk, the guards' hours away from work, and the tick and manner of each stray's end.
- **Play it.** Read the tables.
- **Proof.** The tables, and the commands that print them.
- **Worker.** Claude Code on the default model.

## How the owner plays it

The owner plays the stages once stage 10 is built. In the checkout of `main`:

1. `git pull`
2. `git -C game-assets pull`
3. `bun install`, then `bun run dev`, and open the address it prints.

At 8× a day takes 38 seconds, and a game starts at 08:00 on day 1. The first stray can come out at the dusk of day 4.

## What the stage decides

- Whether a palisade is affordable in the first two years on seed 7: how many segments the ring needs, how many logs and how much work it takes, and what that takes from the firewood and the houses. 8.6 measures it.
- Whether a segment's health and its cost in the monsters' way make a stray walk round when the way round is short and break in when it is long, and how long a segment holds one stray. 8.2's measured pair and 8.6's nights measure it.
- Whether a squad posted at a gate kills a stray before the gate falls, and whether a player can select and post a squad at 960 by 540 at 1×. 8.4's scenario and 8.6 measure it.
- Whether a standing guard makes the bell unnecessary against strays, against stage 7's finding that the bell, with stage 6's orders, loses men and saves nobody. 8.6 measures it.
- The tick time with two flow fields and the palisade, against the 4 ms limit, and the largest tick at a dusk, at a dawn, at a gate's change, and while segments break. 8.1 to 8.5 measure it.
- Whether the toolbar holds fifteen tools at 960 by 540, and how much room is left for stage 10's watchtower. 8.5 measures it.
- Whether one formation, the line, is enough until stage 10's archers. No pull request can measure this; it is a question for the owner's playtest, and 8.4's captures of the line at a gap, a section, a corner and on open ground are what the owner judges it by.

## What the stage leaves out

- Nests, fog of war, scouting, the forecast and the first assault, which are stage 9.
- Watchtowers, archer platforms, hunters as archers and raids, which are stage 10.
- Stone walls, positions on a wall's top, and monsters that climb.
- A gate that closes by itself at dusk or at the alarm. The player closes it.
- Formations other than the line, and a squad of mixed arms.
- A per-person levy override, partial call-up levels, and a squad the player fills man by man.
- A box selection of many settlers, and a list of the squads. A squad is selected by one of its men.
- Any change to the rules or numbers of stage 7 or earlier, other than those this brief names.
- Saving and loading.
- Any tuning of the look.
