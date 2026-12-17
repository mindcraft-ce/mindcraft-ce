# World Memory

World memory lets the bot remember the world the way a player who has been there does: what it saw and
where, what was in the chests it opened, which places it found, the ways it has walked, and whether a place
is as it left it.

Without it, the bot remembers nothing out of view. With it, the bot can answer "where is the iron?" and
say "two chests are gone" when it comes home.

- [Turning It On](#turning-it-on)
- [What the Bot Remembers](#what-the-bot-remembers)
- [What the Model Can Ask](#what-the-model-can-ask)
- [Noticing Changes](#noticing-changes)
- [Is It Fair?](#is-it-fair)
- [Speed and Size](#speed-and-size)
- [Known Limits](#known-limits)
- [For Developers](#for-developers)

## Turning It On

World memory is **off by default**. To turn it on, in `settings.js` (a profile can override it):

```javascript
"world_memory": true,
```

With it off, nothing here runs: the bot knows only what it touches and sees now, and has no `!recall`.

It works with `fair_play` on or off. Either way it records only what was in view: it sees through
[perception](perception.md), which never sees through a wall.

- **With fair play on,** memory sees as fair play does (its field of view and rules of sight), and fair play
  sees with memory's perception. A search such as `!searchForBlock` then finds what the bot remembers as well
  as what it sees now, and one that finds nothing points the model at `!recall`.
- **With fair play off,** memory sees all round the bot, as nothing then turns the bot to look. The bot's
  searches, reach and commands are the stock bot's, and what it remembers is asked for with `!recall`.

Memory is kept per world and dimension, under `bots/<name>/memory/`. The Nether never mixes with the
overworld, and one world's places are never looked for in another. A world is known by its seed, as the server
shares it, not by the server's address, so a world opened to LAN keeps its memory though it gets a new port
every session. The `world_id` setting names a world instead; only a server that hides its seed is told apart
by its address. Deleting the folder makes the bot forget.

## What the Bot Remembers

| Layer | What it holds | Example |
|---|---|---|
| **Cells** | Every block the bot has seen, by name, in 16-block cubes | "sand, 30 blocks north" |
| **Things** | Single objects a player uses, with their state and when they were last seen: containers, workstations, doors, beds, signs, portals, spawners, ores | "an oak door, open, seen an hour ago" |
| **Contents** | What was in a container, taken when the bot opens it and again when it closes it. A shelf has no lid: what stands on it is taken whenever its front is in view, and a shelf seen only from behind, beside or above is one of unknown contents | "chest: iron_ingot 30, bread 6" |
| **Fields and herds** | Per area: how many plants of a crop and how many were ripe; which animals and how many | "wheat x12, 5 ripe", "cow x4" |
| **Trail** | Where the bot has walked, as spots joined by links that can be routed over | "about 40 seconds on foot by a way you know" |
| **Places** | Sites it found (things a player uses, close together), and spots it was given a name for | "the base: chest 4, furnace 2, red_bed 1" |
| **Changes** | Short notes for when a place is not as it remembers it | "Gone: chest 2. New: oak_planks 42" |

How it behaves:

- **Memory is a belief, not the truth.** A chest emptied while the bot was away is still remembered full
  until the bot opens it again. A furnace someone removed is still "there" until the bot looks.
- **A double chest, a bed and a door are each one thing,** as they are to a player.
- **Something seen to be gone is marked gone, not deleted,** so the bot can say what used to be there.
- **A place needs no one to save it.** Chests, workstations, beds, doors and signs close together become
  a site as soon as they are seen. It can be named later with `!namePlace`.
- **The trail is recorded, not yet followed.** It tells the model how long a walk is by a way the bot knows.
  Travel plans its walks as before.

## What the Model Can Ask

The model never sees the store. It asks short questions and gets short answers, so the prompt stays small
however much the bot remembers.

| Command | What it does |
|---|---|
| `!recall(what)` | What the bot remembers, nearest first. `what` can be a block type (`sand`, `iron_ore`), a kind of thing (`chest`, `door`, `bed`, `containers`), an item (`iron`, answered from the containers it opened and the shelves whose fronts it saw), an animal (`cow`), a crop (`wheat`), a place name, or `changes` |
| `!places` | The places it knows, nearest first, and what is at each |
| `!namePlace(name)` | Names the place the bot is standing in: a site it found, or just this spot. A place that already has a name keeps it, and the new name is a spot of its own beside it |

An answer says where, how far and which way, how long ago, and, when the trail joins the bot to the spot,
how long the walk is:

```
IN CONTAINERS YOU LOOKED INTO
- chest at 4, 70, 0: iron_ingot 30 (looked 10 minutes ago), 18 blocks east, about 4 seconds on foot by a way you know
```

With [Cartography](https://github.com/milkucha/cartography-service) on, a spot asked of `!recall` as `"x z"` is
passed on to the map's `!mapRecall`, which tells what the ground there was like.

The commands are listed to the model only while world memory is on.

## Noticing Changes

When the bot looks at a place again and what it sees differs from what it remembers, the differences are
gathered into one note per place:

> Noticed at the base: Gone: chest 2. New: oak_planks 42, glass 6.

A note is added once to the result of the action the bot was doing when it noticed, and kept in a short
log that `!recall("changes")` shows. It states what was seen and carries no instruction.

| What the bot sees | Reported? |
|---|---|
| A remembered block is now a different block, or gone | Yes, whichever side it is seen from |
| A block where the bot had seen empty space | Yes: it appeared |
| More of the same kind of block, first seen in the same look and touching one that appeared | Yes, counted with it: it is the rest of the new wall |
| Any other block the bot simply had not seen before | No. It is newly seen, not changed |
| A chest, door or other thing it never recorded, in a place it had looked over on an earlier visit | Yes, as "first seen" |
| What the bot dug or placed itself | No |
| A change that happened while the bot was watching that spot: it had that very cell in view under a minute ago, and standing still in front of it all along counts | No |
| Crops, leaves, grass, snow, fire, water, lava and falling sand changing | No. They change by themselves |

Small differences are dropped as noise: a note needs a thing (a chest, a door) or at least eight blocks.
A double chest, a bed or a door counts once, though it fills two cells.

### Who Changed a Cell

Apart from notes, memory keeps one tag per cell for who last changed it: `placed` and `dug` for the bot's own
work, and `built` for a block someone else put there. A cell is tagged `built` when a block stands where
the bot had seen empty space, or in place of a block it remembers, and nothing but a person could have put
it there. That holds whether or not the bot watched it go up, and whatever it is made of: dirt stacked
across a tunnel is built. Blocks that grow, fall, flow, freeze or weather into place are not (crops, trees,
gravel, water, ice, lava meeting water, copper turning green), and neither is the bot's own work. The rest of
a new wall, first seen in the same look and touching a built block of its kind, is tagged with it. A block
the bot placed is its own only while it stands: once the bot sees it gone, or someone else's block in its
place, the `placed` tag goes, and a block set there later is built.

## Is It Fair?

World memory holds only what a player in the bot's place could know:

- **Blocks and things** are recorded only when in view, by perception's sight test. Buried ore is never
  recorded. Under fair play's field of view, that is what was on screen, the way the bot faced at the time:
  what is behind it is not recorded until it turns. A turn of more than a quarter of the screen starts a new
  look, as a step does. A look takes a few seconds, done a few milliseconds at a time; a turn while one is
  under way looks again first at the cubes already gone over that the new screen shows, so a turn of a second
  to look at something records it.
- **Blocks the body is in** are known by touch, eyes or not: each cell the bot's feet enter is recorded with
  the cells over and under it as it enters it, so a climb up vines or a ladder leaves the way back down
  known.
- **Container contents** are only what the bot saw by opening the container, or for a shelf, by seeing its
  front.
- **The trail** is the bot's own past positions.
- **A change** is only noticed by looking again.

It does remember perfectly, which a person doesn't. A player has coordinates on the debug screen and can
write things down; the bot's notes are just more thorough.

## Speed and Size

World memory is built so it never slows the game.

- **Looking around is spread out.** The bot looks over everything within 24 blocks in slices of a few
  milliseconds, and does nothing while it stands still in an unchanged world. It skips the cubes wholly
  off screen, and looks again when it turns.
- **No model calls.** Recording and noticing changes are plain code.
- **Reading and writing a remembered block** take tens of nanoseconds.
- **Saving** happens once a minute, only for what changed, a few milliseconds at a time, and in full as
  the bot stops.

Measured with the bot standing in a normal world (one laptop; your numbers will differ):

| Where the bot stood | A whole look-around, first time | The same ground again | Slices of work |
|---|---|---|---|
| On the surface | 14 ms | 11 ms | 2, the longest 4.2 ms |
| In a cave | 23 ms | 19 ms | 5, the longest 4.1 ms |
| Inside a house full of chests | 10 ms | 3 ms | 1 |

| Asked of memory | Time |
|---|---|
| The nearest five blocks of one type | About 0.1 ms |
| The text of a `!recall` answer | Under 0.01 ms |
| A walk's length across a trail of 1,000 spots (4 km walked) | 0.5 ms |
| A walk's length across 100,000 spots (400 km walked) | 24 ms |

| Stored | Size |
|---|---|
| One 16-block cube, on disk | 120 to 320 bytes; about 160 on average |
| One cube in memory | 4 KB, for the cubes near the bot |
| A kilometre of new ground walked | Roughly 50 to 150 KB of cells and 25 KB of trail |

Walking the same ground again adds nothing. Cells are kept in small region files (64 blocks a side) that
load only when something asks about that part of the world.

## Known Limits

- **The trail isn't walked yet.** Travel plans every walk afresh, as it does without memory.
- **Only names are kept for ordinary blocks,** not which way a stair faces or how grown one plant is.
  Things (chests, doors, beds) keep their full state.
- **Ridden travel is not on the trail:** boats, minecarts, elytra and portals. On foot, ladders and
  swimming are.
- **A block that turns up where the bot had recorded nothing** is reported only if the bot had seen that cell
  empty, which covers anything built on ground it has seen.
- **Memory never fades.** A much-travelled world grows by the sizes above and nothing is thinned out yet.
- **The trail and things are each saved as one file.** That is quick for a long time and grows with them: on a
  2015 quad-core i5, a trail save takes about 14 ms at 40 km walked and 160 ms at 400 km. A save of a part
  written whole that takes over 20 ms, or an open that takes over 100 ms, is told once in the log
  (`[world memory] Saving the trail took ...`), with how long building the text and writing it took and how
  big it was. Either means the world has outgrown saving that part in one file.
- **`!rememberHere` and `!goToRememberedPlace`** keep their own saved places, apart from world memory's.

## For Developers

All of it lives in `src/agent/memory/`:

| File | What it is |
|---|---|
| `cells.js` | Every block seen, one byte per cell in 16-block cubes, in region files with an index of which regions hold which names |
| `things.js` | Single objects with state, container contents, fields and herds |
| `trail.js` | Crumbs and links, and the quickest route between two crumbs |
| `places.js` | Sites found or named |
| `changes.js` | Which differences are worth a note, and the notes |
| `kinds.js` | **The one file that knows what a chest, a door or a crop is,** by name pattern |
| `block_state.js` | Block states to named properties and back, through the edition seam (`src/agent/edition/`), since each edition of the game numbers states its own way |
| `store.js` | Opens the five layers for one world and saves them together, timing each (`memory.timings`) |
| `recorder.js` | **The only part that touches the game.** Writes what the bot sees and does into the store |
| `noticing.js` | What a cell the recorder read means: a difference worth a note, whose work a block is, a new build spreading to the blocks touching it, fields and herds. Handed names and positions, never the game |
| `commands.js` | What the model can ask, and how the answers read |
| `handle.js` | **What code outside the folder may ask at run time:** the questions on `agent.worldMemory` |
| `install.js` | The module: starts it for one agent, fair play on or off |
| `points.js` | The `WORLD_MEMORY` slot, where another module asks for the handle |
| `index.js` | **What code outside the folder may import,** and the module's manifest for the agent's list |

Which world and dimension the bot is in (`scope.js`), and the folder per world with its atomic writes and
damaged files set aside (`files.js`), are in `src/agent/scope/`, for any module that keeps a file per world.

**The store never touches the game.** The five layers are plain data handed names, positions and a clock,
which is why their tests need no server. Only the recorder reads the world, through perception.

**Staying apart from the game version.** The store keeps names, positions and times, never the game's numbers
for blocks, states or items, which change with every game version. A world saved under one version loads
under the next; a block name the new version dropped simply never matches. When a game update does need
a tweak, `kinds.js` is where it goes. Which two blocks make one double chest is read from the state where the
game keeps it there, and otherwise asked of the edition seam (`otherHalfOf`), so a double chest is one thing
either way. What a sign says (`signSidesOf`) and what stands on a shelf (`shelfOf`) are asked of the seam too:
each edition keeps them in a block entity of its own shape.

**How it hooks in.**

- World memory is a module of the agent (`src/agent/modules.js`, [framework.md](framework.md)). It opens a
  memory in each world and dimension the bot comes to, and saves it on a timer, when the bot's connection ends
  and at the agent's end. Perception takes memory as its memory (its `memory` option), and the recorder does the
  looking around.
- It imports nothing of fair play. As it opens a world it asks for the rules of sight in force (the
  `SIGHT_RULES` slot, which fair play answers) and records under them; its perception is then the one the bot
  goes by (the `PERCEPTION` slot), so fair play sees with memory's eyes.
- What the bot noticed is added to the next result the model reads (the `RESULT` pipeline, `turn/points.js`),
  once. Fair play's "not found means not seen" sentence stands in the same pipeline, in a band of its own, right
  after the line it is about. An action whose result nobody reads (a mode's) uses up no note.
- Every way of opening a container goes through `bot.openBlock`, a pipeline (`OPEN_BLOCK`, `body/points.js`)
  that memory observes, to record what was inside.
- The commands are the agent's own: memory adds them to the agent it is set up on (the `COMMANDS` registry,
  `commands/points.js`), so an agent without world memory has none of them.

Code outside the folder imports only `index.js`, `points.js`, and `kinds.js` and `block_state.js`, which only
know about blocks and run nothing (the manifest's `shares`). `tests/framework/module_imports.test.js` keeps that
so, for every module alike.

At run time a module asks for memory's handle at the `WORLD_MEMORY` slot (`memory/points.js`), which is null with
world memory off; a host or a test can read the same handle as `agent.worldMemory`. The store
and the recorder behind it are kept under keys only memory's own files hold (`handle.js`), so their insides can
change without breaking anyone. While no world is open (before the first spawn), each question answers as if
nothing were remembered. The table is everything on the handle; `tests/memory/memory_commands.test.js` checks it
holds nothing else:

| Asked of `agent.worldMemory` | Answer |
|---|---|
| `isOpen`, `dir` | Whether a world's memory is open, and the folder it is kept in (for a module's own file beside it) |
| `blockAt(x, y, z)` | The block remembered at a cell: a name, `'air'`, or null for never seen |
| `seenOpen(x, y, z, depth)` | Whether a cell is in air the bot looked through |
| `tagOf(x, y, z)` | Whose doing a cell's block is: `'placed'` or `'dug'` (the bot), `'built'` (someone else), or null |
| `nearestBlocks(names, from, {maxDistance, limit})` | The nearest remembered blocks of these names |
| `lookedAt(cx, cy, cz)`, `hasCells(cx, cy, cz)`, `eachCell(cx, cy, cz, visit)` | When a 16-block cube was last looked over, whether any of it is remembered, and each cell remembered in it |
| `contentsAt(x, y, z)` | What a container held when the bot last looked in |
| `thingsWithin(min, max, {kinds, names})`, `findItem(query, from)`, `fieldsNear(from)` | Things in a box, containers holding an item, and fields of crops |
| `viewTakenIn` | Whether memory has taken in all that is in view where the bot stands |
| `perception`, `scope`, `rules` | Memory's perception, the world and dimension, and the rules of sight memory records under |
| `withNotes(result)` | A result, or its words, with any change the bot noticed along the way added, once each |
| `save({budgetMs})` | Saves what changed, the cells within `budgetMs`; memory saves on a timer, when the bot's connection ends and at the agent's end, so this is for a host that needs it sooner |

**Tests.** `tests/memory/*.test.js` cover each layer, the recorder on hand-built worlds, and the commands.
`tests/live/memory_scenarios.js` runs the whole thing on a real server with no model calls:

```bash
export MC_TEST_JAVA=/path/to/java
export MC_TEST_SERVER_JAR=/path/to/server.jar
node tests/live/memory_scenarios.js
```
