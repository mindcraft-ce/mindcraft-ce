# Fair Play

Fair play makes the bot play Minecraft the way a person does: **it may only know what a human survival
player in its place could see.**

Stock Mindcraft doesn't work that way. The bot's library is sent every block in every loaded chunk and
every mob the server tracks, so the bot "sees" ore inside solid stone, chests in sealed rooms and zombies
behind walls. Asked for diamonds, it walks straight to ore sealed in rock.

With fair play on, every block and mob search answers only from what the bot can see. It is enforced in
code, so the model can't be talked out of it.

## Turning It On

In `settings.js` (a profile can override it):

```js
"fair_play": "strict",   // "strict" | "custom" | "off"
```

| Value | Meaning |
|---|---|
| `"strict"` | Every rule on |
| `"off"` | Stock Mindcraft. Nothing is installed, and nothing behaves differently. The default |
| `"custom"` | Start from strict, and loosen single rules with `fair_play_custom` (see "The Switches") |

If the setting is missing entirely, it counts as `"off"`.

## What the Bot Can Know

What the bot sees is [perception](perception.md)'s answer, under the rules fair play gives it.

| Sense | Rule |
|---|---|
| **Touch** | The cells its body is in, the ones just above and below, and the four beside it |
| **Sight** | A block is seen when a straight line from the bot's eye reaches one of its sides without crossing a full, opaque block. A mob is seen the same way, at any point along its middle or the edges of its body |
| **Name tags** | Players within 64 blocks are known even through walls, unless they are sneaking, when their tag is in view. Vanilla shows name tags the same way |

Details that matter:

- **You can see through** glass, leaves, water, ice, and anything that isn't a full cube: single slabs,
  stairs, fences, chests, doors, torches. That is slightly generous (a slab does hide a little).
- **Chunks the client hasn't been sent count as walls,** so the bot can't see into them.
- **The bot sees all around it,** not through a player's screen: it has no way yet to turn and look round
  before a search gives up. Light is ignored, as if brightness were turned up.
- **A mob that steps out of view stays known for 3 seconds,** so the modes don't flicker when something
  walks behind a tree. It is known where it was last seen, standing still: the bot can't follow it
  behind the wall.
- **The bot remembers nothing,** unless [world memory](world-memory.md) is on: it knows what it touches and
  sees now. A chest it walked past is not found once it is out of view. With world memory on, a search also
  finds what the bot saw before, and `!recall` asks what it remembers.
- **Coordinates are fair.** Players have them on the debug screen.

## What Changes

- `!nearbyBlocks` and `!entities` (and the state summary built from them) list only what the bot sees.
- Skills that search (`!collectBlocks`, `!searchForBlock`, `!searchForEntity`, `!attack`, chests,
  furnaces, beds) find only what the bot sees. Asked for diamonds it hasn't seen, it says it found none,
  and the buried ones stay where they are.
- The modes react to a mob only when the bot sees it: self-defense, hunting, cowardice and the idle stare.
- "Could not find any sand" now means "can't see any". An empty-handed search says so, so the model
  explores instead of giving up. A result that only sounds like one (an item not in the chest the bot
  opened, no free space for a crafting table) gets no such sentence: looking round can't help there.
- A command given a player's name finds them by their name tag, as above.
- The building tools (`building_tools`) report a spot the bot hasn't seen as `unseen`, not as what is there.
- The camera is off: native vision, `!lookAtPlayer` and `!lookAtPosition` (see below).

## What Strict Filters, and What It Doesn't

Fair play filters **searches**: "where is the nearest X?" and "what is around me?", and the building tools'
inspections of a spot. It turns the camera off. Anything that reads the world another way answers as stock
Mindcraft does, under every value of `fair_play`.

| What reads the world | Filtered | What it answers from |
|---|---|---|
| `!nearbyBlocks`, `!entities`, the state summary in the prompt | Yes | What the bot sees |
| Skills that search: `!collectBlocks`, `!searchForBlock`, `!searchForEntity`, `!attack`, chests, furnaces, beds | Yes | What the bot sees |
| The modes: self-defense, hunting, cowardice, the idle stare | Yes | The mobs the bot sees |
| `world.*` in code the model writes | Yes | What the bot sees |
| Building tools (`building_tools`): `inspectBlock`, `inspectBlocks`, `inspectBuilding`, and the blocks `placeBlockAt` and `walkToCoordinates` report | Yes | What the bot sees; anything else is `unseen` |
| `bot.findBlocks`, `bot.blockAt`, `bot.entities` and the rest of `bot` in code the model writes | No | Every loaded block and mob |
| Commands given a place: `!goToCoordinates`, `!goToRememberedPlace`, `walkToCoordinates`, `placeBlockAt` | No | The place they are given |
| The routes the bot walks | No | Every loaded block |
| `!digDown` and `!goToSurface` | No | The blocks straight below and above the bot |
| Cartography: its commands and the `TOPOGRAPHY` block in the prompt | No | The map service, which is sent every loaded chunk |
| The camera: `!lookAtPlayer`, `!lookAtPosition`, native vision (`native_vision`) | Turned off | Pictures that draw dark places lit (see below) |

**Code the model writes** runs only with `allow_insecure_coding` on, which is off by default. It is handed
both `world` and the bot itself. Searches through `world.*` are fair; the bot's own methods are not filtered.

**Coordinates** aren't hidden: players have them on the debug screen. A command given a place goes there
whether or not the bot has seen it. It is not a search, and it reports nothing about what is on the way.

**`!digDown` and `!goToSurface`** read the column the bot stands in: below it, to stop before lava, water
or a long drop, and above it, to find the way up.

**Cartography** (`cartography_enabled`, off by default) sends the map service every chunk the bot loads,
buried ore and sealed rooms included. Its commands (`!topography`, `!area_composition`, `!landforms`,
`!shoreline`, `!flatAreas`, `!bridgeSpan`, `!mapRecall`, `!overview`) and the `TOPOGRAPHY` block in the
prompt answer from that map. `topography_seen_only` tells the service which chunks the bot has loaded, not
which blocks it has seen. To hold a bot to what it sees, leave Cartography off for it: a profile can set
`cartography_enabled` for that bot alone.

**Building tools** (`building_tools`, off by default, native function calling only) read block names and
states at coordinates the model chooses: `inspectBlock` one block, `inspectBlocks` every block of one type in a
cube up to 9 blocks across, `inspectBuilding` a box up to 16 blocks a side. Under fair play they answer from
what the bot sees, as the searches do. A cell it hasn't seen comes back as `unseen` (`"seen": false` from
`inspectBlock`, an `unseen` count from `inspectBlocks`, an `unseen` entry in `inspectBuilding`'s palette),
never as the block the server sent, and apart from `unloaded`, so the model knows to go and look. From
outside, a house shows its outer walls and whatever is in view through the door and the windows; the rooms
and the far walls are unseen until the bot walks in. `placeBlockAt` no longer answers "Already matches" for a
spot the bot hasn't seen: it goes to place there, as at any other. A door or bed half already in place whose
other half's spot the bot hasn't seen is reported as `unseen`, not "Already matches"; otherwise cheat mode
sets both halves, seen or not, as it does the target. A walk that fails reports only the blocks round the bot
that it touches or sees.

**The camera** is off while fair play limits sight: native vision's tools and prompt text, and the older
`!lookAtPlayer` and `!lookAtPosition`. Its pictures are drawn by prismarine-viewer from the blocks the server
sent, and that renderer reads no light level: every face is lit the same, under a sky that is always light
blue. A cave a player sees as black, or the land at midnight, comes out in daylight. With `fair_play: "off"`,
or `sight: "all"`, the camera stays on, since fair play holds nothing back there.

## The Server's Part

A server can remove buried ore before it reaches the bot: **anti-xray, if you run Paper**
(`anti-xray.enabled: true`, `engine-mode: 1`, and raise `max-block-height` to cover the whole world). Use
mode 1, not mode 2: mode 2 sends fake ores, which the bot would chase.

Anti-xray hides only fully buried ore. Chests in hidden rooms, mobs behind walls and ore in sealed caves
are still sent, which is why the bot-side rules exist. The live tests run with anti-xray **off**, so they
pass on the bot's rules alone.

## The Switches

With `"fair_play": "custom"`, list only the rules you want to change. Each one is checked in exactly one
place in the code, so flipping one changes that rule and nothing else.

```js
"fair_play": "custom",
"fair_play_custom": { "ores_through_walls": true },
```

| Switch | Strict value | Other values |
|---|---|---|
| `sight` | `"rays"` | `"open_face"` (a block on screen counts as seen if any side touches a see-through cell), `"all"` (no limit) |
| `ores_through_walls` | `false` | `true` |
| `containers_through_walls` | `false` | `true` (chests, barrels, furnaces, hoppers) |
| `stations_through_walls` | `false` | `true` (crafting tables, beds, doors, anvils) |
| `mobs_through_walls` | `false` | `true` |
| `players_through_walls` | `"nametag"` | `true`, `false` |
| `fov_degrees` | `360` (all around) | the game's field of view, the screen's height in degrees: `30` to `110`. The bot then knows only what is in front of it |
| `sight_distance` | `"server"` (whatever is loaded) | a number of blocks |
| `entity_distance` | `64` | blocks |

A misspelled switch is an error at startup, not a rule silently left on, and so is a number out of range.

**Why switches:** to measure what a "cheat" is worth. Run a task under strict, then again with one switch
flipped, and compare. When a strict run fails, flipping switches one at a time shows which limit caused it.

**A switch can only loosen what the *bot* filters,** so `ores_through_walls: true` changes nothing on a
server whose anti-xray never sends buried ore.

## Known Limits

- **Only searches and inspections are fair so far.** The bot can still click, dig or open what it can't see when it is
  given the block, and routes are planned over every loaded block.
- **Nothing is remembered** without [world memory](world-memory.md), so a search only finds what is in view now.
- **Cartography's map** is still sent every loaded chunk (see "What Strict Filters, and What It Doesn't").
- **The camera** is off under fair play until it can draw real light.

## For Developers

What the bot sees and hears is [perception](perception.md), a module of its own in `src/agent/perception/`:
the sight geometry, the one place that reads raw world data, and the rules of sight. Fair play is the rules
on top of it, in `src/agent/fairplay/`:

| File | What it is |
|---|---|
| `policy.js` | Turns the settings into one frozen object of rules: perception's rules of sight, and fair play's own |
| `fair_queries.js` | The answers to `world.js`'s queries, where the through-walls switches are applied |
| `commands.js` | The "not found means not seen" sentence added to an empty-handed search |
| `install.js` | The module: switches all of the above on for one agent |
| `index.js` | Exports the module's manifest, for the agent's list (`src/agent/modules.js`) |

**How it hooks into Mindcraft.** Fair play is a module of the agent ([framework.md](framework.md)), and
attaches at four points:

| Point | What fair play does there |
|---|---|
| `WORLD_QUERIES` (slot) | Every block and entity search in Mindcraft goes through `src/agent/library/world.js`, which asks the bot's world queries (`world_queries.js`). Fair play answers them for its bot. That is why commands, skills, modes and prompts all became fair without being edited one by one |
| `SIGHT_RULES` (slot) | Answers with its policy, so that world memory records under the same rules |
| `PERCEPTION` (slot) | Answers with what the bot perceives in the world it is in, unless world memory is on, which then answers (its perception also knows what the bot remembers) |
| `RESULT` (pipeline, band `hint`) | Adds the "not found means not seen" sentence to a search in vain, where the model reads the result |

**Writing or porting a skill.** Find blocks and entities with `world.*`, never with `bot.findBlocks`,
`bot.findBlock`, `bot.nearestEntity`, `bot.entities` or `bot.players[name].entity`. A test
(`tests/fairplay/fairplay_raw_search_lint.test.js`) fails if one of those appears outside perception and fair play,
unless it is on its list of allowed reads with a reason.

**Tests.**

```bash
npm test                                     # all unit tests; fair play's are in tests/fairplay/
node tests/live/fairplay_scenarios.js        # the whole stack on a real server, no model calls
```

The live test needs Java 25 and `MC_TEST_SERVER_JAR` pointing at a Minecraft 26.1.2 server jar. It starts its
own throwaway server on the live stage (`tests/live/stage.js`), builds each scene from the server console, and
makes no model calls.
