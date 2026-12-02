# Palisade

The toolbar's `Palisade` tool, on the N key, draws a palisade along a line. A drag runs from the tile where the pointer goes down to the tile where it comes up, snapped to the nearest row, column, or diagonal, and orders a palisade segment on each tile of that line that takes one. Before the release the preview marks each tile of the line green where a segment fits and red where none does, with a thin post over each tile that reads over trees and buildings, and the status line reads `Release to place <n> palisade segments.`, with `<m> tiles of the line take none.` after it when some refuse one, or `1 tile of the line takes none.`. The tiles are checked in line order from the tile the drag went down on, each against the segments that fit earlier in the line, so the last tile that would cut land off from the camp is refused. On the release the status line reads `<n> palisade segments placed.`, with `<m> tiles of the line took none.` when some refused. A segment is a site of one tile for 2 logs and 100 ticks of building work, which one builder does from a tile beside it. Its label and panel are those of a `Palisade site`. A finished segment is a square of stakes with pale points that stops settlers and shamblers. A shambler walks round it through a gap, as the camp's flow field leads it. A finished segment's panel is titled `Palisade`, reads `Segment` `Built`, and holds the `Remove` button, named `Remove the segment`, which takes it down: its tile opens and its logs are lost. Cancel removes a segment that is not finished, as it removes any site. The Stockpiles panel counts the finished segments in a `Palisade segments` row while one stands. A segment counts as a building for the 20-tile rules of the alarm and a stray's spawn.

On seed 7 with `?seed=7&food=1000` and no house, all 8 settlers sleep at the camp and live to the stray of day 7. The scenario chops 32 trees north west of the camp and draws a row of segments 8 tiles south of the camp, in two drags with a gap at (131, 135) between them, and a diagonal of 5 north of it. Every segment lies within 10 tiles of the camp's center, so the stray still comes out at (120, 159), south of the camp. `bun .claude/skills/verify-survive-n-conquest/scripts/palisade.ts 1000 '<orders>' '<stops>'` plays that game in `src/sim` and prints each line's tiles and refusals, each segment's finish, the stray's walk, and at each stop the segments, a site's logs, work, and builders, the stray's place, and a preview's line.

## Sub-features

- `palisade-tool` picks the tool with N and shows it in the toolbar's column of 14 tools, which fits at 960 by 540.
- `palisade-line` snaps a drag to a row, a column, or a diagonal and orders a segment on each tile of it that takes one.
- `palisade-preview` marks the tiles that fit and those that refuse before the release, by day and at midnight, and counts them in the status line.
- `palisade-build` supplies each segment with 2 logs and builds it with one builder, as any site.
- `palisade-panel` reads a segment as a site and as built, and removes a finished one with its `Remove` button.
- `palisade-count` counts the finished segments in the Stockpiles panel.
- `palisade-gap` sends a stray round the palisade through its gap, onto no segment.

## How to get to it (user POV)

- Open the game with `?seed=7&food=1000` and press Space to pause it.
- Press C and drag over the trees north west of the camp to mark them for felling.
- Press N. Drag along the row 8 tiles south of the camp from 12 tiles east of the camp's column, past a tree, to 5 tiles east of it, and read the preview and the status line before you let go. Leave the tile 4 tiles east of the camp's column open as the gap, and drag again from 3 tiles east of the column to 12 tiles west of it.
- Press 4 to run at 8×. The settlers fell the trees and carry 2 logs to each segment, and the segments stand by 11:30 on day 4, a little over 2 minutes into the game at 8×.
- Click a segment while it is a site, and again once it stands. Its panel holds the `Remove` button.
- At 19:12 on day 7, 4 minutes 6 seconds into the game at 8×, a shambler comes out south of the camp. The alarm at 19:54 drops the clock to 1×. Press 4 again. By 22:20 it has turned north toward the gap, and at 23:50 it walks through it to the camp.

## Driving it with verify.mjs

Preconditions:

- `$V doctor` passes, or you use `$V run palisade`, which runs doctor itself.

- **Read the rules first.** The scenario runs `palisade.ts` with `PALISADE_ORDERS` and `PALISADE_STOPS`. `in src/sim the first stray of day 7 walks to the palisade and through its gap, and never stands on a segment` reads its walk: south of the row up to the gap tile, north of it after. `in src/sim every one of the 28 segments stands before the dusk of day 7` reads the finishes.
- **The orders.** Open `?seed=7&food=1000` at 960 by 540 with recording on and `clock: 'paused'`, and take `HIDES_YEAR_VIEW`. Press C and drag between the pixels `aim.ts` gives for the chop area's corners, each of which picks its own tile: `a Chop drag at 08:00 on day 1 marks the trees src/sim marks`. Press N: `the N key picks the Palisade tool ...` reads the pressed button, its key, its title `Palisade (N)`, and the line under the pointer. Take `palisade-1-toolbar.png`. `at 960 by 540 the toolbar holds its 14 tools in one column ...` reads every tool's box, and its detail gives the room above and below the column.
- **The drags.** For each palisade order, press the main button on its first tile's pixel, move to its last, and wait for the line the preview should read, from the line `palisade.ts` gives: `drag <n> ...: before the release the status line counts ...`. On the first drag take `palisade-3-preview.png`: `before the release, by day, the preview marks ...` counts the pure `fits` and `blocks` pixels outside the toolbar. Release: `drag <n>: on the release the status line says how many segments it placed`. `each segment is a site of its own, with its own label` counts the `Palisade site` labels. The first clip starts at the first drag.
- **The site.** Reach 12:00 on day 1 and click the segment (120, 135), 0.75 m over its tile: `... reads it as a site with no log yet`. Reach 10:50 on day 2 and click it again: `the segment's site panel reads its 2 logs, its work, and its one builder`, with `palisade-4-site-panel.png`.
- **Built.** Reach 12:00 on day 4. `a finished segment's panel names it, reads it as built, and holds the button that removes it`, with `palisade-5-built-panel.png`. Clear the selection and take `palisade-6-day.png`: `by day the segment (120,135) stands where there was bare ground` compares its box with `palisade-2-before.png`, and `the Stockpiles panel counts the 28 finished segments` reads the row and no site label left. `palisade-built.gif` ends here.
- **Midnight.** Reach 00:00 on day 5 and take `palisade-7-midnight.png`: `at midnight the segment (120,135) shows against the land 3 tiles south of it` compares the two boxes. Press N and drag across the row without letting go: `at midnight a drag across the palisade previews ...` reads the line and counts the `fits` and `blocks` pixels in `palisade-8-preview-midnight.png`. Press Escape, release, and press Escape again: `Escape before the release orders nothing`.
- **The stray.** Reach 19:55 on day 7: `the news says that a shambler comes from the south` reads the news log kept at each stop. Reach 21:00, where `palisade-gap.gif` starts. At 22:20 click the stray where `palisade.ts` puts it: `... has turned toward its gap`. At 23:50 click it: `... a click on the gap (131,135) selects the stray that walks through it`, with `palisade-9-gap.png`. At 00:10 on day 8: `the stray stands north of the palisade, on the camp's side`. The clip ends here.
- **Removal.** Reach 08:00 on day 8 and take `palisade-10-before-removal.png`. Click the segment (120, 135) and press `Remove the segment`: `... the panel closes and the Stockpiles panel counts one segment fewer`. Take `palisade-11-removed.png`: `the removed segment (120,135) is gone from the picture`. Reach 08:05 and click its tile: `its tile is open ground again ...` needs no panel, and a free slot in `src/sim`.
- **Proof.** Run `$V run palisade`. The evidence holds `palisade-built.gif`, `palisade-gap.gif`, the screenshots of each stop, and `result.json`.

## Gotchas

- A segment counts as a building for the rule that keeps a stray's tile 20 tiles from every settler and building, so a segment farther than about 10 tiles from the camp's center can move the stray's tile, and a wall drawn across the way it came would no longer lie across its new way. The scenario's segments all stand within 10 tiles of the camp's center.
- A refused tile under a tree or a finished segment shows no red on the ground, because the tree or the stakes hide it. The post over it is drawn over them, as the ghost of a building is.
- The stray chases a settler from 23:40, so its panel reads `Attacking a settler` when it walks through the gap. Its chase steps along the camp's flow field while a segment stands on the straight way to its target, so it still goes through the gap.
- 32 trees give 64 logs for the 56 the palisade needs. With fewer, the last segment waits for logs past the dusk of day 7.
- The corner (88, 104) of a larger chop area picks (89, 105) at `HIDES_YEAR_VIEW`, because a tree's crown covers it. `aim.ts` with `picks` fails on such a corner.
