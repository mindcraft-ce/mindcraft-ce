# The MindServer page

The MindServer page (`http://localhost:8080` while Mindcraft runs) has a card for each bot. This page says what the
sections of a card show and what you can do from them, and how [a bot's settings](#a-bots-settings) are laid out. How to
reach the page from another computer is in
[Online servers, MindServer and Docker](running.md#mindserver).

## What still has to be set up

At the top of the page is what keeps a bot from playing as its settings say, each with what to do about it:

- a key that is missing for a provider one of its models uses. A model for something that is switched off counts too: the bot
  makes all of them as it starts
- a model server of your own (Ollama, LM Studio, vLLM) that doesn't answer
- a game server that doesn't answer
- vision that is on with a model that is sent no pictures, or with fair play, which turns the camera off
- a limit in USD on a model whose provider doesn't say what a request costs
- decisions that are on without a key

A bot's name in this list opens its settings. The page looks again when a bot comes, goes, joins or leaves, when you change
its settings, and when you press **Check again**. The same list is in the log as Mindcraft starts, on lines that begin with `[setup]`. Looking costs
nothing: no model is asked anything.

## Trying a model

**Test**, beside the Model field of a new agent and of a bot's settings, sends one small request to each different model
the form names, before anything is saved, with one tool offered. It says whether the model answered, whether it called
the tool, how long it took and what it cost. A model that answers and calls no tool will talk and do nothing: pick
another, or set `use_function_calling` to false. The requests cost what such requests cost, and are sent only when you
press the button. Keys are never shown.

## One bot's page

Click a bot's name on its card to see that bot alone, over the whole window: how it is, its map, inventory, goals and usage on
the left, its activity beside that, and what was said on the right. On a narrow window these are under one another. It is
the same card with its sections open, so everything a card does works there. The row over it leads to the other bots and
back to all of them.

The page has a link of its own (`http://localhost:8080/#bot=Andy`), to keep, or to open one bot in each of two windows.

## Goals

Every goal the bot has, the most important first: how it stands, and with a target, how much of it is in the bot's
inventory. A goal's steps, its last notes and what it waits for are shown when it has them. The goal set with
`!goal` is in the list too. The last few finished goals are at the end.

## Map

The ground round the bot as it remembers it, seen from above: the top block it saw in each column, the ways it walked
(white), the places it knows and the bot, pointing where it looks. It shows only
what the bot has seen, never what the server knows, and the rest is dark. Point at it to read a block's name and where
it is. **Below its head only** leaves out what is above the bot, to look into the cave or the house it is in.

The blue line is the way the bot has planned, to the ring where it means to end up, or to the map's edge when that is
farther off. It is dashed while the bot has found only the first part of the way. A long trip is walked a stretch at a
time, and the ring is then the end of this stretch, not of the trip. Beside the section's title is the same in words,
with how many blocks it means to dig and place. A bot changes its plan many times a second while it looks for a
way: the line is the plan as it stands once a second. Under [fair play](fair-play.md) a plan crosses ground the bot has
never seen as if it were open, so the line may run over the dark.

It needs [world memory](world-memory.md) (`world_memory`, off by default). The bot is asked for a new picture every 3 seconds while the
section is open, and for none otherwise.

## Usage

What the bot's models have cost today and in this run, and the tokens of the last hour, each beside its limit when it
has one. The costs are those the provider gives, or worked out from `model_pricing`.

The limits (`usage_budget` in the settings) can be changed here while the bot runs, and hold from its next request on: a
bot that stopped at a limit goes on once it is raised. Leave a field empty for no limit. What you set is kept when the
bot restarts, and with a saved session; `settings.js` itself is not changed.

## Activity

What the bot does, line by line as it happens: each tool its models call with what it was given, how long it took and
what it answered, what the Brain decided, what woke it, jobs and goals that ended, what was said to the bot and what it
said. A line is cut to two rows; click it to read the rest. The words beside the section's title are the last line.

The MindServer keeps the last 400 lines of each bot in memory, so they are there when you open the page later, and
after the bot has stopped. They go when Mindcraft is closed. API keys never show in them. The setting `live_log`
(on by default) turns it off for a bot.

Under the lines is the end of the bot's `output.log`, everything its process has printed (`bots/<name>/output.log`).

### Looking at each tool call before it is made

**Ask me before each tool call**, at the top of the section, makes the bot's models wait for you. Each call then shows
at the top of the card:

- **Run** carries it out.
- **Skip** doesn't, and tells the bot not to try it again.
- **Change…** lets you edit what the call is given before it runs. The bot is told what you changed. A key or password
  in it is shown as `[secret]`: leave that value as it is and the call keeps the real one, or write the whole value anew.
- **Tell it…** gives the bot your words in place of a result: "not that hill, the one behind the house".

After a skip or your words, the bot reads them and decides what to do instead.

Only what the models ask for waits, the Brain's jobs and goals included. The bot's reflexes go on, so it still eats,
fights back and keeps out of lava. A stop, or a new job in the place of the one the call belongs to, ends the wait, and
the call is not made. When no page has been open for 15 seconds, calls stop waiting and are carried out. The switch
goes back to `pause_before_tools` in the bot's settings (off by default) when the bot restarts.

## A bot's settings

The gear on a card opens the bot's settings, and **New agent** has the same form. The few that matter most are on top; the rest
are under **Advanced**, in sections. [Changing settings while a bot plays](running.md#changing-settings-while-a-bot-plays) says
what **Apply** does with a change.

- **Find a setting** searches names and descriptions in every section. **Only changed** leaves the settings that are not at
  their default, whether you changed them here or in `settings.js`, and the models the profile names. A blue edge marks
  those at any time. What either has found stays in view while you change it.
- **A switch the section depends on.** Brain (`use_brain_agent`) and Map service (`cartography_enabled`) have that
  setting itself in their head. While it is off, the settings that would do nothing are put away; a search still finds
  them.
- **A setting that does nothing says why,** such as `native_vision` while `allow_vision` is off. Where a bot's profile sets
  the setting in a section's head, the section says so, since the profile's value is the one that counts.

## From a terminal

The same, from a terminal on the computer Mindcraft runs on, in its folder:

```bash
node main.js status              # each bot and what it is doing
node main.js logs Andy           # the end of its output.log, and its activity
node main.js logs Andy -f        # and on, as it happens, until Ctrl-C
node main.js logs Andy --output  # only output.log; with -f as it grows
node main.js start Andy          # leaves a bot that is running as it is
node main.js stop Andy
```

These ask the Mindcraft that is running, and start none of their own: `node main.js` alone does that. They use
`mindserver_port` from `settings.js`, and `MINDCRAFT_CONTROL_TOKEN` when Mindcraft was started with one. They end with
code 0, or 1 when something was refused or nothing answered, for use in a script.
