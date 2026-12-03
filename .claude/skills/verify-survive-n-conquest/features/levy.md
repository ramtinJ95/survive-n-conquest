# Levy

The bell is a button at the bottom of the page, left of the toolbar and in the row of the camera hint, named `Ring the bell` with `Bell` and its key V on its face. A ring calls the levy. Every living man of 16 or more whose workplace is not exempt, or who has none, ends his task, puts down what he carries, and walks to the nearest spearmaker's hut that holds a spear. He takes one there, or goes without when none is left, and walks to the camp. A levied man keeps his place at his workplace. He fights the nearest shambler within 15 tiles of the camp's center with his spear, 3 health every 15 ticks within 1.5 tiles, and walks back to the camp when none is on that ground. He stays out at night and eats at the camp. While the levy stands the bell reads `Dismiss`, is named `Dismiss the levy`, and is pressed, and the same button or V dismisses it. Each man then goes back to his old job and keeps his spear. Every workplace's panel has a `Levy` row after `Places`: `Called by the bell`, `<n> levied` while the levy stands, or `Exempt`, beside one button, `Exempt` (named `Exempt from the levy`) or `Call` (named `Call to the levy`). A levied man's panel reads `Levied, walking to fetch a spear`, `Levied, walking to the camp`, `Levied, standing at the camp`, or `Levied, fighting a shambler`, and its `Carries` row `A spear` or `<carried>, spear` once he holds one. The Stockpiles panel shows a `Levied men` row only while the levy stands. The news reads `The bell rang, <n> men called to the camp.` and `The levy is dismissed.`

The scenario opens `?seed=7&food=1000` and gives no house, so every household sleeps at the camp and lives to the first stray of seed 7, at the dusk of day 7. `bun .claude/skills/verify-survive-n-conquest/scripts/levy.ts 1000 '<stops>'` plays that game in `src/sim` with the page's orders and acts and prints the buildings, the stray, each levied man's spear, gather, and fights, and at each stop every settler and shambler.

## Sub-features

- `levy-bell` shows the bell left of the toolbar, inside the page and clear of every other panel at three window sizes, before and while the levy stands.
- `levy-exempt` exempts a workplace from its panel. Its man is not called and works on while the levy stands.
- `levy-call` rings the bell with V, and checks the news line, the bell's new name, and the `Levied men` row.
- `levy-arm` walks each levied man to the spearmaker's hut and back with a spear, and the hut's spears count down.
- `levy-gather` stands the levy at the camp at night.
- `levy-fight` sends the levy out to the stray within 15 tiles of the camp, and kills it there before the dawn.
- `levy-panels` reads a levied man's panel through the night, the workplace panels' `Levy` row, and the Stockpiles panel's `Levied men` row.
- `levy-fit` keeps the tallest settler panel clear of the Stockpiles panel with its `Levied men` row at three window sizes.
- `levy-dismiss` dismisses the levy with a click on the bell after the dawn. The men go back to their old jobs with their spears.

## How to get to it (user POV)

- Open the game with `?seed=7&food=1000`.
- From the camp, press C and click five trees at the forest's edge east of the camp, press P and drag four stockpile tiles south of the camp, and press J and place a spearmaker's hut at the forest's edge. Press C and drag over six trees beyond the hut. Press I and drag a field of 6 by 4 tiles north of the camp, and press O and place a farm between the field and the hut.
- Run at 8×. The hut stands at 11:43 and Ulvar becomes its spearmaker. The farm stands at 12:29 with Merek and Ysa. Click the farm and press `Exempt`.
- At 22:26 on day 7 the news says a shambler comes from the south, and the clock drops to 1×. Press V. Ulvar, Jorrin, and Dorran walk to the hut, take spears by 23:02, and stand at the camp by 23:31. A click on one of them selects his squad, `Levy, first squad`, and a second click his own panel. Merek stays at his spot.
- At 23:34 they walk out to the stray and kill it at 00:14 on day 8, about 12 tiles south of the camp.
- After the dawn at 04:48, Merek cuts the field while the levy stands. Click the bell to dismiss the levy. Ulvar is the spearmaker again, and Jorrin and Dorran carry food with their spears.

## Driving it with verify.mjs

Preconditions:

- `$V doctor` passes, or you use `$V run levy`, which runs doctor itself.
- One page opens at 960 by 540 on `?seed=7&food=1000`, recorded, with `clock: 'paused'`, at 08:00, its first tick.

- **Read the rules first.** The scenario runs `levy.ts` with `LEVY_STOPS`. One check needs the hut's place for Ulvar, the farm's for Merek and a woman, both before 12:30, and 8 spears at the dusk of day 7. Another needs the stray out at 19:12 on day 7, the alarm at 22:26, three levied men without Merek, and the stray's fall at night by a blow, within 15 tiles of the camp and beyond its ground of 4. Nobody dies.
- **The orders.** It takes `LEVY_VIEW`, 36 m over (129, 131) looking east, with `takeForageView`. It aims at every tile of `LEVY_TILES` with `aim.ts`, and every aim must pick its tile. It gives the orders of `LEVY_ORDERS` through the toolbar in that order. They are C and five clicks, P and a drag, J and a click, C and a drag, I and a drag, and O and a click. Each status line must match what `src/sim` made of the same command.
- **The exemption.** At 12:30 on day 1 no site label is left. The hut's panel names Ulvar and reads `Levy Called by the bell`. The farm's panel names Merek and reads `Called by the bell` beside `Exempt`, named `Exempt from the levy`. A click on that button turns the row to `Exempt` and the button to `Call`, named `Call to the levy`.
- **The bell at dusk.** At 19:00 on day 7 the bell reads `Bell`, named `Ring the bell`, not pressed, and no `Levied men` row shows. The Stockpiles panel counts 8 spears in huts. At 960 by 540, 960 by 600, and 1280 by 720, with P pressed so the status line shows, the bell's box lies inside the page and clear of the clock, the Stockpiles panel, the toolbar, the status line, the camera hint, the news, the readiness reading, and the selection. It takes `levy-bell-ring-960x540.png`.
- **Ring it.** At 22:27 the news holds the alarm line. A click selects Merek at the camp. V rings the bell. The news reads `The bell rang, 3 men called to the camp.`, and a separate check needs the line dated 22:27, the minute on the clock. The bell reads `Dismiss`, named `Dismiss the levy`, pressed. Merek's panel reads as before, Job `Farmer` and not levied. The `Levied men` row reads 3. The farm's panel reads `Exempt` with `Call`, in `levy-exempt-farm.png`. The hut's panel reads `1 levied` and still `Places 1 of 1`. The bell's layout is measured again at the three sizes, and it takes `levy-bell-dismiss-960x540.png`. The clip starts at the press of V.
- **Follow a levied man.** At 22:51 a click on Dorran on his walk to the hut selects his squad, `Levy, first squad`, and a second click selects him, and his panel reads `Levied, walking to fetch a spear` and `Carries Nothing`. At 23:03 he reads `Levied, walking to the camp` and `A spear`, every levied man holds a spear in `src/sim`, and the Stockpiles panel counts 5 spears. At 23:33 he reads `Levied, standing at the camp`, every levied man stands on the camp's ground in `src/sim`, and it takes `levy-gathered.png`. At 23:45 he reads `Levied, fighting a shambler`, with the stray within 15 tiles of the camp.
- **Wounded.** At 00:10 on day 8 his panel reads `Health 8 of 10, wounded`, in `levy-levied-panel.png`. At the three sizes, with the `Levied men` row shown, `measurePanels` fills a copy of the settler panel with its longest readings, and the copy must start below the Stockpiles panel and show every row. A click on the stray reads `Attacking a settler` and `9 of 15`.
- **Killed.** At 00:15 the stray's panel is closed, `src/sim` has no shambler, and the news names no death. The `Levied men` row still reads 3, in `levy-stockpiles.png`. The clip ends here.
- **Dawn.** At 04:49 a click selects Merek on his way to the field, Job `Farmer` and not levied. The bell still reads `Dismiss the levy`, and every levied man stands at the camp in `src/sim`.
- **Dismiss it.** At 05:30 Merek's panel, still open, reads him cutting the field while the `Levied men` row shows. A click on the bell dismisses the levy. The news reads `The levy is dismissed.`, with a separate check on its date, 05:30. The bell reads `Bell`, named `Ring the bell`, not pressed, and the `Levied men` row is hidden.
- **Back at work.** At 06:00 Ulvar's panel reads Job `Spearmaker`, a spearmaker's words, and `A spear`, and nobody is levied in `src/sim`. At 06:45 Dorran's panel reads the Job it read while he was levied, no `Levied` words, and `1 food, spear`.
- **The clip.** `levy-night.gif` runs from the press of V at 22:27 to 00:15, cropped by `LEVY_CLIP` to the whole clock panel with the bell, the camp, the hut, and the ground south of the camp. It is decimated to at most 80 frames, so a stop passes in one frame and the clip keeps one frame of every few. The clock in each frame gives its time.
- **Proof.** Run `$V run levy`. The evidence holds the clip, the screenshots, and `result.json` with every check, including `no page errors`.

## Gotchas

- Every click on a settler aims at the place `levy.ts` gives for that stop, 0.4 m over the ground, and checks the panel's title. At the camp at night the settlers stand about 15 pixels apart at `LEVY_VIEW`. The scenario closes the open panel before each new click, because the selection panel's right edge at about x 332 covers settlers west of the camp.
- The farm stands in front of the hut from `LEVY_VIEW`, and a click low on the hut's roof selects the farm, so the hut's points lie 2 to 2.8 m over its middle, near the top of its 3 m box.
- From 05:00 Merek cuts on (129.5, 124.5), inside the camp's box from this camera, where a click selects the camp. The scenario selects him at the dawn, at the camp's edge, and keeps his panel open.
- The news dates each line by the tick before its frame. A bell rung on a paused page at the first tick of a minute reads one minute early, so the scenario checks the words and the date apart.
- The page gives no house, so nobody is judged at a house when the bell rings, and Merek's night at the camp is the same before and after the bell.
- The stray falls about 12 tiles south of the camp, far from the fire, so at night the clip shows the fight dimly and no check counts its red.
- A levied man whose foe has fallen walks back to the camp and reads `Levied, standing at the camp` all the way, because the levy's state is `Standing` once he has reached the camp the first time. At 00:15 the men are 10 tiles south of the camp's center.
- The alarm drops the clock to 1× at 22:26, one minute before the bell's stop, so the page stands at 1× there, as `levy-exempt-farm.png` shows. The next `reach` presses 4 again.
