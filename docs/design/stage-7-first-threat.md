# Stage 7: first threat

Stage 7 brings the first monsters into a normal game. At the end, a single shambler comes out of the wild on some nights, walks toward the settlement, and attacks whoever sleeps in the open. A house keeps its people safe. A spearmaker makes wooden spears from logs. The player rings a bell that calls every adult man from every building that is not exempt, and the levy takes up spears, gathers at the camp, and fights until the player dismisses it. At dawn a shambler turns back, weakens in the daylight, and dies.

The stage exists to settle four things that later stages build on: how a monster holds a state and a target and fights, how a villager is hurt and killed by something other than a need, how a worker leaves its job for the levy and comes back to it, and how the night ends a threat at dawn. Stage 8 adds squads, formations, the palisade, and the standing core on top of the levy. Stage 9 adds nests, the forecast, and the first assault on top of the shambler.

The owner decided on 2026-11-30 that the orchestrator builds stages 7 to 10 to the design and its milestone, and that the owner plays the game once they are built. The questions stage 6 left open (`docs/design/stage-6-demo.md`, "Left open for the owner") wait for that playtest, and the rules stay as stage 6 built them: the frost's warning at the dawn of its day, no priority for the woodshed, idle farmers who stay idle, and a barn of 120 food.

The owner decided on 2026-11-15 that the look is not tuned further until the mechanics can be playtested. A shambler, a spear, and a wound get plain shapes and colors built in code, and no pull request of this stage is a look pass.

## Rules and numbers

These values come from `docs/design.md`, from the code on `main`, or are new in this brief. New values are marked as proposals. A measurement in this stage can replace a proposal.

| Value | Number | Source |
| --- | --- | --- |
| Year | 12 days of 3,000 ticks. A night is 1,200 ticks in spring and autumn, 900 in summer, and 1,650 in winter. | Design, `src/sim/calendar.ts`, `src/sim/daylight.ts` |
| A villager's walk | 1.5 tiles a second | `src/sim/villagers.ts` |
| A shambler's walk | 0.5 tiles a second | Proposal. The design calls it slow. |
| Strays a night | None before the night of day 4. Then, from the seed and the night: 1 stray on 1 night in 3 in spring, 1 night in 2 in summer, every night in autumn, and every night in winter, with 2 on 1 winter night in 3. | Proposal |
| Where a stray comes out | At dusk, on a tile drawn from the seed and the night, 30 to 40 tiles from the camp in a straight line, with a walk to the camp, and with no building and no settler within 20 tiles. When no tile qualifies, the ring widens by 10 tiles at a time up to the map's edge. When none qualifies even then, no stray comes that night. | Proposal |
| A shambler's sight | 8 tiles | Proposal |
| Health | A villager has 10. A shambler has 15. | Proposal |
| A shambler's blow | 2 health every 20 ticks, within 1 tile | Proposal |
| How blows are timed | A fighter strikes at once when its target comes within reach, then every interval while a target stays within reach. A change of target keeps the interval running. Blows struck in the same tick all land, so two fighters can kill each other. | Proposal |
| A blow with fists | 1 health every 30 ticks, within 1 tile | Proposal |
| A blow with a spear | 3 health every 15 ticks, within 1.5 tiles | Proposal |
| Healing | A living villager gains 2 health at each dawn, up to 10 | Proposal |
| Daylight | A shambler loses 1 health every 30 ticks from the dawn, so one at full health dies 450 ticks after it | Proposal |
| A spearmaker's hut | 2 by 2 tiles for 6 logs, built in 200 ticks, 1 place, a reach of 30 tiles | Proposal. The woodshed has the same numbers. |
| A spear | 1 log makes 1 spear in 150 ticks. The hut holds 12. | Proposal. The design calls spears cheap and quick to make. |
| The levy | Every living man aged 16 or more whose workplace is not exempt, and every such man with no workplace | Design, "The levy and the standing core" |
| The levy's ground | The camp. A levied man fights a shambler within 15 tiles of the camp's center. | Proposal |
| The alarm | The first time in a night that a shambler comes within 20 tiles of a settler or a building | Proposal |
| Tick time limit for the benchmark | 99th percentile under 4 ms on the owner's machine | Stage 1 |

The orchestrator's estimate, which nothing has measured. A stray that comes out 35 tiles away reaches the camp about 700 ticks after dusk, past midnight in spring, with 500 ticks of night left. Alone against a sleeper it kills in 5 blows, at ticks 0, 20, 40, 60, and 80. Six adults who fight it with fists strike 6 health at ticks 0, 30, and 60 and kill it at tick 60, while its blows at 0, 20, 40, and 60 leave the one it attacks with 2. Three adults strike 3 at ticks 0, 30, and 60. The one attacked dies at tick 80, the two left kill the shambler at tick 150, and the second one attacked takes 6 more on the way. Two men with spears strike 6 at ticks 0, 15, and 30, kill it at tick 30, and take 4. A villager who walks is three times as fast as a shambler, so a shambler rarely keeps up with one. A walker who passes within its reach takes a blow and walks on. A shambler stays on a villager who stands still: a sleeper at the camp, or a settler with no walk home.

### The shambler

- A stray is a shambler. It comes out of the wild at dusk, at the tile and on the nights above. It stands for a monster that came in from beyond the edge of the map earlier. The walk from the edge is not simulated in this stage, because at a shambler's pace it takes longer than a night. Stage 9 brings the nests, where arrivals gather.
- A shambler walks toward the camp. When a villager outside a house is within its sight, it walks to the nearest such villager instead and attacks it until one of them dies. It keeps its victim while the victim is within its sight.
- A villager inside a house is out of its reach. A shambler does not break a door, a wall, or a building in this stage.
- At dawn a shambler turns and walks back to the tile it came out on. It loses health in the daylight and dies on the way. Its body is gone at once.

### Hurt and killed

- A villager has health. A blow takes health, and a villager at 0 dies. The cause is `killed by a shambler`.
- A sleeper at the camp wakes when a shambler attacks anyone at the camp, and so does everyone at the camp. An awake adult aged 16 or more at the camp fights the nearest shambler within 4 tiles of the camp's center with fists. Everyone younger walks away from the shambler, to the edge of the camp's disc on the far side.
- A villager who walks, by day or by night, keeps walking. It does not stop to fight unless it is levied.
- A villager who lost health is `wounded` and heals at each dawn. A wound does not slow a villager in this stage.

### Spears

- The spearmaker's hut is a workshop, as the woodshed is. Its worker fetches logs from the stockpiles in its reach and makes spears, which the hut holds. It stops when the hut is full, and its panel says why, as the woodshed's does.
- A spear is a good. It lies in the hut until a levied man takes it.
- A man who takes a spear keeps it until he dies. Where he dies, his spear lies on the ground, and a settler without a job carries it back to the nearest spearmaker's hut with room. Today's carrying takes a stored good only to the camp and the barns, so the pull request that drops the first spear on the ground extends it to the spearmaker's huts.

### The levy

- The player rings the bell. The bell is one control that a player can always reach, with a key. While the levy stands, the same control dismisses it.
- Each workplace building has an exemption switch in its panel. A building is not exempt until the player says so. A house is not a workplace.
- At the bell every eligible man ends his task, puts down what he carries, and walks to the nearest spearmaker's hut that holds a spear if he has none. He takes one, or goes without if none is left, and walks to the camp.
- A levied man keeps his place at his workplace. Nobody moves into it, and his share of the work is not done while he is away. The other workers of the building go on, so a farm with a woman and a levied man keeps its woman at work. This follows the design's "nobody moves into the emptied jobs unless you move them".
- The player's places still rule. When the player takes places from a building while one of its men is levied, the last hired loses his place first, as today, and a man who lost his place comes back from the levy with no job. A levied man is not free for a place, so no place goes to him while the levy stands. A man who had no job is free for one after the dismissal.
- A levied man at the camp fights the nearest shambler within 15 tiles of the camp's center. When none is within that ground, he walks back to the camp. He does not chase a shambler beyond it.
- A levied man stays out at night. He stands at the camp, eats from the camp's store, and is judged at night as a settler who sleeps at the camp. The camp's store counts the levied men among those it is stocked for, with food and firewood, while the levy stands. A man who was already judged at his house that night when the bell rang keeps that judgement, and is judged at the camp from the next night.
- When the player dismisses the levy, each man goes back to his old job and keeps his spear. A man who turns 16 while the levy stands is called at once.

### The alarm

- At the alarm the news says that a shambler comes and from which side, and the game drops to 1× if it runs faster. The alarm sounds once a night.
- At each death by a shambler the news names the dead, as it names the starved and the frozen.

### What the player reads

- A settler's panel shows its health while it is wounded, and says when it is levied and what it does in the levy: walking to fetch a spear, walking to the camp, standing at the camp, or fighting.
- A shambler can be selected, and its panel shows its health and what it does: walking to the settlement, attacking, or turning back.
- A workplace's panel shows its exemption switch and how many of its workers are levied.
- The Stockpiles panel counts the spears in the huts and the levied men while the levy stands.
- The panels are tight at 960 by 540. Every new reading goes into the word tables of `src/ui/selection.ts` and passes the checks of `readiness` and `selecting` at the three window sizes. The toolbar gets one tool, Spearmaker's hut, and the bell needs a place that is always visible. The pull requests that add them measure both at 960 by 540.

## Structure the stage sets up

- A monster table with a fixed capacity, a state, a target, health, and the tile it came from, and with rows that come and go, as the animals' table has. The monster's draw comes from the seed, the night, and its row.
- A spatial grid that both sides read. The animals' grid of villagers is the pattern. A shambler finds the nearest villager in the open, and a levied man finds the nearest shambler.
- A cause of death that is not a need, and health that falls and heals.
- A villager who leaves its job and comes back to it, with its place held. Stage 8's standing core and squads build on the same leave.
- A per-building switch, as the places are, that later stages reuse for other orders to buildings.
- A news line that stops the clock's speed. Stage 9's forecast uses the same drop.
- The benchmark exercises the stage. Its spring, winter, and harvest runs keep today's 3000 monsters that walk to the camp and come back in at the edge, without end and without attacks, so those runs stay comparable with `main` and keep their load in every measured tick. A new night run starts at the dusk of a winter day on the 512 map with 1500 villagers and 3000 shamblers under this stage's rules, which come out at that dusk in a ring that the bench's settlement holds, and a levy that is rung at the alarm. It measures from that dusk to 500 ticks after the dawn, so that monsters walk, attack, fight, turn back, and die in the measured ticks. Each pull request reports the largest tick at that dusk and at that dawn, and how the other runs changed against `main`.

## Pull requests

The five run one after another. Every pull request that touches the simulation reports the benchmark output. Every pull request ends in something the owner can try in the running game, named under "Play it".

### 7.1 Strays come out at night and turn back at dawn

- **Behavior.** On the nights above, a shambler comes out of the wild at dusk and walks toward the camp. At the alarm the news says it comes and the clock drops to 1×. At dawn it turns back, weakens, and dies. It attacks nobody yet.
- **Also in this pull request.** The monster table and the draw of the nights, the shambler's look, the shambler's panel, the alarm, and the benchmark's monsters and night run.
- **Play it.** Start a game on seed 7, run at 8× to the first night with a stray, which this pull request names, watch the stray walk in, read the alarm, and watch it turn back and fall at dawn.
- **Proof.** A clip of a night from dusk to the stray's death after dawn, the news line, the nights with a stray in the first year on seed 7, and the benchmark output.
- **Worker.** Claude Code on the default model.

### 7.2 Strays attack those without shelter

- **Behavior.** A shambler attacks a villager outside a house. The camp wakes and its adults fight with fists, and the young walk away. A villager at 0 health dies, and the news names it. A wounded villager heals at dawn. A villager inside a house is safe.
- **Also in this pull request.** Health and the new cause of death, the shared grid, the settler's health row, and the news line.
- **Play it.** Start a game with a household that has no house, run to a night with a stray, and watch the camp fight it.
- **Proof.** A clip of a stray at the camp, a screenshot of a wounded settler's panel, the same night with and without a house for the household, the deaths and wounds in the first year on seed 7, and the benchmark output.
- **Worker.** Claude Code on the default model.

### 7.3 Make wooden spears

- **Behavior.** The player orders a spearmaker's hut. Its worker makes spears from logs and the hut fills to 12.
- **Also in this pull request.** The spear as a good, the tool, the hut's panel and its idle reasons, and the Stockpiles row.
- **Play it.** Chop logs, order a spearmaker's hut, and watch its count rise.
- **Proof.** A clip of spears being made, the hut's panel, the toolbar at 960 by 540, and the benchmark output.
- **Worker.** Claude Code on the default model.

### 7.4 Ring the bell

- **Behavior.** The player rings the bell. The eligible men fetch spears, gather at the camp, fight the shamblers that come within its ground, and stay through the night. The player dismisses the levy and the men go back to their jobs. An exempt building keeps its men.
- **Also in this pull request.** The bell's control and key, the exemption switch, the held places, the camp's stocking for the levy, the spear on the ground after a death and its carrying back to a hut, the levy's readings in the panels, and the levy in the benchmark's night run.
- **Play it.** Build a spearmaker's hut, exempt the farm, ring the bell at the alarm, watch the levy kill the stray, and dismiss it at dawn.
- **Proof.** A clip of a levy that gathers and kills a stray, the panels of a levied man and of an exempt building, the bell at 960 by 540, the work lost in a day with the levy standing, and the benchmark output.
- **Worker.** Claude Code on the default model.

### 7.5 Measure two years with strays

- **Behavior.** Scripts only. They run the first two years on seed 7 with the first-year orders of stage 6 and the farm rule of #67, and report each night with a stray: where it came out, whom it attacked, and who died.
- **Also in this pull request.** The same years three ways: with no levy, with the bell rung at each alarm and dismissed at dawn, and with that and a spearmaker's hut ordered in the first autumn. For each way: deaths by cause, wounds, the levy's hours away from work, and the spears made. The rule of each way is stated in full and held in the script's code.
- **Play it.** Read the tables.
- **Proof.** The tables, and the commands that print them.
- **Worker.** Claude Code on the default model.

## How the owner plays it

The owner plays the stages once stage 10 is built. In the checkout of `main`:

1. `git pull`
2. `git -C game-assets pull`
3. `bun install`, then `bun run dev`, and open the address it prints.

At 8× a day takes 38 seconds, and a game starts at 08:00 on day 1. The first stray can come out at the dusk of day 4, about 2 minutes 10 seconds into a game.

## What the stage decides

- Whether a stray is a threat only to those without a house, and how many die of strays in the first two years on seed 7. 7.2 and 7.5 measure it.
- Whether fists are enough at a camp of 8, and when spears are needed. The estimate above says six fighting adults keep everyone alive, and three do not.
- What the levy costs in lost work, against what it saves. 7.4 and 7.5 measure it.
- Whether a stray at dusk 30 to 40 tiles away, at 0.5 tiles a second, is seen in time to ring the bell. 7.1 reports when the alarm sounds against when the stray reaches the camp.
- Whether the numbers of health and blows give a fight that a player can follow at 1×.
- Whether the drop to 1× at the alarm is right on every night with a stray.
- The tick time with fighting, against the 4 ms limit, and the largest tick at the dusk the shamblers come out and at the dawn they turn back.
- The design says that squads and formations exist from the first combat build, and its milestone puts them in stage 8. The orchestrator follows the milestone, because the owner asked for the stages as the milestone lists them: this stage's levy fights as one group on one ground, and stage 8 brings the squads. The owner can overrule that order at any time.

## What the stage leaves out

- Squads, formations, the standing core, guards on duty at night, the palisade, and gates, which are stage 8.
- Nests, fog of war, scouting, the forecast, and the first assault, which are stage 9.
- Raids, watchtowers, and hunters as archers, which are stage 10.
- A shambler that breaks a door, a wall, or a building, or burns a barn.
- Runners, brutes, and every other monster type.
- Wounds that slow or last, health beyond the number, and disease.
- A per-person levy override and partial call-up levels.
- Iron, and every weapon but the wooden spear.
- Saving and loading.
- Any tuning of the look.
