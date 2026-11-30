# Strays

From the night of day 4, a shambler comes out of the wild at dusk on the nights the seed draws: 1 night in 3 in spring, 1 in 2 in summer, every night in autumn and winter, and 2 strays on 1 winter night in 3. It comes out on a tile 30 to 40 tiles from the camp with a walk to it and no settler or building within 20 tiles, walks toward the camp at 0.5 tiles a second along the camp's flow field, and stands on the last tile of that walk, beside the fire. The first time in a night that a shambler comes within 20 tiles of a settler or a building, the news says `A shambler comes from the <side>.`, naming one of eight sides of the camp, and the clock drops to 1× if it runs faster. At dawn it turns back along the way it came, toward the tile it came out on, loses 1 of its 15 health every 30 ticks of daylight, and is gone 450 ticks after the dawn. It attacks nobody yet. A shambler is a deep red cone a head taller than a settler, with a pale head. A click on it selects it, and its panel reads its health and whether it walks to the settlement or turns back.

On seed 7 the first stray comes out at the dusk of day 7, 19:12. Days 4 to 6 are summer, and their draws bring none. The settlers of a new game with no orders die out at the dusk of day 6, so the scenario opens with `?seed=7&food=1000`. `bun .claude/skills/verify-survive-n-conquest/scripts/strays.ts 1000 '<stops>'` plays that game in `src/sim` and prints the stray's tile, alarm, turn, and fall, and at each stop its state, health, and place. `bun scripts/strays-year.ts --food 1000` prints the same year's strays as a table.

## Sub-features

- `strays-out` puts a shambler out at dusk on the tile the rules draw, with 15 health, walking to the settlement.
- `strays-walk` walks it toward the camp, where it stands beside the fire.
- `strays-alarm` writes the alarm's news line with its side, once a night, and drops the clock to 1×.
- `strays-panel` selects a shambler with a click and reads its health and what it does.
- `strays-dawn` turns it back at dawn toward the tile it came out on.
- `strays-fall` takes 1 health every 30 ticks of daylight and removes it 450 ticks after the dawn.

## How to get to it (user POV)

- Open the game with `?seed=7&food=1000`, or give orders that keep the settlers fed past day 6.
- Press 4 to run at 8×. At 19:12 on day 7 the shambler comes out south of the camp, about 37 tiles away, in the opening view.
- At 22:03 the news reads `Day 7, 22:03. A shambler comes from the south.` and the clock drops to 1×. Press 4 to run at 8× again.
- Click the shambler to read its panel. It reaches the camp at 01:19 on day 8 and stands beside the fire.
- At dawn, 04:48, its panel reads `Turning back`. Its health falls by 1 every 30 ticks, and it falls at 08:24 on day 8, 4 minutes 23 seconds into the game at 8×.

## Driving it with verify.mjs

Preconditions:

- `$V doctor` passes, or you use `$V run strays`, which runs doctor itself.

- **Read the rules first.** The scenario runs `strays.ts` for its stops. The check `src/sim puts the first stray of seed 7 out at the dusk of day 7, sounds the alarm, turns it at dawn, and fells it in daylight` needs the stray out at 19:12 on day 7, an alarm, the turn at 04:48 on day 8, and the fall 450 ticks after it.
- **Before dusk.** Open `?seed=7&food=1000` at 960 by 540 with recording on and `clock: 'paused'`, reach 19:00 on day 7, and click the stray's tile at `STRAYS_VIEW`, the opening view, with `aim.ts`. `before dusk a click on the tile the stray comes out on selects nothing` needs no panel. The clip starts here.
- **Out at dusk.** Reach 19:13 and click where `strays.ts` puts the shambler, 0.75 m over its tile. `at the dusk of day 7 a shambler stands on that tile, and its panel reads its health and that it walks to the settlement` needs `Shambler`, `Walking to the settlement`, and `15 of 15`. The panel stays open through the night, so the clip follows it.
- **Walking.** Reach 21:00. `the selected shambler walks toward the camp at 0.5 tiles a second, and the panel follows it` reads the same panel, and `src/sim`'s distance walked no more than 0.5 tiles a second allows. `no alarm sounds before the shambler comes within 20 tiles of a settler` reads no shambler line in the news.
- **The alarm.** Reach 22:04 with `speedAgain: false`, so the drop stays in place. `the news says that a shambler comes and from which side` needs the line `strays.ts` gives, and `the alarm drops the clock from 8× to 1×` needs `Speed 1×` pressed.
- **At the camp.** Reach 01:30 on day 8 at 8×. `the clock stays at the speed the player sets after the alarm, and the alarm sounds once that night` needs `Speed 8×` pressed and one shambler line. `the shambler reaches the camp and stands beside its fire at night, still walking to the settlement in its panel` needs the panel and a tile whose next step is the camp's.
- **Dawn.** Reach 04:49. `at dawn the shambler turns back, its health still full` needs `Turning back` and `15 of 15`.
- **Daylight.** Reach 07:00. `in daylight it loses health on its way back toward the tile it came out on` needs the health `strays.ts` gives, below 15, and a place nearer that tile than at dawn. `by day the shambler shows in its deep red where src/sim puts it` counts at least 10 pixels of `UNIT_COLORS.monsters` in the 20-pixel box around its point.
- **Its fall.** Reach 08:25. `it falls 450 ticks after the dawn: its panel closes and no shambler is drawn where it fell` needs no panel and no monster red around the point where `strays.ts` put it at its fall. `strays-night.gif` cuts the video from 19:00 to here, decimated to at most 160 frames, 640 wide at most, so the stage's demo set can take it.
- **Close up at night.** Open a second page, zoom with the wheel by `STRAYS_CLOSE.wheel` and drag the view by its pan, reach 01:30 on day 8, and take `strays-night-beside-settlers.png`. Click the shambler. `at night beside the settlers at the camp a click on the shambler selects it` needs its panel, and `strays-panel.png` shows it.
- **Proof.** Run `$V run strays`. The evidence holds `strays-night.gif`, the screenshots of each stop, and `result.json`.

## Gotchas

- `reach` presses the speed key again when the alarm drops the clock to 1× on the way, as a player who has read it does, so a scenario that runs past a night with a stray still reaches its stops at 8×. The alarm stop passes `speedAgain: false` to read the drop.
- The draw of the nights and of the tiles has its own streams of the seed, so a game's settlement decides only which tiles qualify. A settlement with houses or farms in the south draws another tile, and the stops of `strays.ts` follow the page only for `?seed=7&food=1000` with no orders.
- At night a settler's yellow goes as dark as the land. The shambler's pale head still reads, and beside the fire its red is lit.
- The stray stands on the last tile of its walk, beside the fire, not on the camp's own tile, so it does not stand in the flame.
