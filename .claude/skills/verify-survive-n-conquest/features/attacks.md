# Attacks

A shambler out at night attacks the nearest settler outside a house within 8 tiles of it: it walks to the settler and strikes 2 health every 20 ticks while it stands within 1 tile. A settler has 10 health. When a shambler attacks on the camp's ground, within 4 tiles of its center, the camp wakes: every adult at the camp fights it with fists, 1 health every 30 ticks, and everyone younger than 16 walks to the far edge of the camp's disc from it. A settler at 0 health dies, killed by a shambler. A shambler at 0 health is gone, and the camp goes back to its spots. At each dawn every living settler heals 2, up to 10. A settler inside a house is never attacked. The settler's panel reads `Fighting a shambler` or `Keeping away from a shambler` while the camp is awake, a `Health` row of `<h> of 10, wounded` while it lives wounded, and `Killed by a shambler at <age>` once a shambler killed it. The shambler's panel reads `Attacking a settler`, and the news names the dead: `<name> was killed by a shambler.`

The scenario opens `?seed=7&food=1000&settlers=m30,w28,w9,m7;m26,w25;m24,w23;m22,w21` and gives no orders, so all 10 settlers sleep at the camp, a girl of 9 and a boy of 7 among them. `bun .claude/skills/verify-survive-n-conquest/scripts/attacks.ts '<settlers>' 1000 '<stops>'` plays that game in `src/sim` and prints the camp's waking, each blow, the deaths, the heals, and at each stop every settler and shambler. The [Strays](./strays.md) scenario proves the same night on a page where every household has a house.

## Sub-features

- `attacks-wake` wakes the camp when the shambler attacks on its ground: the adults fight it and its panel reads `Attacking a settler`.
- `attacks-young` walks the young to the far edge of the camp's disc from the shambler, reading `Keeping away from a shambler`.
- `attacks-wound` takes 2 health at each blow, and the settler's panel shows its health while it is wounded.
- `attacks-fall` takes the shambler off the map when the fists bring it to 0, at the camp at night.
- `attacks-heal` heals each living settler 2 at each dawn.
- `attacks-death` kills a settler at 0 health: the news names it, and its panel reads `Killed by a shambler at <age>`.

## How to get to it (user POV)

- Open the game with the settlers setting above and food enough to live past day 6, give no orders, and press 4 for 8×.
- The stray of day 7 comes out at 19:12 south of the camp and reaches it after midnight. At 00:50 on day 8 the camp wakes. Zoom in on the camp and press 1 to watch at 1×.
- Click the man of 24, Jorrin, at his spot before 00:51, and keep his panel open: he is struck to 8, 6, and 4 at 00:54, 01:04, and 01:13. The adults kill the stray at 01:17.
- After the dawn at 04:48 his panel reads `6 of 10, wounded`. On the night of day 8 the next stray strikes him at 00:41 and 00:50 and kills him at 01:00 on day 9. The adults kill that stray at 01:03.

## Driving it with verify.mjs

Preconditions:

- `$V doctor` passes, or you use `$V run attacks`, which runs doctor itself.

- **Read the rules first.** The scenario runs `attacks.ts` for its stops. `in src/sim the stray of day 7 wakes the camp, strikes the man of 24 three times, ...` needs the camp awake, Jorrin's healths 8, 6, 4, 4, 2, 0 in that order, his heal to 6, his death by a shambler, and both strays killed at the camp at night.
- **The camera.** It opens at 960 by 540 with recording on and `clock: 'paused'`, takes `HIDES_YEAR_VIEW`, where `strays` gives its orders, wheels `NIGHT_CLOSE.wheel` more at the middle of the page, and drags the view to look at `NIGHT_CLOSE.target`, so the camp and its far edge stand below the readiness panel of autumn. `nightClose()` gives the drag, from the pans `aim.ts` gives at the closer zoom, and the view `aim.ts` aims at. Every click aims at a unit's place from `attacks.ts`, 0.4 m up for a settler and 0.75 m for a shambler.
- **The camp wakes.** From 00:40 on day 8 every stop runs at 1×, which the clip `attacks-night.gif` records. At 00:51 a click on Jorrin at his spot reads `Resting at the camp` and no `Health`. At 00:52 his panel reads `Fighting a shambler`, and a click on the shambler reads `Attacking a settler`. A click on the girl reads `Keeping away from a shambler`. Then a click selects Jorrin again.
- **The young walk away.** At 01:10, in `src/sim`, both children stand on the edge of the disc, 2 tiles from its center, within 45 degrees of straight across from the shambler. The check pairs that with the girl's panel at 00:52.
- **Wounded.** At 01:15 Jorrin's panel reads `Health 4 of 10, wounded`, in `attacks-wounded-panel.png`. A click selects the shambler, and `attacks-3-fight.png` counts its red by the fire, with `MONSTER_BY_FIRE`, since at night it reads near (45, 0, 5), too dark for `UNIT_COLORS.monsters`.
- **The stray falls.** At 01:20 the shambler's panel is closed, and the 20-pixel box where it fell holds no monster red, against 10 or more at 01:15. The clip ends here.
- **Healed.** At 01:30 a click on Jorrin, back at his spot, reads `4 of 10, wounded`, and at 04:49 the same panel reads `6 of 10, wounded`.
- **Killed.** At 01:01 on day 9 the news reads `Day 9, 01:00. Jorrin was killed by a shambler.` and his panel `Killed by a shambler at 27`, with no `Health` row, in `attacks-news-death.png`.
- **The same night with a house.** `attacks-unhoused-night.png` is the camp at 01:00 on day 8, from the camera `strays` takes `strays-housed-night.png` at the same minute.
- **Proof.** Run `$V run attacks`. The evidence holds `attacks-night.gif`, the screenshots of each stop, and `result.json`.

## Gotchas

- The adults stand within a fraction of a tile of each other while they fight, too close to click one apart. The scenario selects Jorrin while he stands apart at his spot and keeps his panel open, since a settler's selection lasts through his death.
- The settlers age 5 years in a game year, so the man of 24 is 26 on day 8 and dies at 27.
- The camp wakes in the tick the shambler comes onto its ground, and the settlers turn to fight one tick later, so at 00:51 they still rest at their spots.
- At night a settler's yellow goes as dark as the land, so no check counts tunics. The shambler's red by the fire reads near (45, 0, 5): in the first run the box where it fought held 175 pixels of `MONSTER_BY_FIRE` at 01:15 and 0 at 01:20, and 0 of `UNIT_COLORS.monsters` at either.
- Day 8 is in autumn, so the readiness panel stands over the top middle of the page. The view keeps the camp below it.
