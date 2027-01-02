# Minecraft movement patches

Movement dependencies are pinned in `package-lock.json`. `npm ci` applies these
patches automatically and fails if a patch no longer applies. After upgrading a
patched package, compare its upstream source before rebasing or removing the patch.

## Pathfinder 2.4.5

This is the latest published npm release checked on September 30, 2026. The patch
backports the following changes from PrismarineJS master:

- [Unreachable and partial path results, and idle stop handling](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/375)
  (`84c3bd29a7fb`). An empty failed search must reject; a partial search must keep
  waiting. Calling stop while idle must not cancel the next action.
- [Door and gate waypoint processing](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/372)
  (`e37bff8992dd`). Interaction nodes use the floor center, and opening a door
  does not prevent later waypoints from being processed.
- [Correct placement exclusion block](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/351)
  (`874949196ac1`).
- [Pass the node to GoalBreakBlock.isEnd](https://github.com/PrismarineJS/mineflayer-pathfinder/commit/d69a02904bc8).
- [Diagonal corner cuts and raised diagonal jumps](https://github.com/PrismarineJS/mineflayer-pathfinder/pull/393)
  (`1d4d316f0044`). A diagonal is planned only when both cells beside it are open,
  and a raised block is climbed straight on. The walker can't cut a solid corner,
  so it stood still at every turn of a tunnel one block wide.

Local changes clear a rejected goal, enable wooden doors and fence gates, finish
door interaction state, release jump after placement, and allow escape from lava
while restoring lava avoidance after leaving it. Cave, twisting and weeping vines
are climbed like ladders and vines, as the patched prismarine-physics climbs them.

`GoalLookAtBlock` measures reach from the bot's eye rather than adding eye height
to the target block. The old expression could reject an otherwise visible log
three blocks overhead, even when the bot was standing directly underneath it.

Nothing is written into the local world ahead of the server. A placed block is
there once the server's update shows it, and a dig ends with the server's update
of the dug block (see Mineflayer below). The path the bot is walking is kept
through its own digs and placements (`keepPathOnOwnChanges`), so a tunnel or a
pillar isn't searched for again after every block, and a goal met part way
along that path ends the walk there.

Bridges and pillars are built with dirt and cobblestone (`scafoldingBlocks`).
`scaffoldWithBuildingBlocks` adds a longer list of common building blocks, never
sand or gravel. It is off by default, so planks, logs and glass the bot carries
for something else are not used up.

A closed trapdoor two blocks over a ladder or vine is opened with a click and
climbed through, when the cell above it is free. Any other move through a closed
trapdoor digs it, and one lying closed on the floor is stepped on, not opened.

Composters, cauldrons and hoppers are a floor the bot sinks into a little. A step
on to one costs `hollowCost` (10) more, and digging one costs that on top of the
dig, so a path goes round a single one and over a row of them.

A weight from `exclusionAreasBreak` under 100 is added to the cost of the move
that breaks the block, as the step and place weights are; 100 or more still
keeps the block from being broken.

A walking bot has reached a node within 0.175 of the middle of its block, and a
swimming or climbing one within 0.35.

A swimming bot treads water while it digs, with its head out where it can reach
the block from there. Where it can't, it sinks to the bottom if that is near
enough to dig from, and keeps its depth if it isn't. In water it can stand in
with its head out, it stands.

## Collectblock 1.6.0

The patch adds `bot.collectBlock.landFirst(block)`, which gets the bot on to the
ground, or afloat with its head out of the water, before a dig. How long a dig
takes is fixed when it starts: five times as long off the ground, and five times
again with the head under water. Collecting and `breakBlockAt` call it before
they dig (`timedDig` in `src/agent/library/mining.js`).

Nothing else in the plugin is changed. Collecting goes through
`src/agent/library/mining.js`, not the plugin's `collect()`, and the agent calls
the released `cancelTask()` when an action is interrupted.

## Mineflayer 4.39.0

The former 4.37.1 placement-timeout patch has been removed. The current upstream
implementation detects rejected placement and waits for server responses. A
500 ms timeout and speculative block state would undermine that confirmation.

The 4.39.0 crafting patch confirms modern crafting clicks with authoritative
window snapshots instead of waiting for a result-slot change that the server
may not send. Inventory-grid crafts also confirm the final put-away click,
just as crafting-table crafts do. Original errors retain their stack traces.

Each window keeps its own state id, as the vanilla client does. With one id for
all of them, the player inventory's updates replaced an open chest's or crafting
table's id, and every click in it was answered with a resync that undid it.

The wait for a window to open is `bot.windowOpenTimeout` (4 seconds, from 20) and
`bot.cancelWindowOpen()` ends it at once: a server that won't open a window says
nothing, and the action that asked for it couldn't be stopped while it waited.
Withdrawing from a container is allowed with no empty slot while a stack of the
same item has room.

Fishing exposes a cancellation method that retracts the rod and settles the
pending fishing promise. Call `bot.stopFishing()` before another action takes
ownership of the bot.

Digging waits for the server's block update after sending finish-digging. It no
longer writes speculative air locally, which could resolve collection before the
server broke the block. The update that ends a dig is air, or any other block
with no collision box in place of the one dug: broken ice over water, and a
broken waterlogged block, leave water. A missing confirmation rejects after five
seconds; interruption removes the block listener and settles the pending dig.

## Prismarine-block 1.23.0

Modern block materials can describe tool-tier restrictions such as
`incorrect_for_wooden_tool` instead of mining-speed categories. When a block's
explicit harvest-tool list identifies a matching tool family, resolve its speed
through that family's `mineable/*` table. Keep harvest-tier checks and ineffective
tool speeds unchanged. With the installed 1.21.11 data this changes diamond-pick
obsidian from 75 seconds to 9.4 seconds and iron ore from 4.55 seconds to 0.6.
Enchantments, water and airborne penalties still apply.

## Prismarine-physics 1.11.1

Vanilla lets a player climb cave vines, twisting vines and weeping vines as well as ladders and
ordinary vines. Prismarine-physics only listed `vine`; the patch adds the cave and nether vine block
ids to `isOnLadder` so the bot can climb them. The package is a transitive dependency resolved to
1.11.1 in `package-lock.json`, and `patches/apply.js` applies the patch with the others.

## PVP 1.3.2

Combat follows the current `physicsTick` event. Its stop handler registers before
requesting a path stop, keeps other plugins' listeners, and only clears the goal
belonging to that attack. A delayed stop timeout cannot cancel a newer movement
command. Stopping or force-stopping also invalidates pending attack requests so
they cannot restart combat after interruption.

## Prismarine-item 1.18.0

Modern enchantment components contain registry IDs and levels inside an
`enchantments` field. The getter normalizes them to the name/level array expected
by Mineflayer and prismarine-block, including stored book enchantments. This
prevents enchanted mining tools from throwing during dig-time calculation and
allows callers to distinguish Silk Touch from Fortune.

## Prismarine-viewer 1.33.0

Treat only actual air block names as invisible. A substring check for `air`
also matched every `*_stairs` block, leaving staircases out of screenshots.
The viewer also accepts a `numWorkers` argument, passed through to `WorldRenderer`, so the camera
can use a single meshing worker instead of the default four.

## Protodef 1.19.0

A packet longer than what was read from it is not logged. The log line held the
whole packet in hex and was written for every such packet.

## Applying them

`npm install` and `npm ci` run `patches/apply.js` after installing, which runs patch-package over this folder:
every patch must apply, or the install fails. A patch for an optional dependency left out of the install
(`npm install --omit=optional`, today prismarine-viewer's) is passed over, since there is nothing to patch.
