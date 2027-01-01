# Agent system

This branch integrates the earlier agent-system work with current `develop`.
Native function calling defaults to **on**. Brain/Task/RP, decision endpoints and
per-task model selection remain optional. Existing text commands, profiles,
vision, embeddings, Docker and MindServer remain available. ACP is deferred;
the experimental retrieval-augmented memory code has been removed.

## Native tools and prompts

Global settings are in `settings.js`; individual profile values override them.
Set `use_function_calling: false` explicitly for the legacy text-command agent.
Player-entered `!commands(...)` work in either mode.

Native requests support OpenAI-compatible chat-completion clients, Claude,
Gemini, Ollama/Cloud, Andy and Hugging Face chat completion. The model must
support tools. Unsupported providers fail explicitly. After an empty or truncated
reply, or a tool call that can't be read, the model is told what was wrong and
asked again, twice at most; then the request fails. Model prose is never executed
as a native call.
Signed Claude/Gemini content and tool-call IDs survive subsequent turns.

Tools use the existing command registry and implementations. Types, required
arguments, numeric ranges, block/item names, blocked actions and coding flags
are checked before execution. Outcomes distinguish success, partial progress,
failure, blockers and cancellation; readable results remain in bot history.
`collectBlocks` mines the nearest blocks of a type and `breakBlockAt` mines one
specific block with coordinate, loaded-block and breakability checks; `useOn` is
for right-click interactions only, rejects pickaxes on every target, and reports
progress only for verified interactions (buckets, farming, shears, feeding).
Text, summary, code, vision and embedding interfaces retain their contracts.

Several calls in one reply are carried out in order, and one that fails does not stop
the next. The exception is a walk to a place (`goToPlayer`, `goToCoordinates` and the
like) that did not get there: what the same reply was to do there is answered "NOT
executed". Questions, other walks, actions at coordinates of their own and those that
are the same anywhere (`equip`, `setMode`) still go on, and so does the rest once a
later walk gets there.

Native mode uses `profiles/defaults/tools/*.xml`. With legacy commands,
`prompt_format: "xml"` selects `profiles/defaults/commands/*.xml`; `"auto"`
retains JSON prompts. The old `use_xml_prompts` flag still works. Explicit
profile prompts win over templates. Fresh world state ends each native request
rather than being baked into static rules.

[Notes for your bots](owner-notes.md) are part of the instructions in every mode.

### How things stand

The stats and the inventory go with every native request as raw numbers, and what they
mean is left to the model. With `situation` on (it is off by default), a request ends with
what is worth acting on, in a line each:

- the bag is full, or has four slots or fewer left;
- there is no food left, or four pieces or fewer that the bot eats by itself;
- night falls within three minutes, or how long it still lasts;
- tools that are about to break;
- how far home is and which way, when it is more than 32 blocks off and a place named
  `home` or `base` is saved (`!rememberHere`).

```text
Your bag is nearly full: 3 slots left.
It will be night in about 2 minutes.
Your home is 140 blocks west.
```

When none of it is so, nothing is said. Night and home are told of in the Overworld only. On a
server that keeps its clock stopped, the bot is told that it is night and not for how long. In
creative mode the bag, food and tools are left out. The lines are for that request alone and
are never kept in the conversation. The Brain, the Task, a single agent and the models that
write code get them; the RP agent does not. A text-command profile gets them where its prompt
has `$SITUATION`.

## Narration

```json
{
  "tool_narration": "periodic",
  "tool_narration_every": 3,
  "tool_narration_max_silence_seconds": 30
}
```

`all` narrates each tool, using accompanying assistant content when available and
a factual fallback otherwise. `periodic` updates after N completed calls **or**
T seconds of silence during an active call. Long actions can report actual
mining progress without waiting for another model response. Both cadence
settings apply **only** to `periodic`. `none` suppresses routine tool chatter.
Answers, questions, important blockers and completion remain visible. Recoverable
failures do not announce every retry; repeated failures are explained once in
plain language. Internal action output stays in logs/history. Periodic narration
prefers useful accompanying model text and otherwise describes the action in
ordinary language, without tool names, mode names, coordinates or pathfinding logs.
Cancellation removes timers and pending narration. RP/decision filters cannot
suppress required progress messages.

The single-agent native loop remains busy while waiting for responses and between
tool calls, so idle automatic behavior does not compete with the model's next
action. Once work finishes, automatic behavior resumes. Placing a matching block
that is already present succeeds without using another item or retrying it.
Repeating the same tool call with the same result, repeating a short call cycle,
or making several calls without inventory, new-position, or action progress gets
one warning to the model. Continued stalling ends the loop as blocked instead of
spending the remaining step/call budget; genuine progress resets the detector.
A call that fails in the same words is counted apart: the model is warned the second
time and the work ends as blocked the third. Standing on another block does not
reset that count. A new item, another action done, or a walk or dig that gains
ground does.
A `!goal` self-prompting goal stays active across stalled, failed, or text-only
attempts: the next self-prompt includes a short note, and every failed or
non-progressing attempt backs off (2s, 10s, 30s, then 60s). Native mode asks for
native tools and `endGoal` when complete; legacy mode uses command syntax. Only
completion or explicit stop/`!endGoal` ends the goal. Brain mode manages goals
through Brain tools, so `!goal` self-prompting is refused there; self-prompt
stalls are not emitted as routine chat messages.

## Brain, Task and RP

```json
{
  "use_brain_agent": true,
  "use_rp_agent": true,
  "brain_check_in_seconds": 60
}
```

Brain requires native tools. It manages goals and calls `directTask`,
`injectNote`, `stopTask`, `say` and `wait`. Goal bookkeeping continues to a
handoff or reply. Task executes tools and returns with `taskDone`/`taskBlocked`.
Directives carry IDs, objectives, briefings, constraints, source players, tool
grants and model IDs. `requestTools` only expands grants within normal permissions.
A note (`injectNote`) is for the task it was sent to: when that ends before reading
it, the Brain gets the note back with the result, and the next task never sees it.

Similar corrections become context for healthy work. Explicit replacement
cancels the old action/request before starting another. Plain `stop` (optionally
addressed to the bot by name) cancels without inference. Stale model replies and
cancelled action continuations cannot start work. Repeated unchanged tasks are
bounded. Completion wakes Brain once; timed checks run only with an active
directive. `brain_check_in_seconds: 0` disables timed checks.

A death ends the job. Once the bot is back and has stayed alive for a few seconds,
the Brain is told which job was cut short and decides what comes next. Deaths close
together are told together. After a player's stop a death asks nothing, over a restart
too, until someone speaks to the bot again.

### What a stop ends

Who asks decides how much a stop ends. A model halts the bot; it doesn't throw away what a player asked for.

| The stop | What the bot is doing | The work it was asked for |
|---|---|---|
| A player's: `!stop`, or on native tools a plain "stop" | Halted | Ended, with everything waiting behind it. No model is asked |
| `stop` run from the MindServer page | Halted | Ended, the same way |
| `stop` called by the Task | Halted | Goes on: the Task is told the bot has stopped, and takes its next step |
| `stop` called by the single agent (no Brain) | Halted | Goes on, the same way. The next player's message still gets its answer |
| `stopTask` called by the Brain | Halted | That task ends. The Brain is asked what comes next, unless it said so in the same reply |

A stop also drops an endless follow the bot would pick up again when idle. A player's plain "stop" ends a `!goal` too;
the others leave it on, and `!endGoal` ends it.

A message a player sent within `listen_cooldown` of a model's stop is still answered: the model had not read it
when it stopped the bot. A player's own stop acts at once, without that wait, and drops the answer to what was said
before it.

Inventory goals are checked against actual held items. A failed check prevents
the rest of its completion announcement batch. RP can rewrite Brain replies but
is optional (`use_rp_agent: false`); narration bypasses it. This is supervisory
Brain plus a separate optional decision service. The Discord Instinct/Deepthink
description is design context, not an additional implemented layer.

`agent_max_steps` (50), `agent_max_tool_calls` (80) and
`max_tool_calls_per_response` (12) bound loops/batches.
`request_timeout_seconds` (120) bounds native requests. Stopping aborts supported
provider requests and ignores late replies; consumed usage is not refunded.
A Brain that could not be told how a task went, because its request failed, is told
again after 30 seconds, then after 1, 2 and 4 minutes more.

Versioned goals, checklists, RP notes, locations and directive snapshots are
saved atomically in `bots/<name>/memory.json`. Enable `load_memory` to restore.
Existing history files remain readable; corrupt files are preserved separately
and startup continues. Locations and active objectives require the same
server/world/dimension scope. Restored objectives are reassessed against fresh
state. Set `world_id` when a server hides its seed or you need explicit world
identity. Generated augment registrations remain session-local.

## Bots talking to each other

Bots of one MindServer talk in conversations of two. `startConversation` opens one, what each says is then sent to
the other, and `endConversation` closes it. It works the same whichever way each bot calls its tools: native tools,
text commands, or a Brain on either side.

- **An ending reaches the other bot.** It goes as a message that carries `!endConversation("name")`, sent for a bot
  on native tools and written by a model on text commands. The conversation is over on both sides at once, even
  for a bot that is busy. The same goes for a bot told `!stfu`, and for one that turns to another bot.
- **An ending asks no model anything.** The other bot finds it in its history, a Brain in its own, with the last
  words said. A goodbye is not answered, so two bots can't go on saying goodbye, and work one asked of the other
  goes on. A goal paused for the conversation is taken up again.
- **A third bot that asks for a conversation is turned away,** each time it asks, by an ending with the words "I'm
  talking to someone else, try again later."
- **A bot that waits for an answer** and has nothing to do is told so after 30 seconds, then after 60, 120 and so
  on, for as long as the conversation lasts.
- **A request that fails** is said in open chat, where people see it, and not to the other bot, which would answer it.
- **A partner that leaves the game** ends the conversation after ten seconds, and the bot is told once.
  A bot that restarts with its memory takes the conversation up again, and the other joins in, also when it had
  given the first up.
- **A player's stop ends work, not a conversation.** `!stfu` ends both.

## Role models and task selection

`brain_model`, `task_model` and `rp_model` accept the same string/object model
configuration as `model`; each falls back to it. `code_model` and `vision_model`
still work. To let Brain choose a Task endpoint:

```json
{
  "brain_model": "ollama/planner",
  "task_model": "ollama/worker",
  "rp_model": "ollama/social",
  "model_selection": {
    "enabled": true,
    "default_task_model": "worker",
    "models": [
      {"id": "worker", "model": "ollama/worker", "notes": "Routine gathering", "scores": {"mining": 8}},
      {"id": "planner", "model": "ollama/planner", "notes": "Complex tasks"}
    ]
  }
}
```

These are placeholder names; configure installed/available models. Only enabled
roster IDs can be selected. Entries require unique IDs and configured models.
Notes/scores are user hints, not benchmark guarantees. One endpoint is retained
for each directive.

## Optional decisions and usage

`decisions.enabled` defaults to false and makes no calls when disabled.
Providers `typesafe`, `openrouter` and `openai` use typed predicate, choice and
score contracts. Applications are chat addressing/intent, done/blocked/continue
checks and evidence-based subjective goal checks, independent of Task routing.

```json
{
  "decisions": {
    "enabled": true,
    "provider": "openrouter",
    "timeout_ms": 4000,
    "min_confidence": 0.6,
    "min_probability": 0.85,
    "chat_triage": true,
    "task_status": true,
    "goal_check": true
  }
}
```

Keys come from `TYPESAFE_API_KEY`, `OPENROUTER_API_KEY` or `OPENAI_API_KEY` in
`keys.json`/environment. Optional `model`, `url`, `api_key: "env:MY_KEY"` and
`pricing` override defaults. Uncertainty, refusals, malformed answers, missing
keys, timeouts and outages fall back to ordinary Brain/Task behavior. Explicit
stops bypass decisions. Decisions cannot override inventory checks. Confirm
account/model endpoint access; adapter tests do not establish access. Wire
references: [TypeSafe OpenAPI](https://api.typesafe.ai/openapi.json) and
[OpenAI Decisions](https://developers.openai.com/api/reference/resources/decisions/methods/create).

`usage_budget` accepts optional `usd_per_session`, `usd_per_day` and
`tokens_per_hour`; `null` disables a limit. Instrumented Brain, Task, RP,
summaries, code/vision requests and decisions share the meter. Daily/hourly
windows persist in `bots/<name>/usage.json`; session totals reset. Calls, tokens,
cached input, latency and available costs are exposed through MindServer.
Provider errors may omit usage. Unknown prices stay unknown.

`model_pricing` supplies `input_per_million`, `output_per_million` and optional
`cached_input_per_million` in USD for default role models. Roster entries and
decisions accept their own `pricing`. Use accurate rates for configured models.
A request that was cancelled or failed, or a reply that left its figures out, is
charged as much as the dearest finished request of its model; one the provider
turned away (a rate limit, a bad request) or that never reached it (no network)
ran no model and costs nothing. With a
USD cap, a response from a model that has never given a price blocks subsequent
inference rather than pretending it was free. Limits are checked before requests;
a completed or concurrently in-flight request can cross a cap. They are not a
billing guarantee.
Prefer token limits when reliable cost data is unavailable.

Replies without token counts pause further requests the same way when a token cap
is enabled.
Unknown daily costs remain flagged across restarts; restarting does not turn
unpriced usage into zero-cost usage.

MindServer's **Agent status** panel shows effective modes, objective, role models,
goals, usage and decision diagnostics. Settings exposes the corresponding
controls; restart to apply changes.

## Mining and recovery

The prismarine-block patch corrects modern tool-speed material lookup, retaining
harvest restrictions and enchantment/environment effects. Mineflayer waits for
server updates instead of predicting air. Collection revalidates targets/tools,
retries coordinates boundedly, approaches buried ore and counts requested breaks
separately from drops. Failed coordinates expire after 30 seconds or a changed
block state.

Unstuck measures useful travel and expected dig time, allowing healthy stationary
obsidian mining. Recovery/cancellation settle actions without routine restarts.
Ownership prevents late work from controlling replacement actions. See
[dependency patches](../patches/README.md).

## Code and existing knowledge tools

`allow_insecure_coding` remains false. `newAction`, `executeCode`, `generateAugment`
and generated augments require it. All generated code runs in the same SES sandbox
(`makeSandboxRunner` in `src/agent/coder.js`); names are validated and
registrations are bot-scoped. Each loop in generated code checks
for a stop at the top of its body, so the code ends when its action is stopped,
and at its action's time limit even when it never awaits. `searchSkills` retains the skill
library; `searchWiki` retains develop's wiki lookup. No LanceDB memory tables or
`searchMemory` tool are required.

## Verification

```sh
npm test
node tests/live/mining_scenarios.js
node tests/live/agent_scenarios.js
node tests/live/narration_scenarios.js
# Uses the model configured in andy.json and consumes its allowance:
node tests/live/agent_scenarios.js --live-model
```

Use Node 22.13+ (tested: 22.23.3). Default tests use local stubs and no paid
inference; discovery tests need loopback permission. Live tests need Java 25 and
a Minecraft Java 26.1.2 jar at `server_data/local-test/server.jar`, or set
`MC_TEST_SERVER_JAR`/`MC_TEST_JAVA`, and `MC_TEST_VERSION` for a jar of another version. Tests create separate worlds ignored by Git,
and each start clears away the worlds of runs over an hour old, keeping what the
scripts wrote there (results, replies, the agent's log); `MC_TEST_KEEP_WORLDS=1`
keeps them whole.
Keep the default test ports (Minecraft 55918 and MindServer 8083) free.

The replay provider accepts JSON/JSONL `{role,text,calls}` records for controller
regressions; optional per-record `delay_ms` reproduces inference gaps and supports
cancellation. The narration scenario uses the default single-agent loop, automatic
torch behavior, real placements and chat output. Run fixtures sequentially when
they share test ports. Gameplay checks use real server state/inventory. See
[verification notes](agent-system-verification.md) and [design provenance](agent-system-roadmap.md).
