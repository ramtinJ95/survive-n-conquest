---
name: verify-survive-n-conquest
description: Launch the survive-n-conquest browser game from a production build, drive it in headless Chromium the way a player would, and capture screenshots, GIF clips, and pixel checks as pull request proof. Use when a change to the game needs evidence that it works, or when you need to see the running game.
---

# Verify survive-n-conquest

The game is a Three.js scene in a browser page. The world is a full-window canvas with the id `world`. The interface is HTML over that canvas, located by ARIA role and accessible name. The clock panel at the top holds the time of day, the date, and the `Game speed` controls. The sun, the sky, and the colors of the map follow that clock. The Stockpiles panel at the top left shows the logs, stone, and hides on stockpile tiles, the food in barns and at the camp as one total (`Barn and camp food`), the food in homes, the firewood in woodsheds and at the camp as one total (`Firewood in stores`), the firewood in homes (`Firewood in homes`), the spears in the spearmaker's huts (`Spears in huts`), the living settlers with a job and with none, the living children (`Children`), and while one stands the finished palisade segments (`Palisade segments`). From the first day of autumn to the last winter dusk a panel with the role `status` and the name `Winter readiness` sits below the order status line, left of the toolbar, and says how ready the settlement is for the cold nights still to come. A label over each unfinished site, with the role `status` and the name of its kind's site, `House site`, `Forager's hut site`, `Barn site`, `Hunter's lodge site`, `Woodshed site`, `Tailor's hut site`, `Farm site`, `Spearmaker's hut site`, or `Palisade site`, or over a line of touching palisade sites `Palisade line of <n> sites`, shows the units that have arrived of each good the building needs and the building work. The camera controls panel sits at the bottom left. With no tool active, a click selects a settler, a shambler, a site, a house, a forager's hut, a barn, a hunter's lodge, a woodshed, a tailor's hut, a farm, a spearmaker's hut, or the camp, and a panel with the role `region` and the name `Selection` sits above the camera controls and reads what it is and what it does. The panels of the hut, the lodge, the woodshed, the tailor's hut, and the farm hold the `Fewer places` and `More places` buttons that set their filled places. The toolbar's `Field` tool marks a field on grass with a drag, and its `Farm` tool places a farm, whose farmers sow the fields within its reach in spring and cut them once they are ripe, at the fifth dawn after their sowing. Its `Palisade` tool, on N, places a palisade segment on each tile of the row, column, or diagonal a drag draws that takes one, and a finished segment stops settlers until its panel's `Remove the segment` button takes it down. A shambler goes round a palisade through a gap, and where that way is 19 or more tiles longer than the way through a segment, it stands before the segment and breaks it, 2 of its 40 health every 20 ticks. Its panel then reads `Breaking the palisade`, the segment's panel reads its health, as `28 of 40`, and a damaged segment wears a bright red band round its stakes that reads by day and at night. When it falls, its tile opens, the news says `A palisade segment fell.`, and the shambler walks in. A fallen segment becomes a `Palisade site` again, which settlers supply and build. The segment's panel has a `Gate` row, `No` with `Make` (`Make a gate`) or `Yes` with `Wall up` (`Wall up the gate`), and on a gate a `Doors` row, `Open` with `Close` (`Close the gate`), or `Closing` or `Closed` with `Open` (`Open the gate`). Settlers walk through an open gate, shamblers strike a gate as a segment, and a close waits until no settler stands on the gate's tile. With a gate in it, a ring can close. Every gate wears a pale lintel, a closed one also a pale bar across its stakes, and an open one has no middle stakes, by day and at night. The Stockpiles panel counts `Gates` while one stands. A settler a closed gate cuts off from the camp reads `Shut out by a closed gate` and sleeps at the wall. By day a settler without a job repairs a damaged segment with a log in 50 ticks, reading `Walking to fetch a log to repair the palisade`, `Carrying a log to repair the palisade` and `Repairing the palisade`. A line of unfinished segment sites that touch wears one label, `Palisade line of <n> sites`. The farm's panel counts the field tiles in its reach by state, and reads what its farmers cut and what the frost took this year, and from the second year the year before. A sown tile's rows cast a longer shadow at each dawn, a ripe tile's rows are gold, and a cut tile's are pale stubble. Each year's frost falls at the dusk of day 9, or of day 8 in 1 year of 4, and withers every crop that stands to dark rows. The ground stays frozen until the first dawn of spring, when every cut and killed tile is bare again and is sown. Deer wander the map and run from settlers, and a click on a deer selects nothing. From the night of day 4, on the nights the seed draws, a shambler comes out of the wild at dusk 30 to 40 tiles from the camp and walks toward it, and on seed 7 the first comes at the dusk of day 7. The first time in a night that one comes within 20 tiles of a settler or a building, the news says that a shambler comes and from which side, and the clock drops to 1× if it runs faster. At dawn it turns back and falls in the daylight. At night it attacks the nearest settler outside a house within 8 tiles, and when it attacks on the camp's ground the camp wakes: the adults fight it with fists and the young walk to the far edge of the camp. A settler at 0 of its 10 health dies, killed by a shambler, and the news names it. A wounded settler's panel shows its health, and each dawn heals it 2. A click on a shambler selects it, and its panel reads its health and what it does. The bell is a button at the bottom of the page, left of the toolbar in the row of the camera controls, named `Ring the bell` with `Bell` and its key V on its face. A ring calls the levy. Every living man of 16 or more whose workplace is not exempt, or who has none, fetches a spear from the nearest spearmaker's hut that holds one, walks to the camp, fights the shamblers within 15 tiles of its center, and stays out through the night. While the levy stands the same button reads `Dismiss`, is named `Dismiss the levy`, and dismisses it, and each man goes back to his old job with his spear. The panel of every workplace has a `Levy` row, `Called by the bell`, `<n> levied`, or `Exempt`, beside the switch `Exempt` or `Call`. A levied man's panel reads what he does in the levy, and its `Carries` row his spear. The Stockpiles panel shows a `Levied men` row only while the levy stands, and the news says when the bell rang and when the levy is dismissed. At the bell the levy forms squads of up to 6 men. A click on a levied man selects his squad, whose panel, titled as `Levy, first squad`, reads its men, spears, wounded, post, and doing, and a second click on him opens his own panel. With a squad selected, a right-click on a tile posts it there, the status line says `Posted at the gate`, `Posted at the gap`, `Posted at a section of the palisade`, or `Posted on open ground`, the men walk there and stand in a line, and a gold square marks each tile of the line while the squad is selected. A spear reaches a shambler 2 tiles across a gate. The `seed` URL parameter chooses the map. The game opens with 8 settlers at the camp near the map center. `swarm=on` opens it with the benchmark load instead: 1500 villagers who work every tree and rock tile on the map, all marked at the start, and 3000 monsters that walk to the camp and come back in at the edge without end, and `swarm=off` opens it with no units. `deer=off` leaves the deer out, from the start and at every dawn, for pictures that a check compares across two pages or two days. `strays=off`, read only with `clock=paused`, brings no stray on any night, for a page whose checks of the settlers at night predate the strays.

Every command below runs from the root of the checkout under test. `scripts/verify.mjs` is the only harness, and it resolves Playwright from that checkout's `node_modules`.

```sh
V=.claude/skills/verify-survive-n-conquest/scripts/verify.mjs
```

## Prerequisites

In a Nexus pylon, `.nexus/setup` installs all of these when the pylon is made, and `.nexus/resume` keeps the packages current on every wake.

- `bun install` has run in the checkout.
- The private assets repository is cloned at `game-assets/`, so the build serves `models.glb`. Without it the game draws stand-in shapes and says so, and doctor fails.
- `bun` and `ffmpeg` are on `PATH`.
- A headless Chromium is installed. In a pylon it is Debian's `chromium-headless-shell` package at `/usr/lib/chromium/chromium-headless-shell`, and `verify.mjs` launches that binary whenever it exists. A pylon cannot install Playwright's own Chromium, because it downloads from `storage.googleapis.com`, which the pylon's allowlist does not include. On a machine without the Debian package, run `node_modules/.bin/playwright install chromium-headless-shell`.
- Playwright's ffmpeg build is installed, because Playwright records video with it. Run `node_modules/.bin/playwright install ffmpeg`.

## Launch

The one-shot path builds, serves, checks, drives one scenario, and stops, all in one process. Use it by default.

```sh
$V run terrain --port 4173
```

To drive several scenarios against one instance, launch it, drive, and stop it yourself.

```sh
$V launch --port 4173
$V drive terrain
$V drive camera
$V stop
```

`launch` runs `bun run build`, then starts `vite preview` on `127.0.0.1:<port>` with `--strictPort`. It prints `ready at http://127.0.0.1:<port>/` only when the server returns this checkout's `dist/index.html`. It records the instance in `.verify/state/instance.json`, and `vite preview` writes its output to `.verify/state/preview.log`. The proof is of the production build, not of the dev server.

The build revision is the commit, with `-dirty-<hash>` when the working tree has changes, and the hash covers the untracked files too. An untracked repository or worktree inside the checkout counts by its name only, so make every other worktree outside the checkout, as `../pr-media` below is.

Pick a free port for each checkout. Two worktrees can run side by side on different ports. `--strictPort` makes a taken port fail loudly instead of drifting to the next one.

## Doctor

```sh
$V doctor
```

Doctor is read-only. It checks that an instance is recorded, that the port serves this build, that this shell can signal the preview process, that the build revision matches the checkout, that the build serves the models, that `ffmpeg` runs, and that headless Chromium launches with WebGL2. It prints the WebGL renderer string. Run it first whenever anything looks off, and fix every `FAIL` before you trust a capture.

## Drive

`drive <scenario>` opens the recorded instance in headless Chromium and runs one scenario from the `SCENARIOS` table in `scripts/verify.mjs`. `list` prints the scenarios a sweep drives, one a line, which is every scenario but `frames`. Drive them one at a time against one `launch`. The feature map in `features/` says what each scenario proves and how a player reaches the feature. Read `features/README.md` before you drive.

### Which scenarios a pull request runs

CLAUDE.md says which scenarios a pull request runs. This table names the scenarios for each file it touches, beside the scenario it adds and `readiness` and `selecting`. Drive them one at a time against one `launch`.

A row in the first group is shared by every game. A change there that alters only one feature's behavior, such as a field of the frame, a step of the dawn, or a draw call for farming, runs that feature's rows. A change that alters what every game does runs every scenario `list` prints. A `.test.ts` file goes with the file it tests. Any other file under `src/` or the harness that the table does not name gets a row in the same pull request, with the scenarios whose feature files describe what it does.

| Files touched | Scenarios |
| --- | --- |
| `src/main.ts`, `src/worker.ts`, `src/frame.ts`, `src/sim/sim.ts`, `src/sim/calendar.ts`, `src/sim/daylight.ts`, `src/sim/dawn.ts`, `src/sim/villagers.ts`, `src/sim/villagerState.ts`, `src/sim/map.ts`, `src/sim/mapgen.ts`, `src/sim/noise.ts`, `src/sim/seed.ts`, `src/sim/paths.ts`, `src/sim/flowField.ts`, `src/sim/tileChanges.ts`, `src/sim/tileSet.ts`, `src/sim/tileHeap.ts`, `src/render/world.ts`, `src/render/shapes.ts`, `src/ui/style.css` | shared, as above |
| `src/ui/clock.ts` | `clock`, `daylight`, `seasons`, `levy` |
| `src/sim/gathering.ts`, `src/sim/tasks.ts`, `src/sim/claims.ts`, `src/sim/orders.ts`, `src/sim/line.ts`, `src/ui/orders.ts`, `src/ui/buildings.ts` | `orders`, `gathering`, `hauling`, `firewood`, `clothing`, `sowing`, `harvest`, `palisade`, `breaking`, and `levy` for a change to the switches of `src/sim/orders.ts` or the spear's task in `src/sim/tasks.ts`, and `squads` for a change to the gate's switches or to the status line of a post in `src/ui/orders.ts` |
| `src/sim/jobs.ts` | `foraging`, `hunting`, `firewood`, `clothing`, `sowing`, `levy` |
| `src/render/orderMarks.ts` | `orders`, `gathering`, `sowing`, `harvest`, `frost`, `palisade` |
| `src/sim/carrying.ts`, `src/sim/goods.ts`, `src/render/goods.ts` | `hauling`, `gathering`, `storing`, `hunting`, `clothing`, `harvest`, `levy` |
| `src/ui/stockpiles.ts` | `hauling`, `storing`, `clothing`, `firewood`, `cold`, `births`, `growing-up`, `spears`, `levy`, `palisade`, `breaking`, `gates`, `squads` |
| `src/sim/building.ts`, `src/sim/buildings.ts`, `src/sim/supplying.ts`, `src/ui/sites.ts`, `src/render/sites.ts` | `building`, `storing`, `foraging`, `firewood-reason`, `sowing`, `spears`, `palisade`, `breaking`, `gates`, `squads` |
| `src/sim/gates.ts`, `src/sim/repairing.ts` | `gates`, `palisade`, `breaking`, `squads`, and every scenario for a change to what a game with no gate or no damaged segment does, since the gates' close runs and the repair task is weighed in every tick |
| `src/sim/stocking.ts`, `src/sim/stores.ts` | `storing`, `hunger`, `eating`, `firewood`, `cold`, `empty-house`, `levy` |
| `src/sim/eating.ts`, `src/sim/needs.ts`, `src/sim/camp.ts`, `src/ui/diedOut.ts` | `hunger`, `eating`, `cold`, `settlers` |
| `src/sim/households.ts`, `src/sim/names.ts` | `households`, `births`, `pairing`, `empty-house`, `people` |
| `src/sim/aging.ts` | `aging`, `growing-up` |
| `src/sim/births.ts` | `births`, `growing-up`, `people` |
| `src/sim/pairing.ts` | `pairing`, `empty-house` |
| `src/sim/foraging.ts` | `foraging`, `storing` |
| `src/sim/hunting.ts`, `src/sim/animals.ts`, `src/render/animals.ts` | `hunting`, `clothing` |
| `src/sim/combat.ts`, `src/sim/grid.ts` | `attacks`, `strays`, `levy`, `squads`, whose posted men fight on their squad's ground and strike across a gate, `hunting`, `clothing`, because the grid serves the animals too, `palisade`, `breaking` and `gates`, whose strays walk round or break a palisade, and the scenarios of the `src/sim/monsters.ts` row whose settlers sleep at the camp past the dusk of day 7 on seed 7, where a stray now attacks them. `readiness` opens with `strays=off` for that reason. |
| `src/sim/workshops.ts` | `firewood`, `clothing`, `firewood-reason`, `clothing-reason`, `spears`, `squads` |
| `src/sim/levy.ts`, `src/sim/arming.ts` | `levy`, `squads`, `spears`, `attacks`, `strays`. Only `levy` and `squads` ring the bell, and without a ring the levy calls nobody and the spear's task takes no man. `spears` reads the hut's store, which the fetch takes from, and `attacks` and `strays` the night's fights, which the levy joins. |
| `src/sim/squads.ts` | `squads`, `levy`. The bell forms the squads, so without a ring no squad forms and no man is posted, and only `levy` and `squads` ring it. `levy` leaves its squad at the camp, which stage 7's levy does. |
| `src/sim/wearing.ts` | `wearing`, `clothing`, `cold` |
| `src/sim/readiness.ts`, `src/ui/readiness.ts` | `readiness`, `cold`, `firewood-year` |
| `src/sim/firstYear.ts` | `firewood-year`, `sowing` |
| `src/sim/fields.ts`, `src/sim/harvest.ts`, `src/sim/frost.ts`, `src/sim/years.ts`, `src/sim/workplaceYears.ts` | `sowing`, `harvest`, `frost`, `farm-counts` |
| `src/sim/monsters.ts` | `swarm`, `strays`, `attacks`, `households`, `palisade`, `breaking`, `gates`, `squads`, and every scenario whose settlers live past the dusk of day 7 on seed 7, the first night with a stray, which the alarm and its drop to 1× reach: `look`, `selecting`, `harvest`, `frost`, `farm-counts`, `cold`, `wearing`, `readiness`, `firewood-year`, `pairing`, `clothing-reason` |
| `src/render/swarm.ts` | `swarm`, `strays`, `attacks`, `households`, `wearing`, `look` |
| `src/ui/selection.ts`, `src/ui/news.ts` | every scenario whose panel or news line the change affects |
| `src/render/pick.ts`, `src/render/pickSelection.ts`, `src/render/selectionMark.ts` | `hunting`, `strays`, `attacks`, `breaking`, `squads`, which selects a squad, posts it on the tile a right-click picks, and counts the squares of its line |
| `src/render/cameraRig.ts`, `src/render/cameraInput.ts`, `src/ui/controlsHint.ts` | `camera`, `window`, `clock` |
| `src/render/palette.ts`, `src/render/daylight.ts`, `src/render/tone.ts`, `src/render/seasonal.ts`, `src/render/terrainMesh.ts`, `src/render/water.ts`, `src/render/plants.ts`, `src/render/scenery.ts` | `terrain`, `daylight`, `seasons`, `look` |
| `src/render/camp.ts`, `src/render/fires.ts` | `look`, `settlers`, `cold` |
| any other CSS file under `src/ui/` | `window`, and the scenarios of the `.ts` file of the same name |
| `.claude/skills/verify-survive-n-conquest/scripts/verify.mjs` | the scenarios that call each helper it changes. Run `doctor` too. |
| a feature file, or a script under `scripts/` that one scenario runs | that scenario |
| `.claude/skills/verify-survive-n-conquest/scripts/palisade.ts` | `palisade`, `breaking` |
| `.claude/skills/verify-survive-n-conquest/scripts/gates.ts` | `gates` |
| `.claude/skills/verify-survive-n-conquest/scripts/squads.ts` | `squads` |
| `.claude/skills/verify-survive-n-conquest/scripts/panelRows.ts` | `readiness`, `selecting`, `people`, `levy`, which measure the panels with it |
| `src/sim/testMaps.ts`, which only tests use | none beyond `readiness` and `selecting` |
| `scripts/strays-year.ts`, `scripts/spears-year.ts`, `scripts/palisade-pair.ts`, `scripts/gate-strays.ts`, `scripts/gate-squad.ts`, and `scripts/gate-ring.ts`, which no scenario runs, and `scripts/bench.ts` | none |

To cover a new feature, add a scenario to `SCENARIOS` and a feature file to `features/`. A scenario gets a session with these helpers.

- `open(viewport, { record, search, clock })` opens the game at a viewport size, optionally recording video, and waits for the first frames and the clock. `search` is a query string such as `'?seed=7'`, and `open` adds `clock=paused` to it, so the page's clock is paused at tick 0, 08:00 on day 1, before the simulation takes its first step, however long the page takes to load. With the setting the worker also posts a frame after every tick, not once a pump. The page turns each settler and deer by its move between two frames, so with every tick seen, a unit faces the same way at a stop on every run, however the page's frames are timed. The light follows the clock, so `clock` decides what the page looks like. The default, `'noon'`, runs the clock to 12:00 on day 1 and pauses it there, so that every page shows the same spring noon. `'paused'` leaves it at 08:00. `'running'` starts it at 1× from 08:00, for a page that records the clock running, as the 8× clips of `daylight` and `swarm` do. `'player'` opens the page without the setting, as a player opens it, with the clock running from its first frames; `clock` opens that way, so its checks of the opening minute and the speeds guard what a player sees. The result holds `since()`, the seconds since the page was created, which is also the time in its video.
- `gameMinutes(page)` reads the clock panel and returns the game minutes since 00:00 on day 1.
- `pause(page)` presses Space and waits for the `Pause` button to report that it is pressed.
- `reach(page, { day, time }, { speed, speedAgain })` runs the clock to the first tick of that minute and pauses it there, exactly: it sends the simulation's worker a `pauseAt` message for that tick through Playwright's handle on the worker, then presses the key of `speed`, `'4'` for 8× unless a clip wants slower motion. When the alarm of a shambler drops the running clock to 1× on the way, it presses the key again, as a player who has read the alarm does, unless `speedAgain` is false. The drop changes no tick the clock stops on, only how long the run takes. The same scenario on the same build stops on the same tick on every run, so its readings are the same on every run. A settlement that dies out on the way stops the clock itself, and `reach` returns there.
- `runUntil(page, read, { every, until })` steps the paused clock `every` game minutes and calls `read` at each stop, starting with the stop it stands at, until `read` returns a value or the clock reaches `until`. It returns that value, or `null` at `until`, or `null` when a stop leaves the clock where it was, because the settlement died out and stopped it. Use it wherever a scenario waits for something to happen, a label to go, a panel to change, the end of the settlement, instead of a loop that polls a running clock: what such a loop sees depends on how fast the machine draws. A reading taken this way names the stop, which is the same on every run.
- `labelGone(page, name, { every, until })` is `runUntil` for a site's label: it returns the minute of the first stop without the label named `name`, and fails at `until`.
- **How a scenario gives its orders.** Give them right after `open`, at 08:00 on day 1 with the clock paused, or at a `reach` stop. A click, a key, or a drag on a paused page lands on the tick the page stands at, so the orders land on the same tick on every run, and so does everything that follows from them. Never give an order or read a check while the clock runs. Where a check needs a settler, a sack, or a deer in a certain place, find the stop where it stands there in `src/sim` terms, with the same commands at the same tick, then take the check at that stop.
- **How a scenario reads what an order or a stop brings.** A label, a panel row, or a news line comes with the worker's frame that answers the order or ends the step, not with the click. After an order, wait for its status line, as `said` does, before reading what it made. A news line shows for 30 s of wall time, and a run of stops can take longer than that on a slow machine, so read the news log at each stop of `runUntil` and keep each line with the first stop that showed it, as `aging` and `empty-house` do.
- `still(page)` waits until two screenshots, at least 250 ms and two drawn frames apart, are identical. Use it after every action, because the camera eases into place. It never returns while the clock runs, because the time of day and the light change several times a second.
- `hold(page, key, ms, frames)` holds a key for `ms` of wall time and for at least `frames` drawn frames, two unless given, and `drag(page, from, to, button)` drags the mouse. The game reads a held key only in a drawn frame, so without the two frames a key held while one frame took longer than `ms` moved nothing. At a load average near 18 on rj-firebat, `camera`'s held D, Q, F, and Z keys of 600 ms each read a mean pixel difference of 0.00 that way, as its D key did on infra-testbench. The game caps each frame's step at 0.1 s, so on a slow machine a held key moves the camera less far than on a fast one.
- `screenshot(page, label)` waits for two drawn frames, then saves `<label>.png`.
- `finishClip(context, page, label, { from, width })` closes the page, converts its video to `<label>.gif`, and checks that the GIF is under 8 MB. `from` cuts the seconds before it, taken from `since()`. Without `from` the clip starts where `open` saw the game's first frames, so it does not open on the blank page of the load. `width` caps the GIF's width, and `crop`, a box `{ x, y, width, height }` in page pixels, keeps only that part of the picture, `colors` caps the palette, and `speed` plays the clip that many times as fast as it was recorded, for a run too long to watch at its own pace. Say so wherever the clip is shown. `decimate` drops every frame that repeats the one before and shows each frame left once at 8 a second, so a paused stop passes in one frame and a run plays at the pace SwiftShader drew it, several times its own. With `decimate`, `speed` keeps one of every `speed` frames left, and `frames` keeps at most that many, one of every few, so the clip's size no longer depends on how long the machine took. Say that too wherever the clip is shown. It steps the width and the colors down at 8 frames per second until the GIF fits, and drops to 4 frames per second only when no 8 fps step fits.
- `finishClips(context, page, cuts)` closes the page once and makes one GIF for each cut of its video, `{ label, from, to, width, crop, colors, speed, decimate }`, with the same steps and check as `finishClip`. `to` ends the cut, in the seconds of `since()`. A cut with `spans`, a list of `[from, to]` pairs in the seconds of `since()`, joins those parts of the video into one GIF in their order and leaves out what lies between them, as the run of the clock from a dawn to its dusk. It needs `decimate`.
- `expectFillsViewport(page, viewport)` checks the size of the world.
- `expectChanged(name, before, after)` and `expectUnchanged(name, before, after)` compare two screenshots.
- `expectSurfaces(name, png, minimums, rows)` checks the share of sky, water, plants, rock, or ground in a screenshot. The colors it looks for are those of a spring noon.
- `expectShares(name, kinds, png, { atLeast, atMost }, rows)` checks the share of any set of pixel kinds, such as `SEASON_MARKS`, against lower and upper limits.
- `unitPixels(png)` counts the full-resolution pixels in villager yellow and in monster red, as they look in daylight.
- `drawsPerFrame(page)` returns the draw calls and the triangles that one frame sends to WebGL, the shadow pass included, as the mean of ten frames. An init script counts them inside the page, so the game needs no hook and an older build can be measured too.
- `orderPixels(png, width, skip)` counts the full-resolution pixels in the pure color of each order mark, `chop`, `quarry`, `stockpile`, `site`, `fits`, and `blocks`, in a screenshot `width` pixels wide, leaving out the box `skip`.
- `check(name, ok, detail)` records any other check.

Drive the game through the page, as a player does: viewport changes, pointer, and keyboard. Do not call into the game's modules or add test-only hooks to prove a behavior.

A scenario that clicks given tiles aims from a fixed view. `scripts/aim.ts` takes a seed, a view in the pixels of a wheel, a right drag, and a pan, and the tiles, and prints the pixel of each tile's center at that view on a 960 by 540 page and the tile the game's picker takes there. It runs the game's camera rig and picker under `bun`, outside the page, to find where to click. The scenario still clicks through the page.

`scripts/newsLines.ts` prints the names a settler can have and the most lines the news log shows, and, given the widest names and a day, one line of every kind the news writes, from the game's own news module under `bun`. The line that counts the tiles the frost killed counts every tile of the map in its longest form. `readiness` measures those lines in a copy of the log and fills the log with the longest.

`scripts/births.ts` plays the `births`, `growing-up`, and `people` scenarios' commands in `src/sim` and prints each dawn's draws, births, and starts of work, and the living children, workers, and settlers of 50 or older after it, so a scenario can check the page against the rules.

`scripts/pairing.ts '<settlers>' <food> <dawns> [<day> <hh:mm>]` plays the `settlers` setting, the orders of `bun scripts/firewood-years.ts near-houses-at-minutes` without the woodshed, and the given dawns in `src/sim`, and prints each dawn's new households and the house each of their couples lives in, the couples that formed in a household there before, the single settlers left, every household's house, and the minute each house was finished. With a day and a minute it gives the fourth house only then. `pairing` runs it before it drives the page.

`scripts/sowing.ts '<stops>'` plays the `sowing` scenario's first spring on seed 7 in `src/sim` and prints, as JSON, the field's tiles, the minute the farm stands, its farmers in the order they came, and at each stop the field tiles sown and where each farmer stands. `sowing` runs it, and `aim.ts` for those tiles and farmers, before it drives the page.

`scripts/harvest.ts '<stops>'` gives the `harvest` scenario's orders on seed 7 and plays them in `src/sim`, with the farm's places set at the stops that name them, and prints, as JSON, the orders, the field's tiles, the minute the farm and the barn stand, the dawns at which tiles ripen, and at each stop each field tile's state and the dawns it has grown, the food in the barn and at the camp, the harvest's tallies, and where each farmer stands and what it does. `harvest` runs it, and `aim.ts` for those tiles and farmers, before it drives the page.

`scripts/frost.ts '<stops>'` gives the `frost` scenario's orders on seed 7 and plays them in `src/sim`, with the farm's places set at the stops that name them, and prints, as JSON, the orders and the tiles each marked, the field's tiles, the minute each building stands, the frost, the dawn of its day, and the first dawn of spring, and at each stop each field tile's state and the dawns it has grown, the crops that stand, the tiles the frost killed, the food in the barn and at the camp, the tallies, the living settlers, and where each farmer stands and what it does. `frost` runs it, and `aim.ts` for those tiles and farmers, before it drives the page.

`scripts/frostSettlement.ts` holds the orders that `frost.ts` and `farmCounts.ts` give: `frost`'s farm, field, barn, woodshed, two houses, stockpile, and Chop and Quarry drags.

`scripts/farmCounts.ts '<stops>'` gives the same orders and plays them in `src/sim` into the second year, with the farm's places set at the stops that name them, and prints, as JSON, each year's first ripe dawn, frost, and first dawn of spring, and at each stop the field tiles in the farm's reach by state, the food cut and the tiles lost in the calendar year so far, the same of the year before from year 2, the living settlers, and the farm's farmers. Its counts of the year come from the settlement's tallies, which are the one farm's, not from the farm's own table. `farm-counts` runs it before it drives the page.

`scripts/strays.ts <food> '<stops>'` plays seed 7 with that food at the camp in `src/sim`, as `?seed=7&food=<food>` opens it, with `firewood-year`'s orders at 08:00 on day 1 but the woodshed, and prints, as JSON, the minute each house was finished and its household at the dusk of day 7, the first night's stray, its tile, its alarm and side, its turn at dawn, and its fall, and at each stop its state, health, and place, whether it stands beside the camp, the settlers on the camp's ground, and every settler's health. `strays` runs it, and `aim.ts` for those places, before it drives the page.

`scripts/attacks.ts '<settlers>' <food> '<stops>'` plays seed 7 with the `settlers` setting, that food, and no orders in `src/sim`, and prints, as JSON, each stray's minute out and its fall, each minute the camp woke and slept, each blow on a settler, each death, each dawn's heals, and at each stop every shambler and every settler's name, state, health, age, and place. `attacks` runs it, and `aim.ts` for those places, before it drives the page.

`scripts/levy.ts <food> '<stops>'` plays seed 7 with that food at the camp in `src/sim`, as `?seed=7&food=<food>` opens it, with the `levy` scenario's orders at 08:00 on day 1, `LEVY_ORDERS`, and at each stop that names an act the farm's exemption or the bell, at the tick the page gives it. It prints, as JSON, each order's outcome, the minute the spearmaker's hut and the farm stand and who took their places, the alarm and its side, each stray's minute out and its fall, each levied man's call, spear, arrival at the camp, and fights, and at each stop the levy, the spears in the hut, every shambler, and every settler's name, sex, state, leave, spear, task, job, health, and place. `levy` runs it, and `aim.ts` for those places, before it drives the page.

`scripts/palisade.ts <food> '<orders>' '<stops>'` plays seed 7 with that food at the camp in `src/sim`, as `?seed=7&food=<food>` opens it, with the Chop and Palisade drags it is given at 08:00 on day 1, and takes down a segment at each stop that names one, as its panel's `Remove` button does. It prints, as JSON, each order's outcome and each palisade line's tiles with their refusals, the minute each segment was finished, the first stray's tile, minute out, alarm, walk, the segment it first broke and the minute it started, and the minute that segment fell, and at each stop the segments standing and damaged, a named segment's logs, work, builders, and health, and the stray's state, health, and place. `palisade` and `breaking` run it, and `aim.ts` for those places, before they drive the page.

`scripts/gates.ts` gives the `gates` scenario's orders on seed 7 and plays them in `src/sim`, with the gate's switches, the removal and the closes at the stops that name them, and prints, as JSON, each order's outcome, each segment's finish, the settlers who step onto the gate, the gate's state at each stop, the first strays, the segment each struck, its fall and its rebuilding, the repair and its words' minutes, and the pixel where the game's picker takes each unit or segment a stop clicks. `gates` runs it before it drives the page.

`scripts/squads.ts` gives the `squads` scenario's orders on seed 7, `gates`' with a spearmaker's hut east of the ring, and plays them in `src/sim`, with the gate's switches, the removal, the bell, and the posts of the levy's first squad at the stops that name them, and prints, as JSON on its first line, each order's outcome, the hut's finish and its spearmaker, the spears it made, the stray, its alarm, the segment it struck, each man's blows on it and its end, the bell's men and squads, and at each stop the segments standing, the gate, the hut's spears, the levy, the squads as the worker's frame carries them with each place's man, his tile of the line, and whether he stands on it, every settler, the strays, and the pixel where the game's picker takes each unit or segment the stop clicks. `squads` runs it, and `aim.ts` for the tiles it right-clicks and the line's tiles, before it drives the page.

`scripts/panelRows.ts` prints every kind of selection panel in the game's `PANELS`, with its rows and their buttons and what a site needs of each good, and the names a woman and a man can have. A button whose face follows its building's switches, as the levy's exemption does, lists each face it can show, and the copies wear the widest. It also prints every reading that the game builds from the word tables of `src/ui/selection.ts`, row by row, with each word that names a good, a store, a site, or a cause filled from that part's table, the name of every squad the levy can form, from `Levy, first squad` to `Levy, 512th squad`, and the most men a squad holds. `panelReadings` in `verify.mjs` adds the readings built at run time from names and counts, at their longest. `readiness`, `selecting`, and `people` fill a copy of the panel with the tallest reading of each row and measure it.

## Evidence

Each drive writes to `.verify/evidence/<UTC timestamp>-<scenario>/`, which git ignores. The folder holds the screenshots, the GIF clips, and `result.json` with the scenario, the URL, the build revision, the browser version, every check with its detail, and the captured files.

- Capture the action and the resulting state, not only the final screen. A clip shows the change happening.
- A check that reads pixels from a screenshot proves what the player sees. Report its detail line next to the image.
- Report every `FAIL` line. A failed check is a finding, not a reason to loosen the check.
- Report a scenario's count of checks from the line `<scenario>: <n> of <m> checks passed` that `drive` prints last, which is the count in `result.json`. `run` prints doctor's 7 checks before it, and they are not the scenario's.
- A clip that shows when something happens keeps the clock panel or a dated news line in its picture. When a `crop` leaves both out, the pull request says that the clip shows no clock and where its times come from. Describe only what the clip's frames show: a panel the crop leaves out is not in the clip.
- Headless Chromium renders WebGL through SwiftShader on the CPU. Its frame rate says nothing about the game's frame rate. Never report it as performance.
- `drive frames` is the one scenario that measures frame time. It launches Playwright's own Chromium on the machine's GPU, so it runs only on a machine with a GPU, such as the owner's Mac, and only by name. A sweep leaves it out. In a pylon, which has no GPU and cannot install Playwright's Chromium, `drive frames` prints `frames: did not run, and counts no failure` with the reason and exits with status 0. Where that Chromium is installed but draws on the CPU, it fails. Until the owner runs it, no pull request reports the game's real frame rate. `features/frames.md` says what it reports and how to compare two builds.
- PR media goes to the `pr-media` branch under `pr-<number>/`. Upload only the files the pull request body embeds. Copy a GIF from the evidence folder as it is. Upload a screenshot as a lossy WebP copy at quality 85, and keep the PNG in the evidence folder, where the pixel checks read it. Never commit `.verify/` itself. Add the files to the branch in a separate worktree, so the checkout under test keeps its branch.

```sh
git fetch origin pr-media
git worktree add ../pr-media origin/pr-media
mkdir -p ../pr-media/pr-<number>
cp .verify/evidence/<run>/<clip>.gif ../pr-media/pr-<number>/
ffmpeg -v error -i .verify/evidence/<run>/<shot>.png -c:v libwebp -quality 85 ../pr-media/pr-<number>/<shot>.webp
git -C ../pr-media add pr-<number>
git -C ../pr-media commit -m "media: pr-<number>"
git -C ../pr-media push origin HEAD:pr-media
```

Other workers push to `pr-media` too, and a stage's close rewrites it to a commit that shares no history with yours. If the push is refused because the branch moved, move only your upload commit onto the new tip and push again. A plain `pull --rebase` would replay the pruned history.

```sh
git -C ../pr-media fetch origin pr-media
git -C ../pr-media rebase --onto origin/pr-media HEAD~1
git -C ../pr-media push origin HEAD:pr-media
```

Remove the worktree once the push has gone through.

```sh
git worktree remove ../pr-media
```

Embed each file in the pull request body by its raw URL, `https://raw.githubusercontent.com/ramtinJ95/survive-n-conquest/pr-media/pr-<number>/<file>`.

### Closing a stage

A pull request's media stays on `pr-media` only until its stage closes. The stage's demo summary embeds only its demo set, from `pr-media` under `stage-<n>/`, and the set stays under 15 MB. Build the set with a normal push, like any other upload. To fit a clip into the budget, drop its repeated frames first, because SwiftShader draws fewer frames than the GIF holds. Shorten the clip only if that is not enough.

```sh
ffmpeg -v error -i <clip>.gif -vf "mpdecimate,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=none" -fps_mode vfr stage-<n>/<clip>.gif
```

Once the owner has accepted the demo summary, and only when the orchestrator orders it, `pr-media` is rewritten to one commit with no parent. It keeps everything at the tip except the closed stage's `pr-<number>/` folders. The lease ties the push to the tip you read, so it fails if another worker pushed in between. Then fetch and run the recipe again. Never use a plain `--force`, and never point this at `main`.

```sh
git fetch origin pr-media
old=$(git rev-parse origin/pr-media)
index=$(mktemp -u)
GIT_INDEX_FILE=$index git read-tree "$old"
GIT_INDEX_FILE=$index git rm -r -q --cached --ignore-unmatch pr-<a> pr-<b>
new=$(git commit-tree "$(GIT_INDEX_FILE=$index git write-tree)" -m "media: close stage <n>, pruned from $old")
rm "$index"
```

Push the new commit from a shallow clone of `pr-media`, never from the checkout. The new commit shares no history with `$old`, so a push from the full checkout counts none of the kept media as already on the server and sends all of it. At stage 5's close that pack was 70,579,597 bytes and GitHub refused it with `HTTP 413`, while a shallow push packs the same commit in 236 bytes. In a pylon the push prints `fatal: expected 'acknowledgments', received 'packfile'` and `warning: push negotiation failed; proceeding anyway with push`. Both come from `push.negotiate` in `/etc/gitconfig` and are expected.

```sh
(
  set -e
  shallow=$(mktemp -d)
  trap 'rm -rf "$shallow"' EXIT
  git -C "$shallow" init -q
  git -C "$shallow" remote add origin "$(git remote get-url origin)"
  git -C "$shallow" fetch -q --depth=1 origin pr-media
  git -C "$shallow" fetch -q "$(git rev-parse --show-toplevel)" "$new"
  git -C "$shallow" push --force-with-lease=refs/heads/pr-media:"$old" origin "$new":refs/heads/pr-media
)
```

Report `$old`. GitHub keeps the pruned media reachable by that commit for a while.

## Cleanup

```sh
$V stop
```

`stop` signals only the process recorded in `.verify/state/instance.json`, and only while that port still serves this build. If the recorded process still runs but the port does not serve this build, `stop` keeps the record and refuses, because it cannot prove the process is its own. Otherwise it removes `.verify/state/` and keeps `.verify/evidence/`. It never kills by process name. `run` calls it in a `finally` block, so a failed scenario still tears down.

## Speed

SwiftShader renders every frame on the CPU, so a run's length depends on the machine, and its result must not. Run browser scenarios in a pylon with 6 CPUs and 8 GiB on rj-firebat, and run them one at a time, because two browsers slow each other down.

Headless Chromium starts the next animation frame before SwiftShader has drawn the last one, so about 30 frames wait in a queue and a screenshot waits behind all of them. At 1280 by 720 on rj-firebat a frame takes 220 to 300 ms to draw, and a screenshot of a paused page took 6.6 to 8.4 s. On a 2 CPU pylon a frame took about 1.8 s and a screenshot 29 to 67 s.

The camera scenario's held keys assume a frame of 220 to 400 ms, as on rj-firebat and on the owner's Mac. On a 2 CPU pylon a held key draws only one or two frames, so the camera stops short and its limit checks can fail for a reason that has nothing to do with the camera. The scenario reaches the nearest zoom with the wheel, which does not depend on the frame time: the world of pull request 2.6 has half again as many triangles, a frame takes longer, and 5 seconds of a held `Z` stopped short of the nearest view of 14 meters.

The scenarios take about 1.2 to 1.4 times as long as before that pull request. On the owner's Mac `camera` took 3 minutes 47 seconds against 2 minutes 38, and `hauling` 7 minutes 38 against 6 minutes 1.

Before stage 6, at 483188b on rj-firebat with 6 CPUs, the 33 scenarios but `frames`, driven one at a time against one `launch`, took 3 hours 32 minutes. The longest were `wearing` at 16 minutes, `births` and `clothing` at 15, `readiness` at 12, and `look`, `households`, `orders`, `selecting`, `cold`, and `pairing` at 10 to 11 each. A sweep that runs `drive` for each scenario against one `launch` builds once. `run` builds again for each scenario.

The current numbers are stage 6's sweep at 7ccd33a on rj-firebat with 6 CPUs, in two parts that ran at once, each driving its scenarios one at a time against one `launch`. All 38 scenarios passed every check. Part A ran 18 scenarios in 2 h 16 min 38 s in a pylon with 5 GiB, and part B 20 scenarios in 2 h 48 min 53 s in a pylon with 7 GiB, so the scenarios take 5 h 05 min 31 s in all. Each scenario's time, in minutes and seconds:

- Part A: `wearing` 17:17, `clothing` 19:53, `readiness` 13:08, `look` 12:11, `orders` 13:01, `cold` 11:12, `sowing` 3:48, `frost` 10:17, `window` 0:28, `terrain` 1:47, `camera` 3:58, `clock` 4:22, `swarm` 2:38, `daylight` 2:55, `seasons` 7:18, `settlers` 3:42, `gathering` 3:35, `hauling` 5:08.
- Part B: `births` 18:39, `households` 13:26, `selecting` 12:29, `pairing` 35:47, `harvest` 6:49, `farm-counts` 14:04, `people` 2:42, `aging` 4:22, `growing-up` 5:33, `empty-house` 5:34, `eating` 1:39, `hunger` 9:47, `foraging` 2:03, `hunting` 4:59, `building` 3:20, `storing` 8:36, `firewood` 3:02, `firewood-reason` 2:05, `firewood-year` 7:56, `clothing-reason` 6:01.

`pairing` took 35:47, against 10 to 11 minutes at 483188b. It now drives three pages, and nobody timed each page, so the cause of the rise is not known.

The stage's full sweep that CLAUDE.md asks for is split into parts. Each part runs against its own `launch` in its own builder pylon, and drives its scenarios one at a time. From these times, three parts of about equal time are below. A greedy split put each scenario, longest first, into the part with the least time so far. The longest scenario, `pairing`, sets the floor of a part.

- Part 1, 1 h 42 min 09 s: `pairing`, `readiness`, `look`, `firewood-year`, `storing`, `growing-up`, `aging`, `clock`, `building`, `firewood`, `firewood-reason`, `terrain`.
- Part 2, 1 h 42 min 05 s: `clothing`, `farm-counts`, `households`, `selecting`, `frost`, `harvest`, `clothing-reason`, `hunting`, `sowing`, `settlers`, `daylight`, `foraging`, `eating`.
- Part 3, 1 h 41 min 17 s: `births`, `wearing`, `orders`, `cold`, `hunger`, `seasons`, `empty-house`, `hauling`, `camera`, `gathering`, `people`, `swarm`, `window`. Add `strays`, which took 9:35 and 9:51 alone on rj-firebat with 6 CPUs, and about 10 minutes on its housed page of pull request 7.2, `attacks`, which took about 6 minutes there, `levy`, which took 6:11 and 6:21 alone on rj-firebat with 6 CPUs at 3dd69fe, `palisade`, which took 6:09 alone there at b49efc6, and `breaking`, which drives two pages to day 8 and took 10:22 alone there at b49efc6, to it.

With two parts the sweep takes about 2.5 to 3 hours, as stage 6's did.

Under 12 busy processes beside the browser, at a load average near 18 on rj-firebat, `camera` took 1.9 to 2.7 times as long and `clock` 3.5 times. `camera`'s check `panning stops in a corner of the map` then failed while its legs were 2.5 s of a held `W`, because they drew too few frames to reach the corner. Its legs are now 10 drawn frames each, and under the same load `camera` passed 20 of 20 in 6 min 54 s against 3 min 1 s, `selecting` 40 of 40 in 16 min 21 s against 10 min 22 s, and `readiness` 28 of 28 in 15 min 3 s against 12 min 11 s.

## The frame pacer

Every page that `open` makes runs an init script, `paceFramesToTheGpu`, before the game loads. It replaces `requestAnimationFrame` and `cancelAnimationFrame`, and it wraps `getContext` to find each WebGL2 context. It runs the frame callbacks only once a fence shows that the GPU has drawn the frame before, as a real GPU makes the page wait. With it, a screenshot of a paused page on rj-firebat took 0.18 to 0.42 s, and frames take as long to draw as without it.

What it changes:

- The page starts frames at the rate SwiftShader draws them, not at the rate Chromium would start them.
- The game's frame callbacks receive Chromium's own timestamps, so its 0.1 s cap on a frame's step applies as it would without the pacer.
- On rj-firebat the page runs 3.4 to 4.0 frames a second with the pacer and 2.7 to 3.6 without it. The game's step is capped per frame, so a held key moves the camera somewhat farther with the pacer, and the camera flies a slightly different path.
- It runs all the callbacks of a frame in one go, so microtasks that one callback queues run after the others, not between them as in a browser. The game asks for one callback a frame, through `renderer.setAnimationLoop`.
- The page can change its HTML before the canvas draws the frame that matches it. With a frame of 250 ms, a screenshot taken at once can show the new clock beside the old light, so `screenshot` waits for two drawn frames first.

What it could hide:

- It cannot show how fast the game runs. That was already true of SwiftShader.
- A game that draws through a context the pacer does not find, such as an `OffscreenCanvas` in a worker, is not paced, and its screenshots slow down again.
- A bug that shows only when frames pile up, or that depends on how `requestAnimationFrame` hands out ids, does not show here.

A page whose game stops asking for frames, or loses or restores its WebGL context, does not hang. A fence of a lost context counts as drawn, so the game still gets its frames. `settle`, and so `screenshot` and `still`, fail when the page runs no frame for 60 s. They count frame callbacks, not pictures, so they do not prove that the game still draws. Only a check that compares screenshots proves that.

The clips record what the paced page draws, so a clip shows the frames a player would see, at SwiftShader's frame rate.

## Sandboxes

A sandboxed shell often cannot see or signal a process that an earlier command started. In that case doctor reports `preview pid can be stopped from this shell: ... denied`, and `stop` refuses with the exact `kill <pid>` to run outside the sandbox. Use `run`, which keeps the whole lifecycle in one process, to avoid stranding a server.
