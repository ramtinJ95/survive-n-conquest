# Gates

A finished palisade segment's panel has a `Gate` row, `No` with the button `Make` (`Make a gate`) or `Yes` with `Wall up` (`Wall up the gate`), and on a gate a `Doors` row, `Open` with `Close` (`Close the gate`), or `Closing` or `Closed` with `Open` (`Open the gate`). A gate is open when it is made. Settlers walk through an open gate, and shamblers strike it as a segment, open or closed. The divide test counts an open gate as open, so with a gate in it a ring can close: the drag across a ring's last tile is refused before the gate and accepted after it. A close waits until no settler stands on the gate's tile, reading `Closing` until then, and is never refused. The Stockpiles panel counts `Gates <n>` under `Palisade segments`, which counts the gates too. Every gate wears a pale lintel, `#f4efe0`, unlit and drawn past the fog; a closed gate also wears a pale bar across its stakes, and an open gate has no middle stakes. A plain segment wears neither. A line of unfinished segment sites that touch by side or corner wears one label, `Palisade line of <n> sites`, reading the line's logs and work. A segment that falls becomes a `Palisade site` again, which settlers supply and build. By day a settler without a job repairs a damaged segment: `Walking to fetch a log to repair the palisade`, `Carrying a log to repair the palisade`, `Repairing the palisade`, 50 ticks, back to `40 of 40`. A settler on land a closed gate cuts off reads `Shut out by a closed gate`.

On `?seed=7&food=1000` with no house, `palisade`'s page, the scenario chops trees west of the camp, lays a stockpile of 2 tiles inside the ring, and draws four lines of the Palisade tool round the camp, 4 tiles out, from (123, 123) to (131, 131): 31 segments, its last tile (123, 124) refused because it would cut the camp off. On day 4 the player makes (125, 131) of the south side a gate, and a drag across (123, 124) closes the ring. Settlers come and go through the gate for logs. At 20:14 on day 7 the player closes it while Ysa, the last in, stands on it; it reads `Closing` at 20:15 and `Closed` at 20:16. The stray of day 7 comes out at (119, 163), breaks (127, 131) of the south side from 00:41 on day 8, and it falls at 03:43; the settlers build it again by 06:17. On day 9 at 02:00 the player removes (128, 131) beside the segment that night's stray strikes, so it walks in there, and at dawn Merek repairs (127, 131) with a log. `bun .claude/skills/verify-survive-n-conquest/scripts/gates.ts` plays the same game in `src/sim` and prints every reading the scenario checks.

## Sub-features

- `gates-line-label` hangs one label over the ring's line of sites.
- `gates-divide` refuses the ring's last tile before the gate and accepts it after.
- `gates-switch` makes a gate from the segment's panel and reads `Gate` and `Doors`.
- `gates-through` lets settlers stand on and cross the open gate by day.
- `gates-closing` reads `Closing` while a settler stands on the gate, then `Closed`.
- `gates-look` tells a gate from a segment, and open from closed, by day and at night.
- `gates-break` sends the stray to the closed ring, where it breaks a segment, which falls and is built again.
- `gates-repair` has a settler repair a damaged segment with a log in 50 ticks.

## How to get to it (user POV)

- Open the game with `?seed=7&food=1000` and press Space to pause it.
- Press C and drag over the trees north west of the camp, (90, 104) to (102, 124), and again over (90, 125) to (106, 133). Press P and drag (125, 124) to (126, 124) for a stockpile.
- Press N and drag the ring 4 tiles round the camp: (123, 123) to (131, 123), (131, 124) to (131, 131), (130, 131) to (123, 131), (123, 130) to (123, 124). The last line places 6 of its 7 tiles: (123, 124) would cut the camp off.
- Press 4 for 8×. The segments stand by 16:00 on day 4, 2 min 6 s in. Click (125, 131) and press `Make`. Press N and drag over (123, 124): the ring closes.
- By day settlers walk out through the gate for logs and back (day 7 09:52, 3 min 50 s in, two stand on it).
- At 20:14 on day 7, 4 min 7 s in, click the gate and press `Close`: `Closing`, then `Closed` once the last settler steps in.
- At 21:30 the news says a shambler comes from the south, and the clock drops to 1×. Press 4. From 00:41 on day 8 it strikes (127, 131); at 03:43 the segment falls. At dawn settlers build it again (06:17). Press `Open` on the gate in the morning.
- The next night's stray strikes (127, 131) again. Remove (128, 131) at 02:00 on day 9, and at dawn (05:23) a settler repairs (127, 131) with a log.

## Driving it with verify.mjs

Preconditions: `$V doctor` passes, or use `$V run gates`.

- The scenario runs `gates.ts` with `GATES_ORDERS` for `GATES_STOPS` and checks the page against it at each stop. It gives every order at 08:00 on day 1 or at a `reach` stop, waits for each status line before it reads what the order made, reads the news log at every stop, and takes every check from a paused frame.
- `gates.gif` joins two spans of the video: settlers through the open gate on day 7 from 09:40 to 09:57, at 1×, and the stray at the closed ring from 23:30 on day 7 to its first blows at 01:00 on day 8, at 2×. It is cropped to the clock and the ring and decimated to at most 70 frames.
- The pale-pixel checks count `GATE_PALE` pixels in `GATE_BOX` round the gate and round the plain segment (129, 131), by day and at night.
