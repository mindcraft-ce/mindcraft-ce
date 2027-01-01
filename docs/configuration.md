# Configuration

Mindcraft CE reads two files from the install directory:

| File | Holds |
| :--- | :--- |
| `settings.js` | Where to connect, which profiles to load, and global behaviour |
| `keys.json` | Provider credentials (copied from `keys.example.json`; never commit it) |

## Connect to a world

```javascript title="settings.js"
"minecraft_version": "26.1.2", // or a server version like "1.21.11", or "auto"
"host": "localhost",   // or a server address
"port": 55916,         // a LAN world shows its port in chat when you open it
"auth": "offline",     // "microsoft" for online servers, see Running
```

## Choose profiles

```javascript title="settings.js"
"profiles": ["./andy.json"],   // one bot per profile
```

You can also pass profiles on the command line, which overrides `settings.js`:

```bash
node main.js --profiles ./andy.json ./profiles/claude.json
```

## Agent system settings

The agent system adds a few global switches; individual profiles can override them. See [the agent system](agent-system.md) for details.

| Setting | Default | Purpose |
| :--- | :--- | :--- |
| `use_function_calling` | `true` | Native tool calling; `false` uses the legacy text-command agent |
| `use_brain_agent` | `false` | A supervising Brain, a Task executor and optional RP replies |
| `decisions.enabled` | `false` | A fast classifier for chat triage and progress checks |
| `model_selection.enabled` | `false` | Let the Brain pick a Task model per task |
| `tool_narration` | `periodic` | How often the bot narrates its work: `all`, `periodic` or `none` |
| `load_memory` | `false` | Restore saved conversation and state at startup |
| `allow_insecure_coding` | `false` | Allow generated executable code; run in [Docker](running.md#docker) if you enable it |

## Feature settings

Most of these can be overridden per profile in a bot profile.

| Setting | Default | Purpose |
| :--- | :--- | :--- |
| `fair_play` | `"off"` | Restrict searches to what the bot can see: `strict`, `custom` or `off`. See [Fair play](fair-play.md) and [Perception](perception.md) |
| `world_memory` | `false` | Remember seen blocks, chests, places and changes. See [World memory](world-memory.md) |
| `smelting` | `false` | Smelt in a furnace that isn't in use, with the fuel planned and the window shut, or load one and come back later. See [Smelting](smelting.md) |
| `owner_notes` | `true` | What you write in `bots/notes/` is part of what your bots go by. With no notes nothing is added. See [Notes for your bots](owner-notes.md) |
| `situation` | `false` | Tell the model what is worth acting on: a full bag, little food, nightfall, worn tools, the way home. See [How things stand](agent-system.md#how-things-stand) |
| `allow_vision` | `false` | Give the agent a camera: `!lookAtPlayer` and `!lookAtPosition`, whose screenshots the vision model interprets. Off, the agent has neither command |
| `native_vision` | `false` | Enable native vision tools while `allow_vision` is on. See [Native vision and building tools](native-vision.md) |
| `building_tools` | `false` | Building and block-state inspection, explicit block-state placement and non-destructive walking. See [Block states](block-state-tools.md) and [Walking tool](walking-tool.md) |
| `live_log` | `true` | Show what a bot does on its card of the MindServer page, as it happens. See [The MindServer page](mindserver-page.md#activity) |
| `pause_before_tools` | `false` | Start with each tool call waiting for you on the MindServer page. See [The MindServer page](mindserver-page.md#looking-at-each-tool-call-before-it-is-made) |
| `render_bot_view` | `false` | A page that shows you what the bot sees. See [The browser view](browser-view.md) |
| `cartography_enabled` | `false` | Enable the optional Cartography map service. See [Cartography](cartography.md) |
| `prompt_caching` | `"5m"` | Claude prompt cache lifetime: `5m`, `1h` or `off`. See [Prompt caching](prompt-caching.md) |
| `andy_data_sharing` | `false` | Share official Andy requests and replies for training; keyless requests are kept regardless |
| `restrict_to_inventory` | `false` | In cheat or creative mode, place only blocks the bot carries, as in survival, instead of making them out of nothing |
| `extra_modules` | `[]` | Modules of your own to set up after the built-in ones, by name, from the uncommitted `extra_modules/` folder. Not per profile. See [The framework](framework.md) |

Talking to a bot with `!commands`? See [Commands](commands.md) for how to call them.
