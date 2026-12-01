# Stage 7 demo: the first threat

The five pull requests of stage 7 are merged, with the measurement of two years that closes it. A stray is a monster that comes out of the wild at dusk on some nights, and in this stage every stray is a shambler, a slow monster of 15 health. On the nights the seed draws from the night of day 4, a shambler comes out 30 to 40 tiles from the camp and walks toward it at 0.5 tiles a second. The first time in a night that it comes within 20 tiles of a settler or a building, the alarm sounds: the news says that a shambler comes and from which side, and the clock drops to 1× if it runs faster. A shambler attacks the nearest villager outside a house within 8 tiles. A villager has 10 health, a villager at 0 dies `killed by a shambler`, and the news names the dead. A villager inside a house is out of reach. When a shambler attacks at the camp, the camp wakes, its adults fight it with fists, and its children walk away. A wounded villager heals 2 at each dawn. At dawn a shambler turns back and loses 1 health every 30 ticks of daylight, so one at full health falls 450 ticks after the dawn. A tick is the sim's step, 10 a second at 1× and 80 at 8× (`docs/design/stage-1-foundation.md`), and at 8× a game day takes 38 s (#76). A player can now order a spearmaker's hut with the `Spears` tool, key J, and its worker makes 1 spear from each log, up to 12. A player can ring the bell, key V, which calls the levy: every living man aged 16 or more whose workplace is not exempt, and every such man with no workplace. An exemption is a switch in a workplace's panel that keeps its men out of the levy. A levied man fetches a spear if a hut holds one, gathers at the camp, fights any shambler within 15 tiles of the camp's center, the levy's ground, and stays out through the night. The same control dismisses the levy, and each man goes back to the place he kept. The brief is `docs/design/stage-7-first-threat.md`.

The stage's main result is that, with stage 6's orders, the houses keep everyone safe and the bell only loses men. #77 played seed 7's first two years with the first-year orders of stage 6, which `scripts/settlement-years.ts` gives in year 1 from #45's plan: four houses on the places nearest the camp at the start, and a woodshed once no building site lacks a log. From year 2 its games follow #53's ordering rule `settle`, which orders houses, huts, and barns as the settlement needs them, described in `docs/design/stage-5-demo.md`, and #67's farm rule, which orders farms and marks 3 field tiles for each living settler, described in `docs/design/stage-6-demo.md`. With no levy, 14 nights in two years bring a stray, nobody is attacked on any of them, and nobody dies of a stray, because every household sleeps in its house. The settlement ends year 1 with 10 living and year 2 with 16. With the bell rung at each alarm and dismissed at the next dawn, and no spearmaker's hut, the levy is the 4 men, who fight with fists. 4 men are killed by shamblers in year 1, every one of them levied, and the levy kills 2 shamblers and saves nobody, because nobody else was in danger. The settlement ends year 2 with 4 living. With a hut ordered on the first morning of autumn, the hut stands on day 8, after the first night the bell is rung, and makes 1 spear in year 1, which no levied man ever held. That way loses 3 men to shamblers and 3 settlers to the cold in year 1 and ends year 2 with 3 living. Without the hut's exemption and its own trees, the same way dies out on day 12 of year 2. (#77) These are the runs of one seed.

Every clip below was captured by the verification skill from a production build in headless Chromium, which draws on the CPU, so the clips are choppy and their frame rate says nothing about real hardware. Every clip and screenshot comes from a pylon on rj-firebat with 6 CPUs and 7 GiB, as each body gives it. (#73, #74, #75, #76) Each clip shows the game at its own pull request's commit, so an early clip lacks rows that later pull requests added.

The clips and screenshots below are the stage's demo set, on the `pr-media` branch under `stage-7/`. The media in the stage's pull requests is pruned from `pr-media` when the stage closes. The demo set is 9 files and 14.93 MB (14,931,983 bytes, the sum of `stat -c %s` over the files): four clips, one for each of #73, #74, #75 and #76, and five screenshots. Every file is copied unchanged from its pull request's folder, and none was re-encoded. Each file's name starts with its pull request's number, as in `stage-5/` and `stage-6/`. The four clips alone are 14,619,999 bytes, so the set has room for few screenshots. #73's clip is the largest file, 6,764,785 bytes, and is in the set whole. The set leaves out the other files of these pull requests, which the last section of this page lists.

## The owner's decisions during the stage

- **The look stays frozen.** On 2026-11-15 the owner decided that the look is frozen until the mechanics can be playtested. It still holds, so the shambler, the spearmaker's hut, its spears, and the bell are plain shapes and colors built in code.
- **Stage 6 is closed.** On 2026-11-27 the owner accepted the stage 6 summary (#69) and #68, and stage 6's pull request media was pruned from `pr-media`. The owner also accepted the four process changes the orchestrator proposed on 2026-11-26, which #70 built.
- **The rest of the milestone, then the playtest.** On 2026-11-30 the owner decided that the rest of the first milestone, stages 7 to 10, is built to its spec, and that the owner then plays it. The decisions that stage 6's summary left open wait for that playtest, and until then everything stays as built.
- **The stage 7 brief is accepted, and the orchestrator accepts what follows.** On 2026-11-30 the owner accepted the stage 7 brief as written (#71). The orchestrator accepts and merges the briefs and the demo summaries of stages 7 to 10, and orders the media prune at each stage's close (#72). A change to a decision in `docs/design.md` still waits for the owner.

The owner made no decision while #73 to #77 were built. The calls made in that time are the orchestrator's and the workers', and they are under "Choices made along the way".

## The pull requests

### The brief (#71)

#71 added the stage brief, `docs/design/stage-7-first-threat.md`. It states the rules and numbers of a stray shambler, of health and blows, of spears, of the levy bell with exemptions, and of the alarm, and marks every new number as a proposal. It names the structure the stage sets up for stages 8 and 9: a monster table with states and health, a grid that both sides read, a held job during the levy, a per-building switch, and a benchmark night run. It keeps squads and formations in stage 8, as the milestone lists them, although `docs/design.md` also says they exist from the first combat build, and it names that as the orchestrator's reading. A reviewer on `openai-codex/gpt-6.1-sol` read it in two rounds, and the orchestrator accepted all ten findings of the first and the one of the second. The orchestrator wrote it on `claude-opus-5-5` on the owner's machine. (#71)

### 7.1 Strays come out at night and turn back at dawn (#73)

The monster table now has 3,000 rows, each with a state, a position, health, the tile it came out on, and a trail of up to 96 tiles for the walk back. The benchmark's 3,000 monsters, which walk to the camp and in again from the edge without end, are one state of the same table, so the benchmark's spring, winter, and harvest runs keep their load and print the same counts as before. Each night draws its strays on its own stream from the seed, so no other draw moves: none before the night of day 4, then 1 night in 3 in spring, 1 in 2 in summer, every night in autumn and winter, and a second stray on 1 winter night in 3. A stray comes out on a tile 30 to 40 tiles from the camp with a walk to it and no settler or building within 20 tiles. A shambler is the old deep red cone, 1.45 m, with a pale head on its tip. A click selects it, and its panel reads `Doing` `Walking to the settlement` or `Turning back` and `Health 15 of 15`. The alarm's news line reads as `Day 7, 22:03. A shambler comes from the south.`, and it takes the place of the oldest line when 4 already show. In this pull request a shambler attacks nobody. (#73)

The clip is the `strays` scenario's night of day 7 on `?seed=7&food=1000`, from 19:00 on day 7, early autumn, to 08:20 on day 8, mid autumn, with the Stockpiles, the winter readiness and the clock panels and the news in every frame. The clock reads 8× in every running frame, and four stops are paused: 19:13, 01:30 and 04:49 on day 8, and 07:00. #73 says that the scenario presses the speed key again after the alarm drops it to 1×. (#73) At 19:13 the shambler's panel opens on a ring below the camp, `Walking to the settlement` and `Health 15 of 15`. The ring moves up toward the camp. At 22:00 the news is empty, and at 22:04 it reads `Day 7, 22:03. A shambler comes from the south.` At 01:27 and 01:30 the ring stands beside the camp's fire, still `Walking to the settlement`. At 04:49 the panel reads `Turning back` and `15 of 15`, and the ring walks back down the map. At 07:00 it reads `6 of 15`, and at 08:20, the last frame, `1 of 15`, with the news line gone. #73 says the shambler falls at 08:24, 23 tiles south of the camp, so the clip ends before its fall. (#73)

![The night of day 7: the shambler comes out, the alarm at 22:03, it stands by the fire, turns back at dawn, and weakens to 1 of 15](https://raw.githubusercontent.com/ramtinJ95/survive-n-conquest/pr-media/stage-7/pr-73-strays-night.gif)

The set holds no screenshot of #73, because the clip shows the panel, the alarm line, and the shambler weakened in daylight. #73's four screenshots are listed in the last section.

### 7.2 Strays attack those without shelter (#74)

Each villager now has health, the time of its last blow, and the shambler it fights, and a death by a shambler goes through the same path as a death by hunger or cold. A shambler takes the nearest villager outside a house within 8 tiles, keeps it while it lives and stays outside and in sight, and strikes 2 health every 20 ticks within 1 tile. Fists strike 1 every 30 ticks within 1 tile. A fighter strikes at once when a target comes within reach and then each interval, and every blow of a tick lands before anyone it kills dies. The camp wakes while an attacking shambler stands within 4 tiles of its center. Its adults of 16 or more read `Fighting a shambler`, and its younger ones read `Keeping away from a shambler` and walk to the far edge of the camp's disc. A villager on a walk keeps walking and takes a blow as it passes. A settler's panel gains a `Health` row while it is wounded, as `4 of 10, wounded`, a dead one reads `Killed by a shambler at 27`, and the news reads `Jorrin was killed by a shambler.` The selection panel is 320 px wide, up from 300, so that a wounded settler's panel fits at 960 by 540. One grid of villagers and one of shamblers, in cells of 8 tiles, serve the shambler's search, the camp's fighters, the animals, and the alarm. (#74)

The clip is the `attacks` page, `?seed=7&food=1000&settlers=m30,w28,w9,m7;m26,w25;m24,w23;m22,w21`, from 00:40 to 01:30 on day 8, mid autumn. The clock runs at 1× from 00:40 to 01:19 with four paused stops, at 00:51, 00:52, 01:10, and 01:15, at 8× from 01:20, and is paused in the last frame at 01:30. At 00:40 the red cone stands below the camp, where the settlers stand round the fire between the tents, and the news reads `Day 7, 22:03. A shambler comes from the south.` At 00:51 Jorrin's panel opens, `Man, 26`, `Jorrin and Fenna`, `Resting at the camp`. At 00:52 it reads `Fighting a shambler`, and the shambler's panel in the next frame reads `Attacking a settler` and `15 of 15`. Jorrin's `Health` row appears at 00:56 with `8 of 10, wounded`, reads `6 of 10, wounded` from 01:04 to 01:13, and `4 of 10, wounded` at 01:15. At 01:15 the shambler's panel reads `3 of 15` and then `1 of 15`, and at 01:17 `1 of 15` beside the camp. From 01:18 no panel is open, and from 01:19 no shambler is drawn, while the settlers stand round the fire. #74 gives the clip as 00:40 to 01:20 at 1×, and Jorrin at 8 and then 6 of 10. (#74) The children are too small at this zoom to see them walk away, and the scenario checks in `src/sim` that both stand on the far edge of the camp's disc. (#74)

![A stray at the camp: the camp wakes, the adults fight with fists, Jorrin falls to 4 of 10, and the shambler falls](https://raw.githubusercontent.com/ramtinJ95/survive-n-conquest/pr-media/stage-7/pr-74-attacks-night.gif)

The first screenshot is the night after, at 01:01 on day 9, late autumn. Jorrin's panel reads `Killed by a shambler at 27`, `Man, 27`, and `Household Fenna, 1 died`, with no `Health` row. The news reads `Day 8, 21:49. A shambler comes from the south.` and `Day 9, 01:00. Jorrin was killed by a shambler.` The second is the `strays` page, whose 53 orders on day 1 put every household in a house before the dusk of day 7. At 01:00 on day 8 the winter readiness panel reads `Households in a house 4 of 4`, the red cone stands at the top of the camp between the houses, nobody stands at the fire, and the news reads `Day 7, 21:11. A shambler comes from the north west.` The two pages have different settlers, so the pair shows the rule, not one household with and without its house. (#74)

| Killed, day 9 01:01 | Everyone housed, day 8 01:00 |
| --- | --- |
| ![Jorrin killed by a shambler, and the news names him](https://raw.githubusercontent.com/ramtinJ95/survive-n-conquest/pr-media/stage-7/pr-74-attacks-news-death.webp) | ![Four houses round an empty camp, and the stray by the fire](https://raw.githubusercontent.com/ramtinJ95/survive-n-conquest/pr-media/stage-7/pr-74-strays-housed-night.webp) |

### 7.3 Make wooden spears (#75)

The spearmaker's hut is one row in the table of buildings: 2 by 2 tiles, 6 logs, 200 ticks of building work, 1 place, a reach of 30 tiles, and 1 log to 1 spear in 150 ticks, up to 12. The workshop code the woodshed and the tailor's hut use runs it unchanged, with its places, its idle reasons, and its news at dusk. A spear is a stored good that keeps, and in this pull request it lies only in a hut. The tool is `Spearmaker's hut`, button `Spears`, key J, after the tailor's hut, so the toolbar has 13 tools. The hut's panel reads `Spearmaker`, `Places`, `Spears n of 12`, and `Doing`, with reasons such as `Idle, the spearmaker's hut is full` and `Idle, no log in a stockpile within 30 tiles of the spearmaker's hut`. The Stockpiles panel gains `Spears in huts`, and on a page 560 px tall or less its rows are set closer, so that it ends above the tallest selection panel. The hut is a stand-in of red ochre walls under a steep grey gable roof, with a rack of four spears on its front. Nobody takes a spear yet. (#75)

The clip is the `spears` scenario on day 1, early spring, from 11:40 to 18:29, with the hut's panel and the Stockpiles panel open. It is decimated to at most 60 frames, so many frames are paused stops. At 11:40 the panel reads `Spearmaker Elsi`, `Places 1 of 1`, `Spears 0 of 12`, and `Walking to a stockpile for a log`, the Stockpiles panel reads `Logs 4` and `Spears in huts 0`, and the news reads `Day 1, 11:31. Elsi became a spearma…`, cut off at the frame's edge. From 11:54 she carries a log to the hut, and from 12:10 her `Doing` reads `Making a spear`. `Spears` reads `0 of 12` through 13:15, `1 of 12` from 13:21, when `Doing` reads `Looking for a log`, `2 of 12` from 15:09, and `3 of 12` from 16:53 to the last frame at 18:29, which reads `Making a spear`, with `Logs 0` and `Spears in huts 3`. #75 gives the clip as 11:35 to 18:35, with the count rising from 0 to 4. (#75) The first screenshot below, at 18:35, reads 4.

![Elsi carries logs to the hut and the count of spears rises from 0 to 3](https://raw.githubusercontent.com/ramtinJ95/survive-n-conquest/pr-media/stage-7/pr-75-spears-made.gif)

The first screenshot is the page at 960 by 540, paused at 18:35 on day 1, with the `Stockpile` tool picked so that the status line `Drag over open ground to make a stockpile zone.` shows. The toolbar's 13 tools run from `Chop` to `Cancel`, with `Spears J` between `Tailor` and `Field`. The hut's panel reads `Spears 4 of 12` and `Idle, no log in a stockpile within 30 tiles of the spearmaker's hut`, and the Stockpiles panel `Logs 0` and `Spears in huts 4`. The second is 07:35 on day 3, late spring: `Spears 12 of 12`, `Idle, the spearmaker's hut is full`, `Logs 4`, and `Spears in huts 12`.

| The toolbar and no log, day 1 18:35 | Full, day 3 07:35 |
| --- | --- |
| ![The toolbar of 13 tools at 960 by 540, and the hut idle with 4 spears](https://raw.githubusercontent.com/ramtinJ95/survive-n-conquest/pr-media/stage-7/pr-75-spears-960x540.webp) | ![The hut full at 12 of 12](https://raw.githubusercontent.com/ramtinJ95/survive-n-conquest/pr-media/stage-7/pr-75-spears-full.webp) |

### 7.4 Ring the bell (#76)

A villager has a leave, `None` or `Levy`, and a levied man keeps his workplace while he is away, so nobody moves into his place and his share of the work is not done. Each tick while the levy stands, the sim calls every eligible man not yet levied and releases every levied man no longer eligible, so a man who turns 16 is called at once and a building exempted during the levy gets its men back. At the bell each man ends his task, puts down what he carries, walks to the nearest hut holding a spear nobody spoke for, and takes it, or goes without. Then he walks to the camp. A spear strikes 3 health every 15 ticks within 1.5 tiles, and a man keeps it until he dies, when it lies on the ground and a settler without a job carries it back to the nearest hut with room. A levied man fights the nearest shambler within the 15 tiles of the levy's ground, walks round a building or rock in his way, and never chases beyond it. He eats and is judged for the night at the camp, and the camp is stocked for the levied men who live in a house. A man already judged at his house that night keeps that judgement. Each workplace panel has a `Levy` row after `Places`, reading `Called by the bell`, `<n> levied`, or `Exempt`, beside a switch. The bell is a button at the bottom of the page, left of the toolbar, reading `Bell`, and `Dismiss` while the levy stands. A settler's `Doing` reads `Levied, walking to fetch a spear`, `Levied, walking to the camp`, `Levied, standing at the camp`, or `Levied, fighting a shambler`, and the Stockpiles panel gains `Levied men` while the levy stands. The news reads `The bell rang, 3 men called to the camp.` and `The levy is dismissed.` A held spear is not drawn. (#76)

The clip is the `levy` scenario from 22:27 on day 7, early autumn, to 00:15 on day 8, mid autumn. Its frame is cropped, so the Stockpiles panel shows its numbers without their labels and a settler's panel shows its readings without its row names. The first frames, paused at 22:27 at 1×, show the farm's panel, `Merek and Ysa` and `2 of 2`, and then the hut's panel, `Ulvar` and `1 of 1`. A few frames at 22:27 and 00:10 show the page drawn at another size, and one of them is mostly white. From 22:30 the clock runs at 8×. From 22:51 the panel of a `Man, 25` reads `Levied, walking to fetch a spear` and carries `Nothing`. From 23:01 it reads `Levied, walking to the camp` and carries `A spear`, at 23:30 and 23:33 `Levied, standing at the camp`, and from 23:35 to 00:10 `Levied, fighting a shambler`, with the household `Dorran and Nella` in its last frames. The eighth number of the Stockpiles panel, which the screenshot below shows to be `Spears in huts`, reads 8 to 22:55, 7 at 22:58, 6 at 23:01, and 5 from 23:03 to the end. From 23:40 a ring follows a man to the right of the camp in the frame, with two more men walking out beside him. At 00:12 and 00:14 the three men stand beside a dark cone with the ring at its foot, and at 00:15, the last frame, the cone and the ring are gone and the three men stand there. #76 says the levy kills the stray at 00:14 on day 8, about 12 tiles south of the camp. (#76)

![The levy fetches spears, gathers at the camp, and kills the stray](https://raw.githubusercontent.com/ramtinJ95/survive-n-conquest/pr-media/stage-7/pr-76-levy-night.gif)

The screenshot is the exempt farm at 22:27 on day 7, paused at 1×, after the bell. Its panel reads `Farmers Merek and Ysa`, `Places 2 of 2`, `Levy Exempt` beside the switch `Call`, `Doing Resting at the camp`, `Fields 12 ripe, 12 cut`, and `This year 48 food cut, 0 tiles lost`. The bell at the bottom reads `Dismiss V`. The Stockpiles panel reads `Spears in huts 8` and `Levied men 3`. The news reads `Day 7, 19:11. Ulvar made no spears: no log in reach.`, `Day 7, 22:26. A shambler comes from the south.`, and `Day 7, 22:27. The bell rang, 3 men called to the camp.` #76 says that Merek, the farm's man, is not levied. (#76)

![The exempt farm, the bell reading Dismiss, and the news of the bell](https://raw.githubusercontent.com/ramtinJ95/survive-n-conquest/pr-media/stage-7/pr-76-levy-exempt-farm.webp)

### 7.5 Measure two years with strays (#77)

`bun scripts/strays-year.ts --levy` now plays seed 7's first two years four ways, with the first-year orders of stage 6 and #67's farm rule from year 2, and prints the rule of each way in full, every night with a stray, and each year's deaths, wounds, levy hours, and spears. The tables are under "What the stage measured". #76's one-year replays of a day with the levy standing are removed, because they answered 7.4's question and would replay up to 24 runs over two years. Nothing under `src/`, the harness, or what the build reads changed, so #77 ran no scenario and no benchmark. It has no clip, and its proof is its tables. (#77)

For this summary, `bun scripts/strays-year.ts --levy` was run at `fc017dd`, the merge of #77, in a pylon on infra-testbench. Its output matches the full output #77 prints, line for line, apart from blank lines (`diff` against the body's details block). It took 27.240 s of wall time there, by `time`, against #77's 8.6 s on rj-firebat. `bun scripts/strays-year.ts`, `bun scripts/strays-year.ts --food 1000`, `bun scripts/strays-year.ts --food 1000 --house`, `bun scripts/camp-fight.ts`, and `bun scripts/spears-year.ts` were run at the same commit, and the rows of #74's and #75's tables that they cover match them.

## Between the stages

### Run only the scenarios a change can reach (#70)

#70, `chore: run only the scenarios a change can reach`, wrote the four process changes the owner accepted on 2026-11-27 into `CLAUDE.md` and the verification skill. Every later pull request inherits them. A pull request runs only the scenarios its change can reach: the scenario it adds, the scenarios that SKILL.md's new table names for the files it touches, and always `readiness` and `selecting`, and its body lists what ran, what was left out, and why. A pull request that changes nothing under `src/`, in the harness, or in what the build reads runs no scenario. A stage runs one full sweep of every scenario before its demo summary, split into as many parts as rj-firebat has room for, three where it can, each in its own pylon on rj-firebat with 6 CPUs, all at once. A worker waits in the foreground for every long step, because Nexus pauses an idle pylon and a run in the background dies with it. The orchestrator merges a pull request as soon as the three gates hold, which are the automated checks, the reviewer's findings resolved, and the orchestrator's check of the media against the goal, and waits for nothing more, such as a full sweep. SKILL.md's "Speed" gained stage 6's sweep, 38 scenarios in 5 h 05 min 31 s, and a three-part split of 1 h 42 min 09 s, 1 h 42 min 05 s, and 1 h 41 min 17 s. (#70)

### Let the orchestrator accept the briefs and summaries of stages 7 to 10 (#72)

#72, `docs: let the orchestrator accept the briefs and summaries of stages 7 to 10`, changed `CLAUDE.md` only, with 5 lines added and 3 removed. It records the owner's permission of 2026-11-30: the orchestrator accepts and merges the briefs and the demo summaries of stages 7 to 10 and orders the `pr-media` rewrite at each of those stages' close. A change to a decision in `docs/design.md` still waits for the owner. (#72)

## What the stage measured

Every number below is taken from the pull request named beside it, except where a command is named. The commands run for this summary are the six script runs named under 7.5, and the size, hash, and frame checks of the media.

### The first year's strays on seed 7 (#73)

`bun scripts/strays-year.ts` plays the first-year orders of stage 6 and #67's farm rule. 6 of the 9 nights from day 4 bring a stray, and the year ends with 10 living. Days 4 to 6 are summer, and each drew none at 1 in 2. (#73)

| night | came out | side, distance | alarm | reached the camp | turned back | fell | alarm to arrival at 1× |
| --- | --- | --- | --- | --- | --- | --- | --- |
| day 7, autumn | 19:12 | north west, 34.9 | 20:54 | 01:25 | 04:48 | 08:24 | 57 s |
| day 8, autumn | 19:12 | north west, 39.4 | 21:31 | 02:02 | 04:48 | 08:24 | 57 s |
| day 9, autumn | 19:12 | north east, 40.0 | 20:46 | 01:44 | 06:36 | 10:12 | 62 s |
| day 10, winter | 17:24 | south west, 36.1 | 19:38 | 23:44 | 06:36 | 10:12 | 51 s |
| day 11, winter | 17:24 | south west, 34.7 | 19:51 | 23:57 | 06:36 | 10:12 | 51 s |
| day 12, winter | 17:24 | west, 37.4 | 19:39 | 23:39 | in year 2 | in year 2 | 50 s |

**The alarm's warning.** At 1× the alarm comes 50 to 62 seconds before the stray reaches the camp, which is 4.0 to 5.0 game hours, in which a settler walks 75 to 93 tiles. #73 judged that time enough and proposed no change. Its caveat is that the alarm measures 20 tiles from any settler or building, so it sounds earlier as the settlement spreads. (#73) #77 later measured both years. (#77)

**A new game with no orders.** Its settlers starve at the dusk of day 6, before seed 7's first stray, so #73's "Play it" opens with `food=1000`. (#73)

### Fists, and the game with no orders (#74)

**With stage 6's orders**, every household has a house before the first stray on day 7, all six strays walk to an empty camp and attack nobody, and the year ends with 0 deaths and 10 living, tick for tick as before. (#74)

**With no orders and 1000 food at the camp**, all four households sleep at the camp every night. (#74)

| night | attacked | the stray | wounded at dawn, before healing | deaths |
| --- | --- | --- | --- | --- |
| day 7 | Dorran, 25, at his spot | killed by fists at 01:18 on day 8 | Dorran at 4 | none |
| day 8 | Dorran, 26, at his spot, then Merek, 29, while fighting | killed by fists at 01:04 on day 9 | nobody | Dorran, at 01:00 |
| day 9 | Jorrin, 30 | killed by fists at 01:33 on day 10 | Jorrin at 2 | none |
| day 10 | Ulvar, 26 | killed by fists at 23:09 | Ulvar at 2, Jorrin at 4 | none |
| day 11 | Jorrin, 31, then Fenna, 31, while fighting | killed by fists at 23:23 | Ulvar at 4, Fenna at 8 | Jorrin, at 23:11 |
| day 12 | nobody, the settlers froze at dusk | still out at the end | nobody | 6 froze, 17:34 to 17:58 |

Without strays the same game loses 8 to the cold and dies out at the dusk of day 12. With them it loses 6 to the cold and 2 to shamblers, 4 settlers are wounded at least once, fists kill 5 shamblers, and it dies out at the dusk of day 12 too. (#74)

**The same night with and without a house.** A house ordered at 08:00 on day 2 goes to household 0, Merek and Elsi, who move in at 13:04 on day 3. On the night of day 8 the stray still kills Dorran at his spot, at 00:50 against 01:00, and turns to Ysa instead of Merek. Ysa ends the night wounded at 6, and the stray dies to fists at 01:19 against 01:04, with 2 fighters fewer. The house also moves draws before that night, so Dorran starts it at 4 health, not 6, and dies one blow sooner. (#74)

**The camp's fight with fists.** `bun scripts/camp-fight.ts` sets one shambler walking into a camp of sleepers on open grass at night. Ticks count from its first blow. (#74)

| adults | measured | the brief's estimate |
| --- | --- | --- |
| 8 | the shambler dies at 48; the one attacked takes 6, left with 4 | none |
| 6 | the shambler dies at 65; the one attacked left with 2 | dies at 60; the one attacked left with 2 |
| 3 | the first attacked dies at 80; the shambler at 168; the second attacked takes 8 | 80; 150; 6 |
| 1 | the adult dies at 80; the shambler lives on, at 12 | none |

The estimate had every adult strike at tick 0. In the game the camp wakes 8 ticks before the first blow and the adults walk into reach, so their first blows fall at 0, 2, 5, 11, 18, and 20 for six adults. The brief's conclusion holds: six adults keep everyone alive and three lose one. (#74)

### Spears in the first year (#75)

`bun scripts/spears-year.ts` plays the first year on seed 7 with stage 6's orders three ways: as ordered; with a spearmaker's hut ordered at 08:00 on day 7, the first morning of autumn, by the camp's stockpile; and with that hut and the 9 trees nearest the camp marked for its 18 logs. The hut alone stands at 13:32 on day 8 and makes its first spear at 15:02 on day 8. With its trees it stands at 14:44 on day 8 and makes its first spear at 18:10. Neither is ever full. (#75)

| Dusk of day | Spears, hut | Spears, hut and trees | Firewood kept, no hut | hut | hut and trees | Living, no hut | hut | hut and trees |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 7 | 0 | 0 | 4 | 2 | 2 | 8 | 8 | 8 |
| 8 | 2 | 1 | 16 | 4 | 6 | 8 | 8 | 8 |
| 9 | 2 | 2 | 20 | 4 | 8 | 8 | 8 | 8 |
| 10 | 2 | 4 | 24 | 4 | 8 | 9 | 9 | 9 |
| 11 | 3 | 6 | 16 | 4 | 4 | 10 | 9 | 9 |
| 12 | 3 | 7 | 8 | 2 | 2 | 10 | 9 | 9 |

| Way | Logs the hut took | Spears at the end | Firewood made | Trees marked, still standing | Houses finished | Cold nights | Froze | Living at the end |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| As ordered, no hut | 0 | 0 | 24 | 0 | 4 | 0 | 0 | 10 |
| Hut by the camp's stockpile | 9 | 3 | 6 | 0 | 4 | 22 | 4 | 5 |
| Hut and its 9 trees | 13 | 7 | 8 | 6 | 4 | 21 | 5 | 4 |

The houses are 4 at every dusk in every way, because all are built by day 5, before the hut, so the hut takes nothing from them. Its site and its 3 spears take 9 logs, which in that year would have been split into firewood, 24 made against 6, and four settlers freeze. The 9 marked trees do not help, because nobody is free to fell 6 of them by the year's end. In the first autumn the hut competes with the woodshed for the same logs. (#75)

### The levy in the first year (#76)

`bun scripts/strays-year.ts --levy`, as #76 left it, played the first year three ways: as ordered; with a hut ordered at 08:00 on day 7 on the rule of `spears-year.ts`; and with that hut and the bell rung at each alarm and dismissed at the next dawn. In the first two ways nobody is attacked, because every household is in its house. With the hut and the bell: (#76)

| night | men called | spears held at the bell / at the dawn | killed by settlers | wounded | killed by a shambler |
| --- | --- | --- | --- | --- | --- |
| day 7 | 4 | 0 / 0 | 1, by Dorran, levied, with fists | Ulvar, Dorran | Ulvar |
| day 8 | 3 | 0 / 0 | 1, by Merek, levied, with fists | Dorran, Jorrin | Dorran, Jorrin |
| day 9 | 1 | 0 / 0 | 0 | Merek | Merek |
| days 10 to 12 | 0 | - | 0 | none | none |

| way | froze | killed by a shambler | wounded | shamblers killed | spears made | living at the end |
| --- | --- | --- | --- | --- | --- | --- |
| as ordered | 0 | 0 | 0 | 0 | 0 | 10 |
| the hut, no bell | 4 | 0 | 0 | 0 | 3 | 5 |
| the hut and the bell at each alarm | 2 | 4 | 4 | 2 | 0 | 2 |

**The work lost.** #76 played each day from the first dawn after the hut stands twice from the same state, once with the bell rung at its dawn and dismissed at the next. That levy, standing by day, lost 2,351 worker ticks of the settlers without a job, 1,790 at the forager's hut, and 986 at the lodge on day 9, and 2,141, 504 at the lodge, and 90 at the woodshed on day 10. As the stage plays the bell, at the alarm and dismissed at the dawn, the levy costs 0 worker ticks, because it stands only at night, and its 44.4 man-hours of the year are all at night. The men started work 19 to 24 minutes after the dawn against 29 to 38 without the bell, since they were already up at the camp. (#76)

**What the levy saves on seed 7.** Nothing, and it costs four men. The bell takes the men out of their houses to fight with fists, because the hut has no logs for spears, and a lone man with fists loses to a shambler. With the bell the hut took the 6 logs of its building and none for spears, and its spearmaker Jorrin is levied and then killed. (#76) #77's fourth way plays the same year again and gives the same numbers: 2 froze, 4 killed by shamblers, 4 wounded, 2 shamblers killed, 0 spears, 2 living, and 44.4 man-hours. (#77)

### Two years with strays, four ways (#77)

The four ways, as #77 holds them in `LEVY_WAYS`: (#77)

1. **No levy.** The bell is never rung, and no hut is ordered.
2. **The bell at each alarm.** The bell rings once the step of a night's alarm ends, and again before the step of the next dawn, which dismisses the levy. No hut, so the men fight with fists.
3. **The bell and spears.** As 2, and at 08:00 on day 7 of year 1 a hut is placed nearest the middle of the camp's stockpile, chop orders mark the 9 trees nearest the camp's center for its logs, and the hut is exempt from the levy from the first tick it stands. No other building is exempt.
4. **The bell and spears, no exemption, no chop orders.** As 3 without those two orders. Its spearmaker is levied, and its logs come off the stockpiles of the year's own chop orders. #77 added it because it changes the outcome.

**The two years, every way.** (#77)

| way | year | starved | froze | old age | killed by a shambler | settlers wounded | living at the year's end | levy's man-hours | by day | spears made | shamblers killed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| no levy | 1 | 0 | 0 | 0 | 0 | 0 | 10 | 0.0 | 0.0 | 0 | 0 |
| no levy | 2 | 0 | 0 | 0 | 0 | 0 | 16 | 0.0 | 0.0 | 0 | 0 |
| the bell at each alarm | 1 | 0 | 0 | 0 | 4 | 4 | 4 | 43.9 | 0.0 | 0 | 2 |
| the bell at each alarm | 2 | 0 | 0 | 0 | 0 | 0 | 4 | 0.0 | 0.0 | 0 | 0 |
| the bell and spears | 1 | 0 | 3 | 0 | 3 | 3 | 2 | 45.1 | 0.0 | 1 | 1 |
| the bell and spears | 2 | 0 | 0 | 0 | 0 | 0 | 3 | 0.0 | 0.0 | 0 | 0 |
| the bell and spears, no exemption, no chop orders | 1 | 0 | 2 | 0 | 4 | 4 | 2 | 44.4 | 0.0 | 0 | 2 |
| the bell and spears, no exemption, no chop orders | 2 | 0 | 2 | 0 | 0 | 0 | 0 | 0.0 | 0.0 | 0 | 0 |

**The nights of year 1 with the bell at each alarm, way 2.** #77 says that in ways 2 to 4 every man is dead by day 9 of year 1, so the bell calls 0 men from day 10 on. (#77) Its output shows that no man is left to call after the night of day 9, whose fights run past midnight into day 10. In way 3 Jorrin, levied on the first night, becomes the exempt spearmaker when the hut stands on day 8 and lives to the end of year 2. (#77)

| night | stray | alarm, bell | the levy | the stray on the levy's ground | attacked, to health | died | the fight | how the stray ended |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| day 7, autumn | north west, 34.9 tiles | 20:54, 20:55 | 4 men, 0 spears, all at the camp 21:20 | 22:56 | Ulvar to 0, Dorran to 8 | Ulvar | 21 blows, 6 by the shambler, 23:40 to 00:32, 11 s at 1× | killed at 00:32, 10.4 tiles from the center, by Dorran with fists |
| day 8, autumn | north, 38.3 tiles | 21:41, 21:41 | 3 men, 0 spears, all at the camp 22:06 | 23:26 | Jorrin to 0, Dorran to 0, Merek to 8 | Jorrin, Dorran | 26 blows, 11 by the shambler, 23:59 to 01:40, 21 s at 1× | killed at 01:40, 11.6 tiles from the center, by Merek with fists |
| day 9, autumn | south, 35.5 tiles | 21:01, 21:01 | 1 man, 0 spears, all at the camp 21:26 | 22:46 | Merek to 0 | Merek | 8 blows, 5 by the shambler, 23:26 to 00:05, 8 s at 1× | turned back at 06:36, fell at 09:28 |

Every man attacked in ways 2 to 4 was `fighting at the camp` on the tick before. In way 2 the levy's man-hours of year 1 fall 22.4 on men without a job, 18.0 on the forager's hut's, which #77 calls `hut 0`, and 3.4 on the lodge's. Year 2 has 0 settlers wounded in every way. (#77)

**Ways 3 and 4, the nights that matter.** In way 3 the stray of day 7 of year 1 comes from the south east, 39.7 tiles out, the alarm and the bell come at 19:12, and the 4 men stand at the camp at 20:26. Merek is killed and Ulvar falls to 6, and Dorran kills the stray with fists at 00:41. On day 8 the bell calls 2 men, Ulvar and Dorran, and both are killed; that stray turns back at 04:48 and falls at 06:14. The hut stood at 16:05 on day 8, exempt from that tick, with Jorrin as its spearmaker. It took 7 logs, 6 for its building and 1 for its only spear, and 2 of the 7 came from the trees marked for it. Elsi, Nella, and Ysa froze on the night of day 12. Jorrin, Fenna, and their child Oda live at the end of year 2. In way 4 the same four men are killed on the same nights as in way 2, Ulvar on day 7, Dorran and Jorrin on day 8, and Merek on day 9, though the strays of days 8 and 9 come from other tiles. The hut, standing at 14:35 on day 8, took the 6 logs of its building and none for spears. Nella and Ysa froze on day 12 of year 1, Fenna and Elsi on day 12 of year 2, and nobody lives from 17:38 on that day. (#77)

**Where #75 and #77 differ.** The same hut, ordered at the same minute, stands at 13:32 on day 8 by the camp's stockpile and at 14:44 with its 9 trees in #75, which rings no bell (#75), and at 14:35 in #77's fourth way and 16:05 in its third (#77). Way 3's first stray also comes out on another tile, south east and 39.7 tiles out, and its alarm sounds at 19:12, where in the other three ways it comes out north west, 34.9 tiles out, and the alarm sounds at 20:54. #77 explains neither. This summary infers that the bell on the night of day 7, which ends each man's task and kills a man that night, changes day 8's building, and that way 3's chop orders at 08:00 on day 7 change the settlement before that dusk, which moves the tiles a stray may come out on.

**The no-levy nights.** Of the 14 nights with a stray in two years, nobody is attacked on any. On every one the clock drops to 1× at the alarm and leaves the player 88 to 143 s at 1× until the dawn. The warning is 50 to 68 s in year 2, against 50 to 62 s in year 1 (#73, #77), and #77 calls the two the same. (#77)

**#77's answers, in short.** A stray is a threat only to those outside a house. Fists are not enough for a levy of 4 men, which loses 1 or 2 of them each night. Spears are needed before the first night the bell rings, day 7, and a hut ordered that morning stands on day 8 and makes its first spear after that night's bell. The levy loses 0 units of work, because it stands only by night, and it saves nobody. With the bell at each alarm it costs every man and so year 2: 4 living against 16, and 2 food foraged in against 103, in way 2 against no levy. (#77)

**#77's throwaway runs, not committed.** With the shambler's health at 12 and at 10, the levy with fists still lost all 4 men by the end of year 1. With the hut ordered on day 4 of year 1, the first morning of summer, it made 0 spears and the settlement died of cold by the end of year 1. (#77)

### The tick time against the 4 ms limit

These are pylon numbers from `bun scripts/bench.ts`, with 1,500 villagers and 3,000 monsters on seed 7. The 4 ms limit is defined on the owner's machine, and no pull request of the stage measured there. Each pull request ran its base and its head alternately on the same node. The p99 is the 99th percentile of the tick time over a run's measured ticks. The table gives each run's p99 at the head, with the base's in brackets, in ms. #71, #72, and #77 ran no benchmark. (#71, #72, #77)

| Pull request | Node | Runs | Spring 256 | Spring 512 | Winter 256 | Winter 512 | Harvest 256 | Harvest 512 | Night 512 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 7.1 (#73), strays | rj-firebat | rounds 7 and 8 | 1.022, 1.001 (0.994, 1.004) | 1.321, 1.289 (1.329, 1.288) | 0.653, 0.650 (0.649, 0.644) | 0.712, 0.701 (0.703, 0.695) | 1.048, 1.051 (1.067, 1.045) | 1.101, 1.112 (1.093, 1.072) | 0.318, 0.307 (none) |
| 7.2 (#74), attacks | rj-firebat | each of 3 | 1.009, 1.026, 0.991 (1.059, 1.017, 1.033) | 1.304, 1.337, 1.280 (1.312, 1.274, 1.286) | 0.655, 0.658, 0.642 (0.675, 0.648, 0.673) | 0.694, 0.707, 0.694 (0.704, 0.685, 0.687) | 1.038, 1.072, 1.055 (1.074, 1.030, 1.039) | 1.083, 1.089, 1.084 (1.102, 1.073, 1.080) | 3.305, 3.288, 3.257 (0.314, 0.316, 0.327) |
| 7.3 (#75), spears | rj-firebat | each of 5 | 1.091, 1.081, 1.059, 1.065, 1.055 (1.001, 0.974, 1.017, 0.993, 1.006) | 1.416, 1.407, 1.364, 1.406, 1.389 (1.297, 1.338, 1.311, 1.302, 1.266) | 0.581, 0.555, 0.555, 0.574, 0.557 (0.650, 0.650, 0.645, 0.653, 0.656) | 0.806, 0.799, 0.789, 0.826, 0.790 (0.687, 0.693, 0.686, 0.689, 0.697) | 1.233, 1.245, 1.206, 1.234, 1.225 (1.047, 1.242, 1.050, 1.052, 1.063) | 1.225, 1.193, 1.203, 1.209, 1.219 (1.075, 1.389, 1.074, 1.072, 1.086) | 2.805, 2.928, 2.807, 2.915, 2.924 (3.292, 3.551, 3.287, 3.259, 3.277) |
| 7.4 (#76), levy | rj-firebat | each of 3 | 1.059, 1.073, 1.080 (1.061, 1.056, 1.050) | 1.405, 1.346, 1.413 (1.367, 1.372, 1.368) | 0.565, 0.554, 0.563 (0.563, 0.558, 0.552) | 0.800, 0.812, 0.815 (0.790, 0.813, 0.797) | 1.220, 1.215, 1.270 (1.215, 1.215, 1.234) | 1.207, 1.175, 1.210 (1.191, 1.193, 1.205) | 3.020, 3.032, 3.127 (2.893, 2.934, 3.054) |

Every p99 of every run passes. The highest at a head is 3.305 ms, #74's first night run. (#74) #73 gives its node's processor as an AMD Ryzen 7 255 with 6 cores, as #74 and #76 do. #75's first run overlapped its reviewer's test run, so it added runs 3 to 5 on a quiet machine. (#73, #74, #75, #76)

**The night run.** #73 added it. It warms up 28,175 ticks to the dusk of day 10, the first winter day, on the 512 map, and measures 2,150 ticks to 500 after the dawn. 3,000 shamblers come out at that dusk among 1,398 living settlers in #73 and #74, and 1,391 in #76, on the tiles of the 30 to 40 ring that the 20-tile rule leaves clear of the bench's settlement. (#73) From #76 it rings the bell at the alarm, which sounds in the dusk tick. (#76) Its p99 and its counts moved between the pull requests, for three reasons the bodies give:

- **#74 added the attacks.** The p99 rose from 0.314 to 0.327 ms to 3.257 to 3.305 ms. Up to about 1,300 shamblers lose their victim in one tick when it dies, and each searches the settlers at the camp again. 953 of the 1,398 settlers are attacked, 948 are killed, and fists kill 398 of the 3,000 shamblers. (#74)
- **#75's hut is a different settlement.** The bench places a spearmaker's hut by the camp, which takes 6 logs and the nearest free settler in the warm-up, so every later hire, carry, and build goes another way. The ring keeps 51 clear tiles instead of 63, 839 settlers are killed instead of 948, and the p99 falls with the fighting, to 2.805 to 2.928 ms. With `--no-spears` the head prints its base's counts and reads 3.177 ms. (#75) #75's base runs read 3.259 to 3.551 ms, against 3.257 to 3.305 ms at #74's head, on the same code; #75 does not explain the difference beyond its first run's overlap. (#74, #75)
- **#76 rang the bell.** 553 men are called, and the 12 who set out for the hut's 12 spears are all killed on the way, so no spear leaves the hut. With the levy 749 settlers are killed, against 839 at its base, and settlers kill 787 shamblers, against 653. Its base, #75's code run again, read 2.893 to 3.054 ms, and its head 3.020 to 3.127 ms. (#76)

**The largest ticks.** Only the p99 has a limit. A tick at 8× has 12.5 ms. (#74, #76)

- **At the dusk the shamblers come out.** The dusk tick read 6.360 and 6.230 ms in #73's two rounds, against 1.3 to 1.6 ms with `--night-strays 0`, because the ring's tiles are tested against every settler once. (#73) #74's grid cut it to 4.150 ms, against 6.369 ms at its base. (#74) In #76 it read 3.731 ms, and the bell's call 0.825 ms, or 1.693 ms with its step. (#76) #75 does not report the night run's largest ticks. (#75)
- **At the dawn they turn back.** The dawn tick read 13.814 and 13.421 ms in #73, the largest tick of the run, against 12.6 to 13.3 ms with no strays, so #73 measured it as the dawn's own steps, not the turn. (#73) In #74 the dawn's own tick read 4.418 ms and the largest of the 10 ticks after it 8.149 ms, the run's largest, which #74 timed as the villagers' moves just after the dawn. Its base read 13.182 ms, and the dawn fell because 948 fewer settlers live through it. (#74) In #76 the dawn tick and the largest of the 10 after it read 3.557 ms. (#76)
- **In the fighting.** #74's worst tick with a blow read 3.958 ms, at 00:43 on day 11, with 11 blows of fists and 274 settlers fighting. (#74) #76's read 4.229 ms, at 23:44 on day 10, with 632 shambler blows, 19 blows of settlers, 3 settlers killed, and 402 settlers fighting. It is the largest tick of #76's run and the largest fighting tick the stage reports, while that run's p99 is 3.127 ms. (#76)

**Allocation.** No test measures whether a tick allocates, and each pull request read its code and the heap. On an open map with 3,000 shamblers, 300 monster-only ticks moved the heap by +10 KB and 3,000 by −311 KB. (#73) The night run's heap grew 162 KB on a first run and 51 KB on a second, against −16 to +101 KB at the base, and #74 reads the first as warm-up of the death paths. (#74) A probe with the levy standing grew the heap 61, 23, and 2 KB over 200, 800, and 800 ticks, as the compiler warmed up, which #76 calls the JIT settling. (#76)

### Checks that moved in existing scenarios

No check was loosened in any pull request of the stage. These are the checks whose pages, readings, or fixtures moved.

- **Pages that gained `strays=off`.** It is a new page setting from #73, read only with `clock=paused`, that brings no stray on any night. `selecting`'s camp page gained it in #73: its check that a click on the firelit camp at the farthest zoom selects a settler failed, because the shambler beside the fire, 0.55 m wide against a settler's 0.23 m, took the click. (#73) `readiness` gained it in #74, because a stray now kills two of the settlers at the camp whom its winter checks count. `cold`, on `?seed=7&food=200`, gained it in #74, because the strays kill the camp's sleepers and its five checks of the camp's cold nights read nobody there. (#74)
- **A page that gained houses.** `strays` moved in #74 to a page with 53 orders on day 1, the opening orders of `firewood-year`, so that every household lives in a house before the stray of day 7. Its alarm stop moved from 22:04, `from the south`, to 21:12, `from the north west`. Its view-based checks moved to the view where the orders are given, its close-up click names the camp rather than the settlers, and its clip's cap went from 160 frames to 100, because the closer view made the clip 7.1 MB. It gained checks that nobody is attacked and that at 01:00 on day 8 the camp reads `Settlers here: 0`, with 8 of 8 inside and every health at 10. (#74)
- **The harness's `reach`.** It presses the speed key again when the alarm drops a running clock to 1×, so that a scenario past a night with a stray keeps its deadline. (#73)
- **`hunting`'s follow.** It aims 20 px further right, at (564, 270), because the 320 px panel covered Merek. (#74)
- **The toolbar's tools.** `firewood`, `clothing`, and `sowing` assert 13 tools in order, with `Spearmaker's hut` after `Tailor's hut`, where they asserted 12. (#75)
- **The Stockpiles panel's spacing.** On a page 560 px tall or less its rows were set at a line height of 1.25 in #75 and 1.15 in #76, so that `Spears in huts` and then `Levied men` fit above the tallest selection panel, which starts at y 231. The checks of `readiness` and `selecting` that caught the overlap are unchanged. (#75, #76)
- **`levy`'s draft.** Two checks that the clock panel keeps clear of the Stockpiles panel existed only while the bell sat in the clock panel, and were removed when it moved out. On that page the clock reads 214,12 532x41 against a Stockpiles panel 208 wide, a 6 px overlap that a 4-digit food total causes on `main` too. (#76)
- **`eating`.** One run of #75 failed its check that the orders place the hut site, which reads the label right after the click, and passed on a rerun and on `main`. (#75)

### The scenario runs

Under #70's rule each pull request ran only the scenarios its change can reach, one at a time against one `launch`, and named those it left out.

- **7.1 (#73)**, on rj-firebat: 16 scenarios at `4b391aa`, `strays` 16 of 16 and `selecting` 41 of 42 before its page moved, and six again at the head, `strays` 16 of 16 and `selecting` 42 of 42. It ran every scenario whose settlers live past the dusk of day 7, the first night with a stray, and left out 23 whose settlers die or whose last stop comes before it. (#73)
- **7.2 (#74)**, on rj-firebat: 20 scenarios, `attacks` 10 of 10 and `strays` 21 of 21, with `cold` 15 of 15 and `hunting` 17 of 17 after their fixes. Both had passed on `main` in the same pylon first. It left out 20. (#74)
- **7.3 (#75)**, on rj-firebat: 27 scenarios at the head and four more before two CSS fixes, `spears` 22 of 22. It left out 10. (#75)
- **7.4 (#76)**, on rj-firebat: 29 scenarios at `446c14c`, `levy` 43 of 43, and `levy`, `readiness`, and `selecting` again at the head. It left out 13, because an unrung game plays tick for tick as on its base. (#76)
- **#71, #72, and 7.5 (#77)** ran no scenario, because none changes what the game or the harness runs. (#71, #72, #77)

### The stage's full sweep

The stage's sweep ran at `main` `fc017dd`, the merge of #77, in four parts at once, each in its own pylon and driving its scenarios one at a time against one `launch`. `list` printed 42 scenarios, and the parts named all 42. Doctor passed 7 of 7 in each part, with the models present. `frames` and the benchmark were not run. Every check of every scenario passed but one, the check of `empty-house` that failed on infra-testbench, below. Six scenarios of part 3, `births`, `wearing`, `orders`, `cold`, `hunger`, and `seasons`, ran on infra-testbench only. Part 3 ran on infra-testbench, a slower node, at about 1.2 to 2.1 times stage 6's rj-firebat times, so the orchestrator started part 4 on rj-firebat to run part 3's last ten scenarios again. These numbers come from the orchestrator's report of the four runs.

| Part | Node | CPUs, memory | Scenarios | Time | Mean load |
| --- | --- | --- | --- | --- | --- |
| 1 | rj-firebat | 5, 6 GiB | 12 | 1 h 45 min 59 s | 6.26 |
| 2 | rj-firebat | 5, 5 GiB | 14 | 1 h 49 min 16 s | 6.5 |
| 3 | infra-testbench, Intel Core i9-9880H | 6, 6 GiB | 16 | 3 h 16 min 40 s | 6.86 |
| 4 | rj-firebat | 6, 7 GiB | 10, again from part 3 | 43 min 52 s | 7.4 |

Each scenario's checks and time, in minutes and seconds:

- **Part 1, rj-firebat.** `pairing` 56 of 56 in 36:02, `readiness` 28 of 28 in 12:51, `look` 28 of 28 in 12:17, `firewood-year` 5 of 5 in 8:05, `storing` 14 of 14 in 10:11, `growing-up` 14 of 14 in 5:33, `aging` 12 of 12 in 4:27, `clock` 24 of 24 in 4:26, `building` 22 of 22 in 4:03, `firewood` 21 of 21 in 4:01, `firewood-reason` 3 of 3 in 2:15, `terrain` 7 of 7 in 1:48.
- **Part 2, rj-firebat.** `clothing` 22 of 22 in 19:24, `farm-counts` 18 of 18 in 14:06, `households` 11 of 11 in 13:14, `selecting` 42 of 42 in 12:09, `frost` 27 of 27 in 10:17, `harvest` 32 of 32 in 6:51, `clothing-reason` 5 of 5 in 6:15, `hunting` 17 of 17 in 6:29, `sowing` 25 of 25 in 3:43, `settlers` 8 of 8 in 3:44, `daylight` 7 of 7 in 3:17, `foraging` 18 of 18 in 2:24, `eating` 10 of 10 in 1:43, `spears` 22 of 22 in 5:40.
- **Part 3, infra-testbench.** `births` 19 of 19 in 33:25, `wearing` 15 of 15 in 34:53, `orders` 92 of 92 in 21:16, `cold` 15 of 15 in 16:05, `hunger` 15 of 15 in 12:24, `seasons` 29 of 29 in 8:37, `empty-house` 10 of 11 in 8:09 and 10 of 11 again on a rerun in 8:13, `hauling` 21 of 21 in 8:32, `camera` 20 of 20 in 8:22, `gathering` 17 of 17 in 5:49, `people` 21 of 21 in 4:13, `swarm` 8 of 8 in 3:43, `window` 6 of 6 in 0:56, `strays` 21 of 21 in 13:29, `attacks` 10 of 10 in 7:51, `levy` 43 of 43 in 8:56.
- **Part 4, rj-firebat, part 3's last ten again.** `empty-house` 11 of 11 in 5:11, `hauling` 21 of 21 in 4:34, `camera` 20 of 20 in 3:03, `gathering` 17 of 17 in 3:08, `people` 21 of 21 in 2:37, `swarm` 8 of 8 in 2:31, `window` 6 of 6 in 0:22, `strays` 21 of 21 in 10:18, `attacks` 10 of 10 in 5:56, `levy` 43 of 43 in 6:12.

**The one failure.** On infra-testbench, `empty-house` failed its check `the news names household 3's deaths of old age at Day 6, 03:36` on both runs. At the stop where the check reads the log, 04:10 on day 6, the log read `no news`, while the house's panel read `Nobody` from 03:37, so the game did what the check expects. On rj-firebat in part 4 the same scenario passed 11 of 11. The part 3 worker's reading, which it did not measure: a news line shows for 30 s of wall time (`LINE_MS` in `src/ui/news.ts`), and the check steps the paused clock a minute at a time from 03:30 to 04:10 and reads the log only at 04:10, so on a slow machine the line is gone by then. The orchestrator is ordering a fix pull request for the harness.

## What the stage decided

The brief asked the stage to settle eight things. Nobody has played the stage. Each answer below comes from the scripts and the scenarios of one seed, and the owner decides each.

- **Whether a stray is a threat only to those without a house, and how many die of strays in the first two years on seed 7.** Yes. With stage 6's orders and no levy, nobody is attacked on any of the 14 stray nights of two years, and 0 die of strays. With the levy, every death by a shambler is a levied man: 4 in way 2, 3 in way 3, and 4 in way 4, all in year 1. (#77) In the game with no orders, where all four households sleep at the camp, strays kill 2 in the first year. (#74)
- **Whether fists are enough at a camp of 8, and when spears are needed.** At a camp of sleepers, yes: 8 adults with fists kill a shambler 48 ticks after its first blow, and 6 keep everyone alive, as the brief estimated. (#74) For the levy, no: the levy of a camp of 8 is its 4 men, the men engage one at a time, and a fight with fists kills 1 or 2 of them each night until, on day 9, the last man is killed and the stray goes unkilled. (#77) Spears are needed before the first night the bell rings, day 7 of year 1, and a hut ordered that morning makes its first spear after that night's bell. (#77) A hut ordered on day 4 made 0 spears. (#77) No spear fight was measured, because no levied man ever held a spear in these runs. (#77)
- **What the levy costs in lost work, against what it saves.** As the stage plays the bell, at the alarm and dismissed at the dawn, the levy stands 43.9 to 45.1 man-hours in year 1, all at night, and costs 0 units of work. (#76, #77) It saves nobody, because the houses already keep everyone safe, and in way 2 it costs every man, which leaves 4 living at the end of year 2 against 16. In way 3 only the exempt spearmaker lives among the men. (#77) Rung at a dawn and standing a whole day, it cost 2,351 worker ticks of the settlers without a job, 1,790 at the forager's hut, and 986 at the lodge on day 9. (#76)
- **Whether a stray is seen in time to ring the bell.** Yes. The alarm comes 50 to 62 s at 1× before the stray would reach the camp in the first year (#73), and 49 to 96 s before it would reach it on every night with an alarm in both years and every way (#77). On the last night of way 4 the settlement dies out at 17:38, before any alarm. The ranges differ because #73 measured the first year as ordered, and #77 every way of both years, whose ways with the bell move the strays of some nights. In year 1 the levy stood complete at the camp 25 min to 1 h 56 min of game time after the bell, always before the stray reached the levy's ground. The levy's gathering in year 2 was not timed, because no man was left to call in the ways with the bell. (#77)
- **Whether the numbers of health and blows give a fight a player can follow at 1×.** #77 says yes, but short: a fight lasts 8 to 21 s at 1× with 8 to 26 blows, and starts 27 to 58 s after the alarm. These are measured in ticks, and nobody watched a levy's fight in the browser at 1×. (#77) #74's clip shows a fist fight at the camp at 1× from 00:52 to 01:17 of game time. (#74)
- **Whether the drop to 1× at the alarm is right on every night with a stray.** #77 says no. With no levy it drops on 14 of 14 stray nights on which nothing happens, and leaves the player 88 to 143 s at 1× until the dawn. It is right only on the nights the player rings the bell. (#77)
- **The tick time with fighting, against the 4 ms limit, and the largest ticks at the dusk and the dawn.** Every p99 passes on rj-firebat, at most 3.305 ms. The dusk tick fell from 6.360 ms (#73) to 4.150 ms (#74) and 3.731 ms (#76). The dawn's largest tick fell from 13.814 ms (#73) to 8.149 ms (#74) and 3.557 ms (#76), with fewer settlers living through it. The worst fighting tick reads 4.229 ms (#76). Nothing was measured on the owner's machine.
- **Squads and formations.** The levy of #76 fights as one group on one ground, the camp's 15 tiles, as the milestone orders the stages. Stage 8 brings the squads. No pull request changed that order, and the owner can overrule it. (#71, #76)

## Choices made along the way

No decision in `docs/design.md` changed. These are the calls of the orchestrator and the workers, which the owner may overrule.

- **#76 merged on its own finding.** #76 merged although its own measurement showed that the bell, rung at each alarm under stage 6's orders, loses men and saves nobody. The orchestrator judged that the rules are the brief's and the balance is for the owner and stage 8, not a reason to hold the pull request. (orchestrator; #76)
- **#77's third way.** The spearmaker's hut is exempt from the levy and 9 trees are marked for its logs. That was the orchestrator's reading of what a player who wants spears would do. #77 also ran the way without them, which dies out in year 2. (orchestrator; #77)
- **Only the reachable scenarios.** Each pull request ran only the scenarios its change can reach, by #70's rule, and the stage's sweep is the first run of every scenario at the stage's end. (orchestrator; #70, #73, #74, #75, #76)
- **One monster table of 3,000 rows.** It holds the design's late assault, so stage 9's assaults fit without resizing, and the benchmark's walking monsters are one of its states. The walk is inlined, because a function call per row raised the median tick by about 0.04 ms. (#73)
- **The alarm's place in the news.** The alarm takes the place of the oldest line when 4 show, so it is never held back behind older news. (#73)
- **The camp wakes when an attacking shambler stands within 4 tiles of the camp's center.** That is #74's reading of "a shambler attacks anyone at the camp". It wakes the camp 8 ticks before the first blow, so the adults' blows are staggered as they walk into reach. #74 names the lever, waking the camp when a shambler first targets someone there, and does not propose it, because the stagger is what a player sees. (#74)
- **Blow timing as a cooldown.** A target that leaves reach and comes back within the interval is not struck again until the interval ends. #74 names it as one reading to check. (#74)
- **A chase longer than the trail.** A shambler whose chase passes the 96 tiles its trail holds stops where the trail is full, still strikes a target in reach, and walks back from there at dawn. (#74)
- **The selection panel at 320 px.** It went from 300 to 320 px in every game, so that a wounded settler's panel fits at 960 by 540. (#74)
- **The strays scenario on a housed page.** #74 moved `strays` to a page where every household is housed, and its new `attacks` page keeps the camp's sleepers. (#74)
- **Stage 6's unit tests without strays.** The tests of the first year and the harvest now play with no strays, because their numbers are stage 6's measurements, which strays change. Their assertions are unchanged. (#74)
- **The hut's key and look.** J, because every letter of "spear" was taken, and the hut's look of red ochre walls and a gable roof, the only red building. (#75)
- **One panel for the workshops.** The frame's clothing count became the count of each workshop's product, and the woodshed's, the tailor's, and the spearmaker's panels became one. (#75)
- **The bell's place.** A button at the bottom of the page, left of the toolbar, with key V. #76 first put it in the clock panel, but at 960 wide any wider clock covered the Stockpiles panel. (#76)
- **Both kinds of fighter.** The camp's sleepers fight within 4 tiles of the camp with fists or a spear they kept, and wake only when a shambler attacks on the camp's ground. A levied man is always awake and fights on the 15 tiles. (#76)
- **A spear on the ground** goes to the nearest workshop that makes it with room, and the spearmaker and the carrier count the same room, so a hut never holds more than 12. (#76)
- **A dismissal by night.** A man released by night, or on the dawn's tick, walks home as at a dusk, and each ring of the bell makes its own news line. Both came from #76's review. (#76)
- **The bench rings the bell at the alarm,** as the brief says, and keeps the levy out through the measured ticks. (#76)
- **#77's fourth way and the removed replays.** #77 added way 4 because it changes the outcome, and removed #76's one-year replays of a day with the levy, because they answered 7.4's question. It kept the shambler's health after a throwaway run at 12 and 10. (#77)
- **The model.** Every pull request from #73 to #77 ran on `claude-opus-5-5` in a pylon on rj-firebat, the shambler's and the hut's stand-in looks too, because Fable is not available in a pylon. The brief, #71, and #72 were written by the orchestrator on `claude-opus-5-5` on the owner's machine. This summary ran on `claude-opus-5-5` in a pylon on infra-testbench. (#71, #72, #73, #74, #75, #76, #77)

## Left open for the owner

The orchestrator has made no recommendation on these. A proposal written in a pull request is marked as its author's.

- **Should the clock drop to 1× on every night with a stray?** With stage 6's orders and no levy it drops on 14 of 14 stray nights in two years, on none of which anyone is attacked, and leaves the player 88 to 143 s at 1× until the dawn. #77 proposes, as its author's recommendation, dropping to 1× only when a stray takes a settler as its target, or when someone is outside a house at the alarm, and keeping the news line on every night. (#77)
- **Should the bell ever be worth ringing with stage 6's orders?** Today it is not. Fists lose: the levy of a camp of 8 is 4 men, and it loses 1 or 2 each night (#77), while a lone adult with fists dies at tick 80 and leaves the shambler at 12 (#74). Spears come too late: a hut ordered on day 7 stands on day 8 and makes its first spear after that night's bell, and one ordered on day 4 made 0 spears (#75, #77). The hut costs firewood and lives to the cold: 24 firewood made without it against 6 with it, and 4 settlers freeze (#75), and in #77's third way 3 settlers freeze in year 1 (#77). #77 kept the shambler's health of 15, because at 12 and at 10 the levy with fists still lost every man. (#77) #77 calls this a finding for stage 8, the palisade and the standing core, and for the playtest, and #76 says the levy is worth its cost where people sleep in the open, as on the `levy` scenario's camp, where three men with spears kill the stray and nobody dies. (#76, #77)
- **A new game with no orders.** Its settlers starve at the dusk of day 6, before seed 7's first stray, unless the camp holds more food. (#73) With 1000 food at the camp and no orders, strays kill 2 and the cold 6, and nobody lives from the dusk of day 12, as nobody did without strays, when 8 froze. (#74) Is that the start the owner wants a new player to meet?
- **The largest ticks.** #76's worst fighting tick reads 4.229 ms on the pylon, above the 4 ms that the p99 must stay under, while every p99 passes, at most 3.305 ms. (#74, #76) #73's dawn tick read 13.814 ms, more than the 12.5 ms a tick has at 8×, and #73 measured it as the dawn's own steps at 12.6 to 13.3 ms with no strays. (#73) Only the p99 has a limit. Nothing was measured on the owner's machine.
- **The decisions stage 6's summary left open still stand,** deferred to the playtest: the frost's warning at the dawn of its day, no priority for the woodshed, idle farmers who stay idle, and a barn of 120 food, among the others of `docs/design/stage-6-demo.md`, "Left open for the owner". (#71)
- **The camp's waking.** The camp wakes when an attacking shambler reaches its ground, so the adults' first blows fall at 0, 2, 5, 11, 18, and 20 ticks rather than all at tick 0. #74 names waking the camp when a shambler first targets someone there as the lever, and does not propose it. (#74)
- **The alarm's distance.** The alarm measures 20 tiles from any settler or building, so it sounds earlier as the settlement spreads. (#73) Over #77's two years with no levy the warning was 50 to 68 s in year 2, against 50 to 62 s in year 1, which #77 calls the same. (#73, #77)
- **The clock panel over the Stockpiles panel.** On the `levy` page the clock panel overlaps the Stockpiles panel by 6 px at 960 by 540, which a 4-digit food total causes on `main` too. (#76)
- **A shambler stuck on its way back.** A shambler that a building blocks on its way back stands until daylight fells it. (#73)

## Known gaps

- No pull request measured anything on the owner's machine, and `frames`, which needs a GPU, ran in none, so the game's frame rate with shamblers, the hut, and the levy is unmeasured. (#73, #74, #75, #76)
- Every capture comes from headless Chromium drawing on the CPU, and the clips' frame rate says nothing about real hardware.
- A spear in a man's hand is not drawn, because the stage has no look pass, so #76's clip shows the men gather but not their spears. (#76)
- No spear fight was measured in the two years, because no levied man ever held a spear in #77's runs. (#77) The browser shows one, in #76's `levy` scenario, where #76 says three men with spears kill the stray. In the clip the panel of one of them, Dorran, reads `A spear`, but no spear is drawn and the frames do not show the blows. (#76)
- The levy's gathering in year 2 is untimed, because no man was left to call in the ways with the bell. (#77)
- The fights measured at 1× are measured in ticks, and nobody watched a levy's fight in the browser at 1×. (#77)
- #77's runs with the shambler's health at 12 and 10, and with the hut on day 4, are throwaway runs that are not committed. (#77)
- The look of the shambler was judged by eye in SwiftShader screenshots at 960 by 540, and no playtest has seen it. (#73)
- A shambler that a building blocks on its way back is covered by unit tests and the reviewer's reproduction only, not by a scenario. (#73)
- No capture shows the children walking away from a shambler. They are too small at that zoom, and their panel and places in `src/sim` are checked instead. (#74)
- 10 of #73's 16 scenarios did not run again after its last commits, which changed comments, an equivalent ring condition, `strays=off`, a guard on the walk back, and the alarm's place in the news. (#73)
- #75 does not report the night run's largest ticks at the dusk and the dawn. (#75)
- `empty-house`'s check of the news of household 3's deaths fails on a slow node, infra-testbench, and passes on rj-firebat. The cause, a news line gone before the check reads the log, is the part 3 worker's inference and is not measured. The orchestrator is ordering a fix to the harness. (the stage's sweep)
- The clips' first and last minutes differ from their bodies'. #73's clip ends at 08:20 with the shambler at 1 of 15, where #73 says it falls at 08:24. #74's runs to 01:30 where #74 says 01:20. #75's runs from 11:40 to 18:29 and reaches 3 spears, where #75 says 11:35 to 18:35 and 4. (#73, #74, #75)
- #73 noted that its clip, 6.8 MB, would need decimating for the demo set. The set fits with every clip whole, so none was decimated. (#73)

## What the demo set leaves out

The set holds the files embedded above. It leaves out these files of the pull requests the page covers, which `pr-media` prunes when the stage closes. Sizes are from `git ls-tree -l origin/pr-media`, and what each shows is from its pull request's body. #71, #72, and #77 uploaded no media.

- **#73.** The alarm line at 22:04 on day 7 with the clock at 1×, 87,468 bytes. The shambler's panel at the camp at 01:30 on day 8, 55,698 bytes. A shambler at night beside the settlers at the fire at 01:30 on day 8, 51,532 bytes. In daylight, turning back with 6 of 15, at 07:00 on day 8, 130,772 bytes. The clip passes each of these stops, but at 22:04 it reads 8× where the alarm screenshot reads 1×, paused.
- **#74.** Jorrin's panel at `Health 4 of 10, wounded`, 56,456 bytes, which the clip shows at 01:15. The camp fighting at 01:00 on day 8, the other half of the pair above, 58,664 bytes.
- **#75.** The hut at work at 12:11 on day 1, 72,138 bytes. The hut without logs at 18:35 on day 1, 4 of 12, 64,174 bytes, whose reading the toolbar screenshot above shows. The full hut beside a woodshed at 14:00 on day 3 and at the midnight that opens day 4, 64,518 and 45,408 bytes.
- **#76.** Dorran's panel at 00:10 on day 8, `Levied, fighting a shambler`, `Carries A spear`, and `Health 8 of 10, wounded`, 67,508 bytes. The bell at 960 by 540 reading `Bell` and reading `Dismiss`, 61,330 and 65,982 bytes. The Stockpiles panel's `Levied men 3` with `Spears in huts 5` at 00:15 on day 8, 59,382 bytes. Dorran's panel would fit, taking the set to 14,999,491 bytes, 509 bytes under 15 MB. It is left out because the clip shows its `Doing` and `Carries` readings, and the set keeps that margin.
