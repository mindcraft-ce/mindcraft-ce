# The Framework: How Modules Attach to an Agent

A feature that can be turned on or left off is a **module**: a folder under `src/agent/` with a manifest. So is
a part of the agent that stands by itself, such as self-prompting or the tick reflexes, which every agent has. An
agent sets its modules up through a **kernel**, which also tells them when the moments of the bot's life come
and undoes what they attached. This page is the contract between the two.

Self-prompting (`!goal`), vision (`allow_vision`), the reflexes on the physics tick, world memory, fair play, smelting,
the owner's notes, how things stand (`situation`), and what the MindServer page can do to a bot and shows of it
(`src/agent/page/`, `render_bot_view`, `live_log`) are the modules there are. The rest of the agent is as it was: a part
of it becomes a module when something is gained by it.

## At a Glance

| What | Where | What it is |
|---|---|---|
| The list of modules | `src/agent/modules.js` | The one file that names them all. Its order is the order everything runs in |
| A module | `src/agent/<module>/index.js` | Exports the module's manifest as its default |
| The kernel | `src/agent/framework/` | One per agent. No game code |
| Your own modules | `extra_modules/` | Named in the `extra_modules` setting. The folder is not committed |

## A Module

A module's `index.js` exports a manifest made with `defineModule`:

```js
import { defineModule } from '../framework/index.js';

export default defineModule({
    name: 'greeter',
    about: 'Says hello at every spawn',
    enabled: (config, profile) => config.greeter === true,
    setup(ctx) {
        ctx.at('spawn', () => ctx.bot.chat('Hello!'));
    },
});
```

| Key | Required | What it is |
|---|---|---|
| `name` | Yes | Lower case with underscores. Where one setting turns the module on, the setting's name |
| `about` | No | One line on what the module does, for the listing |
| `enabled(config, profile)` | No | Whether the module runs for this agent. Left out, it always runs |
| `shares` | No | Files of the module's folder that code outside it may import, besides `index.js` and `points.js` |
| `settings` | No | The settings (and keys of the profile) the module goes by for as long as it is set up. When one changes while the agent plays, the module is set up afresh: see "Settings That Change" |
| `follows` | No | The modules whose answer at a slot this one asks for once and keeps. When one of them is set up afresh, so is this one |
| `onlyWatches` | No | The module has no part in anything the bot does, so a change of its settings is taken up at once, in the middle of an action. Another module's waits for the action to end |
| `setup(ctx)` | Yes | Attaches the module. Runs once, when the agent starts. What it returns is kept as the module's handle |

The rules:

- **`setup` is not async.** All of an agent's modules are set up in the same tick the bot is made in,
  before its plugins load. What must wait is done at a lifetime.
- **A module that fails to set up stops the agent.** The error names the module. A module whose setting is
  on is never passed over: a missing rule is worse than a bot that does not start.
- **A manifest is checked when it is defined.** A key no module has (a misspelled `enabled`, say) is an
  error at load.
- **A module's folder is its own.** Code outside it imports its `index.js` (the manifest, and what the module
  offers as plain functions), its `points.js` (the slots, pipelines and registries it owns), and the files it
  names in `shares`: ones that keep nothing and set nothing up, such as what a setting means or what a block
  is. What a module wants of another's state it asks at a slot. `tests/framework/module_imports.test.js`
  keeps this for every module on the list.

## What `setup` Is Handed

| On `ctx` | What it is |
|---|---|
| `name` | The module's name |
| `agent`, `bot` | The agent and its bot. At setup the bot exists but its plugins are not loaded yet: `bot.chat`, `bot.dig` and the rest come at the `plugins` lifetime |
| `config`, `profile` | The settings and the agent's profile |
| `options` | What the host handed this one module (a test's folders, say). Empty in a normal start |
| `at(lifetime, fn)` | Calls `fn(ctx, ...)` when a lifetime comes |
| `provide(slot, value)`, `ask(slot)` | Answers a slot, and reads one: see "Slots" |
| `intercept(pipeline, band, fn)`, `observe(pipeline, fn)` | Stands in the way of something done, and watches how it ended: see "Pipelines" |
| `register(registry, entry, options)` | Adds a command: see "Registries" |
| `own(disposable)` | Has the kernel undo something of the module's own: a function, or an object with `dispose`, `stop` or `close` |
| `every(ms, fn)`, `after(ms, fn)` | A repeating timer and a single one, cleared by the kernel |
| `listen(emitter, event, fn)` | A listener on the bot or any emitter, removed by the kernel |

**No module writes a teardown.** Everything attached through `ctx` belongs to the stretch it was attached
in, and the kernel undoes it, newest first, when the stretch ends.

## Lifetimes

A lifetime is a moment in the agent's life a module can attach at. The handler is given a `ctx` of its
own: what it attaches through that one lasts until the lifetime comes again.

| Lifetime | When | Comes |
|---|---|---|
| (setup) | The agent starts. The bot is made, its plugins are not loaded | Once |
| `plugins` | mineflayer has loaded its plugins, so the bot's methods exist | Once |
| `firstSpawn` | The bot first stands in the world | Once |
| `scope` | The bot is in another world or dimension than at the spawn before. Handed the scope's name | Each change |
| `spawn` | Every spawn, a respawn after a death included | Every time |
| `end` | Before the process exits. Handed `{ reason }`, in words, or null when none was given | Once |

- **At a spawn the order is** `firstSpawn` (the first time), `scope` (when it changed), then `spawn`.
- **A respawn is not a new scope.** What is built per world or dimension (world memory's files, what the
  bot perceives there) attaches at `scope` and is left alone by a death in the same place.
- **A repeating lifetime undoes the time before.** When `spawn` comes again, what every module attached
  at the last spawn is undone, the last module's first, and the handlers run again in order. A new `scope`
  first undoes what was attached at the old one's last spawn.
- **Handlers run in the modules' order** in `modules.js`, whenever they were attached.
- **A lifetime that has already come is handled at once.** A module set up on a bot that is already in
  the world gets its `plugins`, `firstSpawn`, `scope` and `spawn` handlers called as it attaches them.
  Modules set up together on such a bot (`runTogether`, for a test or a live scene) are told only once all
  are set up, lifetime by lifetime in the modules' order, as a real start tells them.
- **A handler that throws stops the agent,** like a failed setup. One the bot's events bring (a spawn, a change
  of world) stops it through its exit, so the history and the other modules' files are saved first.
- **Modules set up together are all set up, or none is.** When one fails, the ones set up with it are taken
  off again, and a module whose setup threw is forgotten, so the same call can be made again.
- **`end` is waited for.** Every handler is called at once, in order; the promises they return are waited
  for, up to 3 seconds, and the process exits after. The agent goes through it on every exit
  (`agent.exit`): a kick, a lost connection, `!restart`, a spawn that never came, and a stop asked by the
  MindServer or Ctrl-C. World memory makes its last save there.
- **A process that goes any other way still calls `end`, and waits for nothing.** An uncaught error, or a
  `process.exit` that did not come through the agent's: the handlers are called as the process exits, and
  only what they do at once is done. So save synchronously at `end` if you can, as world memory does.

## Slots

A slot is **a question with one answer**. It is how one piece of code uses what another offers without
importing it, and how a module changes what stock code does.

```js
// The code that owns the question defines it, in its points.js:
export const SIGHT_RULES = defineSlot({ name: 'sight_rules', about: 'The rules of sight the bot plays under' });

// One module answers it (fair play, with its policy):
ctx.provide(SIGHT_RULES, policy);

// Whoever needs the answer asks, with the bot or through its own ctx (world memory, as it opens a world):
const rules = ask(bot, SIGHT_RULES) ?? RECORDING_RULES;
```

- **A slot is an object,** made once with `defineSlot` and imported by both sides. A mistyped slot fails
  where it is imported. Two slots with the same name in one agent are an error.
- **The fallback is stock behavior.** With no provider, `ask` gives the slot's `fallback` (null unless the
  slot says otherwise), and so does a bot no kernel knows. The asker decides what the fallback means.
- **One provider.** A second module providing the same slot is an error that names both.
- **Ask when the answer is needed, not at setup.** Then the order modules are set up in never decides who
  sees whom. World memory asks for the rules of sight as it opens a world, so it records under fair play's
  whichever of the two is listed first.
- **A provider may answer part,** where the slot has a `merge`: the answer is made whole from the fallback.
  The world queries work this way: fair play overrides what the bot may know and leaves the rest raw.
- **An answer lasts as long as the stretch it was given in.** Provided at setup, for the agent's life;
  provided at `scope`, until the bot changes world.
- **An answer is one agent's.** Two agents in one process each have their own.

A slot belongs in the `points.js` of whoever owns the question. `points.js` and `index.js` are the two files
of a module that code outside it may import.

## Pipelines

A pipeline is **something done, that modules stand in the way of**. Each interceptor is handed the rest of
the pipeline as `next`, and decides what becomes of the call.

```js
// The code that owns what is done defines the pipeline, in its points.js:
export const OPEN_BLOCK = definePipeline({
    name: 'open_block', about: 'Opens a block that has a window', bands: ['reach'],
    method: { of: agent => agent.bot, name: 'openBlock', at: 'firstSpawn' },
});

// A module stands in a band:
ctx.intercept(OPEN_BLOCK, 'reach', async (next, block, ...rest) => {
    if (tooFar(block)) throw new Refusal(`${block.name} is out of reach`);
    return await next(block, ...rest);
});

// And another only watches (world memory, to record what was in the chest):
ctx.observe(OPEN_BLOCK, ({ outcome, args, result, error }) => { /* 'done', 'refused' or 'threw' */ });
```

- **An interceptor may** pass the call on, change what goes in or what comes out, call `next` more than
  once, or not call it at all.
- **The bands decide the order,** outermost first, and the pipeline's owner names them. A module attaches
  to a band and never names another module. Inside a band the order is the modules' order in `modules.js`.
- **Order never depends on when something was attached.** An interceptor taken off at a respawn and put on
  again is back where it was. A module's own interceptors of one band stand in the order its `setup` is
  written in: one attached in a lifetime handler stands where the `ctx.at` that attaches it is.
- **To refuse, throw a `Refusal`.** The pipeline's owner says what a refused call gives (`refused`). Left
  out, the refusal is thrown on to the caller. Where a refusal has a shape of its own, the interceptors
  outside the one that refused see the shape too, as the caller does.
- **A pipeline is sync or async,** as its owner says. An async one always answers with a promise, so an
  interceptor that throws before it waits for anything still arrives as a rejection.
- **A pipeline with a `method` runs whenever that method is called,** by anyone: the skills, mineflayer's own
  code and the code the model writes all call the bot's methods. The kernel puts **one** wrapper on the
  method, at the lifetime the method is there from, the first time a module stands at the pipeline, and takes
  it off again with the modules. An agent whose modules stand at none has an untouched bot.
- **A pipeline without one is run by the code that owns the call:** `run(agent, PIPELINE, base, ...args)`.
  With no kernel that is `base` alone.
- **Watch with `observe`, not with an interceptor that passes everything on.** An observer is told after
  the call has ended, with what the caller got, cannot change it, and one that throws is reported and stops
  nothing.
- **Nothing is put together at a call.** The interceptors become one function when they change.

**What a module tells the model in passing goes in the result the model reads:** `RESULT` in
`src/agent/turn/points.js`, run by `readByModel` (`src/agent/turn/result.js`) where a command's result goes
into the conversation and where a tool's result becomes the model's message. Its bands are `notes` (world
memory's change notes) and `hint` (fair play's "not found means not seen"). It is not a wrap of the action
runner, because an action's result is not always read: a mode's is thrown away, and a note told once would be
lost with it. A result whose words code parses again is not run through it either (`inspectBuilding`'s grid,
which is shortened in later requests): what the modules have to tell waits for the next result.

**What a module tells the model with every request goes in one of two places,** both in `src/models/points.js`, by
whether it changes. What reads the same each time goes in `INSTRUCTIONS`, at the end of the system prompt, which
providers [reuse from their cache](prompt-caching.md). What changes from call to call goes in `SITUATION`, after the
conversation. Both are handed the role that asks (`brain`, `task`, `conversation`, ...), so a module can leave out the
ones it has nothing for:

```js
import { INSTRUCTIONS, SITUATION } from '../../models/points.js';

ctx.intercept(INSTRUCTIONS, 'notes', (next, text, role) => next(`${text}\nThe red chest is mine.`, role));
ctx.intercept(SITUATION, 'facts', (next, role) => [...next(role), 'It will be night in about 3 minutes.']);
```

**What the bot's body does is in `src/agent/body/points.js`:** today the opening of a block (`OPEN_BLOCK`), the
item in the hand (`ACTIVATE_ITEM`, `DEACTIVATE_ITEM`, `CONSUME`) and the meals the auto-eat starts (`EAT`). A module
that wants a say in another of the bot's methods adds a pipeline for it there, and no module replaces a method of
the bot.

## Registries

A registry is a list the agent keeps that modules add entries to. There is one: the commands the model has.

```js
import { COMMANDS } from '../commands/points.js';

ctx.register(COMMANDS, { name: '!tidy', description: 'Tidies the chests nearby.', perform: tidy }, { action: true });
```

| Registry | Where | An entry's options |
|---|---|---|
| `COMMANDS` | `src/agent/commands/points.js` | `action: true` for a command that makes the bot do something, as opposed to answering a question |

- **A module's entries are its own.** They leave the list when the module is taken off the agent.
- **A name is never taken by accident.** A name another command holds, Mindcraft-CE's or a module's, is an
  error.
- **The lists are settled when setup is over.** `register` is for a module's `setup`: at a lifetime, or later,
  it throws. The commands and their descriptions are part of what the model is told at the start of every
  request, which is kept the same from one request to the next.
- **A module's commands are its agent's.** Every agent has Mindcraft-CE's commands; what a module adds is there
  for the agent it was set up on, and for no other agent of the process. Read them with `getCommand(name,
  agent)` and `getCommands(agent)` (`src/agent/commands/index.js`); asked with no agent, those answer
  Mindcraft-CE's alone. A command the agent's `blocked_actions` names is left out of both, whoever added it.
- `defineRegistry({ name, about, put })` makes one: `put({ agent, by, kernel }, entry, options)` adds the entry
  and returns the function that takes it out again. A list kept for each agent is kept by `kernel`, which
  `kernelOf(agent)` finds again.

## Where a Module Stands

Each line below is a step of the agent's, the point a module stands at there, and the code that runs the
point.

```text
THE TURN: a message comes in, and the model answers it
  the model is asked
    what it is told            INSTRUCTIONS, SITUATION         the prompter: standing, and for this request
    what it may call           COMMANDS                        the commands it is told of
  it calls a command
    the bot's body moves       OPEN_BLOCK, ACTIVATE_ITEM, ...  mineflayer's own methods
    a stock skill asks         WORLD_QUERIES                   every block and entity search of world.js
  the result is read           RESULT    notes > hint          readByModel
  ... and the model is asked again, until it calls nothing

THE LIFE: the bot's own moments
  plugins, firstSpawn, scope, spawn, end                       ctx.at(lifetime, fn)
```

- **A module stands at a point, and never in the agent's own code.** A feature that needs a say where no
  point is gets a point there, defined by the code that owns the step, and offered with the feature that
  needs it.
- **Anything of the bot's a module only listens to** (a sound, a chunk, a death) is `ctx.listen(bot, event, fn)`,
  and anything it does on a clock of its own is `ctx.every(ms, fn)`.

### Which Kind of Point

| The need | The kind | Made with |
|---|---|---|
| One answer to a question, with stock behavior when nobody answers | A slot | `defineSlot` |
| Something done, that several modules may refuse, change or watch | A pipeline | `definePipeline` |
| A list the modules add entries to | A registry | `defineRegistry` |
| A moment of the bot's life | A lifetime | `ctx.at` |

### Every Point

| Where | What is there |
|---|---|
| `src/agent/turn/points.js` | Pipelines `MESSAGE` (a message that came in, which a module may take), `TURN` (the agent answering one, or running a player's command), `REPLY` (words the bot says) and `RESULT` (the words of a result the model is about to read) |
| `src/agent/commands/points.js` | The registry `COMMANDS`, and the pipeline `TOOL_CALL`: each call the model makes of a tool |
| `src/agent/action/points.js` | The pipeline `ACTION`: every action the bot takes, a mode's included |
| `src/models/points.js` | What the agent asks of models, each a pipeline: `INSTRUCTIONS` (band `notes`), the standing instructions of a request, for each role, which `instructionsFor` runs for a request put together outside the prompter; `SITUATION` (band `facts`), lines on how things stand, sent after the conversation for one request alone; `MODEL_CALL` (band `record`), each request a model is sent |
| `src/agent/body/points.js` | Pipelines over the bot's own methods: `OPEN_BLOCK`; the item in the hand, `ACTIVATE_ITEM`, `DEACTIVATE_ITEM`, `CONSUME`; and `EAT`, a meal the auto-eat starts |
| `src/agent/library/world_queries.js` | The slot `WORLD_QUERIES`: every block and entity search of `world.js` |
| `src/agent/library/points.js` | The slot `SMELT_WAY`: another way to smelt, asked by the smelting skills |
| `src/agent/perception/points.js` | Slots `SIGHT_RULES`, `PERCEPTION` |
| `src/agent/memory/points.js` | The slot `WORLD_MEMORY`: world memory's handle |
| `src/agent/self_prompting/points.js` | The slot `SELF_PROMPTER`: the agent's own goal (`!goal`), asked by the turn, the conversations and the history |
| `src/agent/page/points.js` | The registry `PAGE_REQUESTS`: what the MindServer page may ask of the bot |
| `src/agent/vision/points.js` | The slot `VISION`: the agent's camera, asked by the look commands and native vision's tools |

Each point's own file says what it is handed, what it answers, and what each band decides.
`tests/framework/points_catalog.test.js` keeps this table whole: a point that is defined and not listed here
fails it, and so does one listed that is gone.

### Facts

A part of the agent also tells what happened in it, for whoever listens: `ctx.listen(emitter, name, fn)`. The code that
tells a fact (`src/utils/facts.js`) goes on as it would with no one listening, and never sees a listener fail.

| Who tells | What it tells |
|---|---|
| `agent.agentSystem.events` | `directive`, `interrupt`, `brain_tool`, `tool_end`, `goal` (`src/agent/agents/system.js` says what each holds) |
| `modeSayingsOf(bot.modes)` (`src/agent/modes.js`) | `said`: what a mode says of what it does |

## The Order

`src/agent/modules.js` lists the built-in modules. That order is the order of setup, of lifetime handlers,
and of everything two modules attach to the same place. Nothing is sorted and nothing is worked out from
what a module needs, so changing an order means changing that list.

In a pipeline the band comes first, and the list orders the modules inside a band.

Modules named in `extra_modules` come after the built-in ones, in the order named.

## Settings That Change

A setting can change while the agent plays. `ctx.config` is always the settings as they are, so what a module reads
each time it needs it needs nothing more. What it reads once, as it is set up, it names:

```js
export default defineModule({
    name: 'fair_play',
    enabled: (config, profile) => resolvePolicy({ ...config, ...profile }).mode !== 'off',
    settings: ['fair_play', 'fair_play_custom'],  // read at setup: a change of one sets the module up afresh
    follows: ['world_memory'],                    // it asks memory's slot once in each world, and goes by the answer
    setup,
});
```

- **`kernel.affectedBy(keys)`** names the modules a change reaches: those that name one of the keys, those whose
  `enabled` answers otherwise now, and those that follow one of these.
- **`kernel.renew(names)`** takes those off and sets them up again together, each in its own place in the order, as a
  start does. The agent ends up as a start with those settings would have it. When one fails, none of them is on, and
  whoever asked puts the settings back and asks again.
- **What a module holds goes with it,** as when it is taken off at the end: so it saves what is worth keeping in what
  it gives `ctx.own`. The others are left alone, and so is a goal under way, since self-prompting names no settings.
- A module that names nothing is set up afresh only when its `enabled` answers otherwise.

A built-in module's setting also says in `src/mindcraft/public/settings_spec.json` when a change of it is taken up
(`applies`), and has a place in the page's forms, in `src/mindcraft/public/settings_sections.js`.

## Finding the Kernel

Code that is handed only the agent or the bot finds the kernel with `kernelOf(agentOrBot)`
(`src/agent/framework/index.js`). The kernel is kept in a map that file alone holds: **nothing reachable
by walking properties from the bot or the agent leads to it.** Code the model writes is handed the bot, and
must not be able to reach the kernel and take a module's rule off.

`kernel.describe()` lists what the kernel holds as plain text: the modules in order with whether each is
on, each lifetime with the modules attached at it, each slot with the module that answers it, each pipeline
with who stands in it, and each registry with what was added to it. The same setup always gives the same
text, so two listings can be compared line by line.

## By Hand: Tests, Live Scenes, a Host of Your Own

An agent started the usual way gets its modules from the list. A test or a live scene sets them up itself:

| Call | What it does |
|---|---|
| `runAlone(manifest, agent, options)` | Sets one module up on an agent, which gets a kernel if it has none. Answers the module's handle, or null when its settings leave it off |
| `runTogether(manifests, agent, options)` | Sets several up together, as a start does: on a bot already in the world, each is told of the world only once all are set up |
| `installWorldMemory(agent, options)`, `installFairPlay(agent, options)`, `installTickReflexes(agent, options)` | World memory alone, fair play alone, and the tick reflexes alone (`runAlone`) |
| `runTogether([worldMemory, fairPlay], agent, options)` | Both, as a start sets them up (each manifest is its folder's default export). On a bot already in the world this is the way to have both: memory opens the world the moment it is set up, under the rules of sight in force then, so either one added after the other is refused, with the reason |

`options.config` is the settings to go by, in place of `settings.js`. `tests/helpers/slots.js` answers a slot
for a test, and `tests/helpers/attach.js` sets up one piece of a module.

- **A kernel is one agent's.** Hand every call the same agent object: a bot whose kernel was made for another
  object (a helper handed the bot by itself, before the agent) refuses a module set up on the agent, since
  that module would be handed the other object as `ctx.agent`. Set the agent's modules up first.
- **A host of its own ends the kernel before its process goes** (`kernelOf(agent).end()`), which is where a
  module makes its last save. An `Agent` does this on every way out.

## Your Own Modules

1. Make the folder `extra_modules/` at the repository's root. It is not committed.
2. Put a module in it: `extra_modules/<name>/index.js`, or a single file `extra_modules/<name>.js`, whose
   default export is a manifest as above. Import the framework from `../../src/agent/framework/index.js`
   (or `../src/...` from a single file).
3. Name it in `settings.js`: `"extra_modules": ["<name>"]`.

**The setting holds names, not paths.** An agent's settings arrive over the MindServer's socket, so a path
there would let whoever supplies them make the process import any file. A name with a slash or a dot in
front is refused, and a name with no file in the folder stops the agent.

`tests/framework/a_module_of_ones_own.test.js` is a whole module to start from: one made-up house rule that
answers a slot, adds a command, refuses to open a chest, counts the tries, adds a line to a result the model
reads, and watches the clock from every spawn, each through a point.

An extra module runs inside the agent's process with everything a built-in module can reach. Only put code
there that you would run yourself.

## Code Layout

| File | What it holds |
|---|---|
| `src/agent/modules.js` | The list, and how the agent starts and ends its modules |
| `src/agent/framework/index.js` | The framework's public face: what modules and hosts import |
| `src/agent/framework/module.js` | `defineModule`: the manifest and its checks |
| `src/agent/framework/points.js` | `defineSlot`, `definePipeline`, `defineRegistry`, `Refusal`: the kinds of point modules meet at |
| `src/agent/framework/kernel.js` | The kernel: setup, setting up afresh, lifetimes, slots, pipelines, the end, the listing, `kernelOf`, `ask`, `run` |
| `src/agent/framework/pipeline.js` | One pipeline's interceptors put together into one function |
| `src/agent/framework/alone.js` | `runAlone` and `runTogether`: one module, or several together, set up by hand on an agent |
| `src/agent/framework/scope.js` | Scopes: what is attached for a stretch, undone when it ends |
| `src/agent/framework/bot_lifetimes.js` | Reads the lifetimes off a mineflayer bot's events |
| `src/agent/framework/extra_modules.js` | Loads the modules named in `extra_modules` |
| `src/agent/body/points.js` | The pipelines over the bot's own methods, and what each band decides |
| `src/agent/commands/points.js`, `src/agent/commands/tool_call.js` | The registry of the commands the model has, and the calls it makes of its tools, with `carryOut`, which runs their pipeline |
| `src/agent/action/points.js` | The pipeline over the agent's action runner |
| `src/models/points.js`, `src/models/model_call.js` | What a model is told and the requests it is sent; `callModel` runs `MODEL_CALL`, and the prompter (`src/models/prompter.js`) the other two |
| `src/agent/turn/points.js`, `src/agent/turn/message.js`, `src/agent/turn/result.js` | A message, the turn at it, the reply and the result as the model reads it, and what runs their pipelines |
| `src/agent/perception/points.js` | What the bot may know: the rules of sight in force, answered by fair play, and what it perceives, answered by world memory or by fair play |
| `src/agent/memory/points.js` | World memory's handle, for the modules that ask what the bot remembers |
| `src/agent/self_prompting/points.js` | The agent's self-prompter, for whatever asks whether it has a goal, and `NO_SELF_PROMPTING`, the answer for an agent without the module |
| `src/agent/vision/points.js` | The agent's camera, made by the vision module once the bot is in the world; null for an agent without vision |
| `tests/framework/` | The tests of all of the above, the guard on what is imported of a module, the list of every point kept whole, and one module of every kind of point on an agent (`a_module_of_ones_own.test.js`) |
| `tests/turn/`, `tests/body/` | The result's pipeline on the real action runner; the body's pipelines over the item in the hand |
| `tests/helpers/slots.js`, `tests/helpers/attach.js`, `tests/helpers/vision.js`, `tests/helpers/tick_reflexes.js` | For a test: answers a slot, sets one piece of a module up, gives its agent the vision module without a camera that draws, or sets the tick reflexes up on a bot that has no agent |
