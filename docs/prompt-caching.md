# Prompt Caching

Every call to the model sends the tool list, the bot's instructions and the conversation so far, and most of
that is the same as on the call before. Model providers can read a repeated start of a request from a cache
instead of processing it again: cheaper (a tenth of the input price or less on Claude) and quicker to answer.
This page says how Mindcraft lays out a request so that its start repeats, and how Claude is told what to
cache.

## The Layout

Every request is laid out the same way, for every model, by `src/models/prompt_layout.js`, from what changes
least to what changes most:

| Part | Changes when |
|---|---|
| The tools (native tool requests only) | The tool set changes (a blocked action, a new augment), or another role asks (the Brain's tools differ from the Task's) |
| The system prompt: the profile's instructions, the command docs, the current goal, [the owner's notes](owner-notes.md) | A goal is set or dropped, or a note is changed |
| The conversation so far: player messages, the bot's replies and tool calls, tool results, and system notes (deaths, mode changes) where they happened | It only grows during a task; summarizing cuts its start |
| The fresh block: the examples, the code docs, the memory summary, and last the live state (the stats, nearby entities and blocks, the map's terrain block, the inventory, and what [the agent's modules](framework.md) say of how things stand), as far as the template names them | Every call. It is sent once and never kept |

The template decides what is in the fresh block: a part it doesn't name is not sent (except on the native tool
path, which always gets the stats, the inventory and what the modules say). Its changing parts (`$STATS`,
`$TOPOGRAPHY`, `$INVENTORY`, `$SITUATION`, `$MEMORY`, `$EXAMPLES`, `$CODE_DOCS`, `$ACTION`) are taken out of the system
prompt: a line that held only those (or an element they filled, such as `<stats>$STATS</stats>`) goes, and one
note takes the first one's place, saying that what changes, when there is any, comes after the conversation.
This works for any template, a profile's own included; nothing has to be marked in it. Before the bot is in
the world its state is not read, and the rest still comes.

Each section of the fresh block has its own heading, and only the live state's says it takes precedence over
older observations. The memory summary's says the conversation before it is newer, and the examples' that
they are made up and not part of the conversation. The live state comes last, so the block never ends on an
example's answer.

The changing parts that aren't the bot's state belong there too. The memory summary is rewritten whenever the
stored history passes `max_messages` turns (15 by default): it cuts the oldest five and summarizes them, and
during a task that is every two or three steps, since each step stores two turns. In the system prompt, each
rewrite would hide the whole conversation after it from the cache. A task keeps every turn the new summary
covers in its own history, so the model loses nothing by reading it at the end. The examples of the legacy
`!command` mode are picked for each message.

OpenAI, DeepSeek and Gemini cache a repeated start by themselves, and local servers (Ollama, llama.cpp,
LM Studio, vLLM) reuse the work they did for one. How much they reuse is up to them. In twelve-call runs on
GPT-5.4 mini and Gemini 3.5 Flash-Lite, both read only a fixed start of about 2,000 to 2,500 tokens from their
caches, the same with this layout or without it, and Gemini 3.5 Flash read nothing at these sizes (3,000 to
5,500 tokens). OpenAI also takes a `prompt_cache_key`, which helps it send requests that share a start to the
same machine; a profile can set it in its model's `params`, which are passed through to the request.

## Claude

Claude caches only what a request marks. Marking is the Claude client's business, not the prompter's:
`src/models/prompt_cache.js`, called by `claude.js` and by the Claude branch of `_tool_request.js`, puts the
four markers allowed on every native tool request to Claude:

1. the last tool, so a changed goal still finds the tools in the cache;
2. the end of the system prompt;
3. the last block of the conversation that the next call will send again, which leaves the fresh block out;
4. the end of the conversation before the bot's latest turn, where the call before put its last marker.
   Claude looks back only about 20 blocks from a marker for an earlier entry, so a step that adds more (many
   parallel tool calls, each with its result) would otherwise miss it and write the whole history again.

The client knows the fresh block by its headings (`isFreshTurn`).

During a task each call is the last one plus a turn or two, so it reads everything up to its newest turn
from the cache and writes only that turn. Measured on Claude Haiku 5.5, a conversation of twelve requests
from a player: the first call wrote its 7,600-token start to the cache, and the later calls read 96% of
their prompts from it. Without markers, Claude read nothing from its cache. Writing costs a quarter more than
plain input (twice as much with the one-hour lifetime), and a read a tenth or less, so a cached start pays for
itself on the second call.

### The Legacy `!command` Mode

With `use_function_calling: false` the bot answers in text with `!commands`, and Claude's text requests are
marked the same way, without the tools, with the fresh block in a block of its own after the last marker.
Each turn of the conversation stays a block of its own too: a player typing before the bot answers a system
note joins the note's message as a new block, and the marked note stays as it was. Only a request with a fresh
block is marked, as only those are turns of a conversation; the coding prompt goes the same way.

Measured on Claude Haiku 5.5, the same twelve requests in this mode: each call after the first read 87% of
its prompt from the cache, leaving the fresh state and the newest turns uncached.

### The Setting

`prompt_caching` in `settings.js`:

| Value | What it does |
|---|---|
| `"5m"` (default) | A cached start lasts 5 minutes from its last use. Each call renews it, so a busy bot keeps it |
| `"1h"` | An hour, for a bot spoken to with long pauses. Writing costs twice the input price instead of 1.25 times |
| `"off"` | No markers. The request is laid out as for any other model |

Any other value caches as `"5m"`, with a warning.

## Checking That It Works

Usage is counted per role (conversation, task, brain, and so on) and shown with the bot's state on the
MindServer: `cached` is the input tokens read from the cache, `written` those written to it. In a task of
several steps, `cached` should soon be most of `input`. If it stays at zero:

- The request may be shorter than the model's minimum for caching (512 tokens on the newest Claude models,
  up to 4,096 on some older ones). The API ignores the markers then, with no error.
- Something early in the request changes on every call. Set `log_all_prompts` and compare two prompts.

To check against the API itself, after changing how a request is put together (`prompter.js`,
`prompt_layout.js`, `_tool_request.js`, `claude.js`, `prompt_cache.js`, the prompt templates), run
`node tests/live/prompt_cache_check.js --paid`. It is billed, so it won't start without `--paid`. It plays
one task of six steps on Claude Haiku 5.5 (`--model=`, `--steps=` to change them) through the real prompt and
tools, prints what each call read from the cache, wrote and left uncached, and fails unless every step after
the first reads all that the step before it marked, and the fresh state is never marked. `--path=text` plays
the task through the legacy `!command` mode instead. Six steps cost a
fraction of a cent. It needs no game server.

To have a model's own rates count cache writes, add `cache_write_per_million` to `model_pricing` (for
Claude, 1.25 times the input price with `"5m"`, twice it with `"1h"`). Without it, writes are priced as plain
input.

## Known Limits

- Between two conversations the history is stored as text ("Tool call ..." lines and `SYSTEM` results), while
  a task sends tool calls as structured turns. The first call of a new conversation therefore reads only the
  tools and system prompt from the cache, not the turns of the last task.
- Other text requests (the memory summary, the bot-to-bot responder, image descriptions) are sent once each,
  with no fresh block and no markers.
- A cache belongs to one model. Roles set to different models (`brain_model`, `task_model`) each keep their
  own.
