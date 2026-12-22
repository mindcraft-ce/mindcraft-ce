# Commands

Players and the model talk to a bot with `!commands` typed in chat. The same
commands work whether the bot uses native tool calling (the default) or the
legacy text-command agent: in native mode the model calls them as tools, and a
player can still type them in chat.

## Calling a command

```
!commandName
!commandName("arg1", 1.2, true)
```

- A command with no arguments is just its name: `!stats`, `!inventory`, `!help`.
- Arguments go in parentheses, separated by commas, **in the order the command
  declares them**.
- **Strings use double quotes**: `!goToPlayer("Steve", 3)`, not `!goToPlayer(Steve, 3)`.
- Numbers and `true`/`false` are written bare: `!stay(30)`, `!followPlayer("Steve", 3, 60)`.
- One command per message. Anything after it — extra commands, comments, prose —
  is ignored for that turn.
- A command whose only argument is a string also accepts it bare:
  `!recall home` works the same as `!recall("home")`. The bare argument runs to
  the end of its line, so for those commands trailing prose is part of the
  argument, not ignored: `!newAction go collect iron` makes the whole rest of
  the line the goal.

If the arguments do not fit, the bot says so rather than guessing:

```
Command !attack was given 0 args, but requires 1 to 2 args.
Error: Param 'quantity' must be of type number.
Invalid item type: oak_plank.
```

## Finding the commands

`!help` lists every command the bot has available, with a one-line description
of each. The full list, with each command's parameters and their types, is also
given to the model in its prompt, so the model knows what it can call.

Some commands are optional and off by default — for example the map commands
(`!topography`, `!overview`, `!flatAreas`, `!shoreline`, `!landforms`,
`!area_composition`, `!bridgeSpan`, `!mapRecall`) need the
[Cartography](cartography.md) service, and the building and block-state tools
need [building tools](block-state-tools.md) enabled. `!help` only shows what
this bot can actually use.

## A few examples

```
!stats                         where the bot is, its health and hunger
!inventory                     what it is carrying and wearing
!entities(16)                  nearby mobs and players, within 16 blocks
!blockAt(10, 64, 12)           the block at those coordinates
!searchForBlock("oak_log", 64) find and walk to the nearest oak log
!getCraftingPlan("stick")      how to make sticks from what you have
!goToPlayer("Steve", 3)        walk to within 3 blocks of a player
!newAction("collect iron")     start a goal (needs coding enabled)
```

The complete, always-current list is `!help`; this page explains how to call
them, not every command that exists.
