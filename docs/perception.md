# Perception

Mineflayer is sent every block of every loaded chunk and every mob the server tracks, walls or no walls.
Perception answers **what the bot in this spot has seen and heard**: the blocks and mobs a straight line
from its eyes reaches, and the sounds the server sent. It is a module of its own, in
`src/agent/perception/`, for whatever needs to know that: a search that should not find ore through stone,
a map or a memory that should hold only what was in view, a reflex that should not react to a mob behind a
wall.

Perception has no setting and nothing to turn on: it does nothing until something makes one. It reads the
world and sends nothing to the server.

This is not the map's prompt block, which is also called perception (`topography_perception`): that one is
the Cartography service's description of the land. This one is the bot's own eyes and ears, worked out in
the bot.

## The Rules of Sight

Whoever makes a perception gives it the rules to see under (`rules.js`, `sightRules`):

| Rule | Strict value | Other values |
|---|---|---|
| `sight` | `"rays"`: a straight line from the eye reaches the block | `"open_face"` (any block on screen that touches a cell sight passes through), `"all"` (every loaded block) |
| `players_through_walls` | `"nametag"`: a standing player's name tag shows through walls when on screen | `true`, `false`: perception sees a player only as it sees a mob. `true` is left to the caller: fair play's searches find a player through walls under it |
| `fov_degrees` | `70`: a 16:9 screen 70° tall, about 102° across | `30` to `110`, or `360` for all around |
| `sight_distance` | `"server"`: whatever is loaded | a number of blocks |
| `entity_distance` | `64` | blocks |
| `hearing_radius` | `16` | blocks |

`sightRules()` gives the strict ones, what a survival player's own eyes and ears give them;
`sightRules({ fov_degrees: 360 })` changes one by name. A rule that doesn't exist, or a value it can't take,
is an error when the rules are made.

## What It Answers

`createPerception({ bot, rules, memory })` gives one bot's perception.

| Call | Answer |
|---|---|
| `blockAt(pos)` | The block the bot knows there: the live one for a cell it touches or sees now, a stand-in from memory for one it saw before, else `null` |
| `believedAt(x, y, z)` | The same for route planning, which also needs "known to be empty" told from "never seen" |
| `findBlocks(options)` | Mineflayer's `findBlocks` options; the known matching blocks, nearest first |
| `entities()` | The mobs and players the bot perceives. One that just slipped out of view stays for 3 seconds, standing where it was last seen |
| `seesCell`, `seesFace`, `seesEntity`, `seesPoint` | What is in view this instant |
| `heard(options)`, `onHeard(listener)` | Recent sounds, as "zombie (north-east, close)": a direction and a rough distance, never coordinates |
| `start()`, `stop()` | Start listening for sounds; end the perception for good and remove its listeners. A stopped one can't be started again: make a new one |

**How sight works.** A block is seen when a straight line from the eye reaches one of its faces without
passing through a full, opaque block. Glass, leaves, water, slabs, stairs, fences and chests are seen
past. A cell the client has no chunk for stops sight. With a `fov_degrees` under 360 the line must also
fall on the screen that a player facing the bot's way would have. The cells the bot's body touches are
known without looking.

**Memory.** `memory` is optional: something that keeps what the bot saw before. Perception tells it of each
block it is asked about and sees, and answers from it for a cell out of view, exactly as the cell was last
seen: the live world is never read for it, so the bot can't learn that a crop ripened or a chest went
while it wasn't looking. A memory has `get`, `recall`, `sawOpen`, `observeBlock` and `observeCell`, and may
have `hidesState` and `keepsState`; what each does is at `createPerception` in `perception.js`. A memory
that keeps the state each block was seen in says so with `keepsState`, and a search for a block in a
state (ripe wheat, a lit furnace) then finds the ones remembered in it.
Without one the bot knows only what it touches and sees now. [World memory](world-memory.md) is one.

## The Files

| File | What it is |
|---|---|
| `rules.js` | The rules of sight, their strict values, and the check of a changed one |
| `sight.js` | The geometry: can a straight line from the eye reach this block, point or mob, and is a point on the screen? Pure, no mineflayer |
| `block_scan.js` | A fast read of chunk data, for `perception.js` |
| `perception.js` | **The boundary.** It reads raw world data and returns only what touch, sight, memory and hearing allow |

It imports only the edition seam, `src/agent/edition/`: the three things it reads below mineflayer's `bot`,
which are shaped by the game and not by mineflayer. Those are how block states are numbered, how a chunk
section lists its blocks, and which sound packets the server sends. `java.js` holds the answers for Java
Edition, so a change in the game's data is met in that one file.

## For Developers

- **`block_scan.js` hands out raw cells,** ones the bot may have no way of seeing. `perception.js` puts every
  cell through the rules before returning anything.
- **What depends on the game's data is asked of the edition seam,** never read from game data, chunks or
  packets in this folder.
- **A search has a time budget** (`searchBudgetMs`, 200 ms), a safety net for huge searches. The clock is read
  before each 16-block section and every 16 matching cells inside one. A search cut short answers with the
  nearest it found in the part it scanned, counts it (`stats().searchesCut`), and says so in the log at most
  once a minute. The sections within 8 blocks of the search's centre are always searched in full, so a busy
  machine can't leave the bot blind to what is beside it.

Its unit tests are in `tests/perception/`, and the edition seam's in `tests/edition/`, on small worlds built by
hand (`tests/helpers/fixture_world.js`); `perception_imports.test.js` fails when a file here imports anything but
the edition seam. `npm test` runs every `tests/**/*.test.js`.
`node tests/live/perception_smoke.js` runs perception on a real 1.21.11 server: it needs
`MC_TEST_SERVER_JAR`, and makes no model calls. It is written on the live stage (`tests/live/stage.js`), which
starts the server and builds a scene from its console through methods that say what to build, not how an
edition's console writes it. Today the stage has Java Edition; a stage for another edition gives the same
methods, and the scene runs there unchanged.
