<div>
<h1 align="center">🧠Mindcraft CE⛏️</h1>


<p align="center">Crafting minds for Minecraft with LLMs and <a href="https://prismarinejs.github.io/mineflayer/#/">Mineflayer!</a></p>
<p align="center">The experimental version of <a href="https://github.com/mindcraft-bots/mindcraft">Mindcraft!</a>

<p align="center">
  <a href="docs/FAQ.md#common-issues">FAQ</a> | 
  <a href="https://discord.gg/XT6ZapM4rm">Discord Support</a> | 
  <a href="https://mindcraft-ce.com">Website</a> | 
  <a href="https://docs.mindcraft-ce.com/">Docs</a> |
  <a href="https://andy.mindcraft-ce.com">Andy API</a>
<br>
  <a href="https://docs.mindcraft-ce.com/unleashed/">Mindcraft Unleashed</a> |
  <a href="https://mindcraft-ce.com/blog">Blog</a> |
  <a href="https://www.youtube.com/@MindcraftCE">YouTube Channel</a>
</p>
</div>

> [!Caution]
Do not connect this bot to public servers with coding enabled. This project allows an LLM to write/execute code on your computer. The code is sandboxed, but still vulnerable to injection attacks. Code writing is disabled by default, you can enable it by setting `allow_insecure_coding` to `true` in `settings.js`. Ye be warned.

# New Experimental Features

Mindcraft CE is an experimental fork of [Mindcraft](https://github.com/mindcraft-bots/mindcraft) with its own features and changes from the upstream project.

## Mindcraft CE vs Mindcraft

Comparison with upstream Mindcraft on `develop` (upstream develops independently; see the [Mindcraft repository](https://github.com/mindcraft-bots/mindcraft)):

| Area | Mindcraft (upstream `develop`) | Mindcraft CE (`develop`) |
|------|-------------------------------|--------------------------|
| Default model | Your own provider and API key | [Andy API](https://docs.mindcraft-ce.com/andy/) by default; works without a key, and a free key raises the limits |
| Agent interface | Model replies with JSON `command` blocks; players use `!commands` | Native tool calling on by default; set `use_function_calling: false` for the legacy `!command` text agent. Players can still type [`!commands`](docs/commands.md) in chat |
| Orchestration | Single agent with self-prompting | Optional Brain/Task/RP agents, decision classifier, per-task model selection, narration controls and versioned goal/agent state memory ([agent system](docs/agent-system.md)) |
| Model providers | Standard provider set, including `claude-code`, Azure and LM Studio | Adds `andy` and `ollama_cloud` |
| Fair play & perception | Bot queries all loaded chunks and tracked mobs | Opt-in `fair_play`: searches only find what a survival player could see ([fair play](docs/fair-play.md), [perception](docs/perception.md)) |
| World memory | Summarized conversation memory only; no block, chest or place memory | Opt-in `world_memory`: remembers seen blocks, chests, places and changes ([world memory](docs/world-memory.md)) |
| Smelting | Stands at one open furnace until it is done | Opt-in `smelting`: a free furnace loaded, shut and come back to, several at once for a big smelt, blast furnaces and smokers, or load and leave ([smelting](docs/smelting.md)) |
| Notes for your bots | Written into each profile's prompts | What you write in `bots/notes/` is in every bot's instructions, for all servers or for one ([owner's notes](docs/owner-notes.md)) |
| Vision & building | Legacy screenshot vision | Opt-in native vision tools, building and block-state inspection, explicit block-state placement and non-destructive walking ([native vision](docs/native-vision.md), [block states](docs/block-state-tools.md), [walking](docs/walking-tool.md)) |
| Mapping | Not included | Optional [Cartography](docs/cartography.md) map service with terrain prompts, map commands and long-range routing |
| Prompt caching | Not included | Stable prompt layout and Claude prompt caching ([prompt caching](docs/prompt-caching.md)) |
| Minecraft support | Up to v1.21.11 | Default `26.1.2`; older versions via `minecraft_version` or `"auto"` |
| MindServer | Web UI with sessions, bot history and firehose | Adds a page per bot with its map, goals, costs and live activity, settings that change while it plays, and `MINDCRAFT_BIND_HOST` and `MINDCRAFT_CONTROL_TOKEN` auth for non-loopback access ([the page](docs/mindserver-page.md), [access](#mindserver-access)) |

> [!Note]
> MineCollab and its task runner were removed from both projects after release v0.1.4 ([MineCollab](#minecollab)). Native vision screenshots need a server version supported by the bundled viewer (up to 1.21.4); building tools work independently. See [docs/native-vision.md](docs/native-vision.md) for limits.

## Branches

| Branch | Focus | Status | Key Features |
|--------|-------|--------|--------------|
| `stable` | Production ready | Stable | Confirmed working snapshot |
| [`develop`](#develop) | Active development | Beta | Mindcraft CE features and the [agent system](#agent-system) |

> [!Warning]
> Some of the new features may not work right, proceed at your own risk. If you encounter problems, consider contributing by submitting a pull request to the corresponding branch.

## Develop

`develop` is the default branch and includes the agent system described below.

### 🦙 Andy API
The [Andy API](https://andy.mindcraft-ce.com/) is Mindcraft CE's OpenAI-compatible model gateway. Mindcraft CE uses it by default through `andy/auto/mindcraft` in `andy.json`, and ordinary OpenAI-compatible clients can use the same endpoint.

You can use the API without a key; anonymous access is limited to 6 requests a minute and 120 a day. A free Mindcraft CE account and API key raise the rate limits (30 requests a minute and 2,000 a day on the free tier) and add a cost-based usage allowance shared across your models, keys and bots. The allowance normally uses a 5-hour session window and a 7-day weekly window. Live models, limits, plans and your usage are on the [Andy dashboard](https://andy.mindcraft-ce.com/); see [Limits and usage](https://docs.mindcraft-ce.com/andy/limits/) for how the allowance and bonuses work.

#### Get a free Andy key

1. Sign in at [andy.mindcraft-ce.com/keys](https://andy.mindcraft-ce.com/keys) with your Mindcraft CE account.
2. Create a key on the **API keys** page. The secret is shown once.
3. Add it to `keys.json` as `ANDY_API_KEY`, or set the `ANDY_API_KEY` environment variable.

Mindcraft CE warns at startup when it is about to use the Andy API anonymously. Several keys do not multiply capacity: keys exist to separate projects, rotate safely and cap their own usage, while the account's allowance is shared.

#### Models, routers and endpoints

`auto` picks from the live model pool and fails over when a provider has trouble. `auto/mindcraft` (the default profile) prefers models tagged for Mindcraft and falls back to the rest of the pool; built-in routers such as `auto/reliable` and `auto/fast` reorder it by measured performance. Ask `GET /api/v1/models` or open [andy.mindcraft-ce.com/models](https://andy.mindcraft-ce.com/models) for the current list, and read `X-Andy-Model` on a response to see which model answered. See [Models and routers](https://docs.mindcraft-ce.com/andy/models/).

For OpenAI-compatible clients, use:

```text
https://andy.mindcraft-ce.com/api/v1/
```

The gateway serves `/api/v1/chat/completions`, `/api/v1/responses`, `/api/v1/embeddings`, `/api/v1/audio/speech`, `/api/v1/audio/transcriptions` and `/api/v1/models`; the same routes under `/v1` remain as compatibility aliases. Andy API supports embeddings through `/api/v1/embeddings`, and the `andy/auto` routers select an embedding-capable model automatically. Mindcraft CE's own `speak_model` still supports only `openai` and `google` for remote voice synthesis (or `"system"` for local TTS).

You do not need to run the Andy API local client or open a port to use the API. See the [Andy API documentation](https://docs.mindcraft-ce.com/andy/) for the full contract.

#### Share requests for training

**Share Andy requests for training** is off by default. Use the checkbox in MindServer's bot settings or set `"andy_data_sharing": true` in `settings.js` to opt in. This sends `X-Mindcraft-Data-Log: allowed` on requests to the official Andy API, so Andy keeps those prompts and replies for training and applies the sharing bonus (0.25× to your usage multiplier). Requests without an Andy API key are always kept. With a key, Andy follows either this per-bot opt-in or the **Share my prompts and replies** setting on the [Andy site](https://andy.mindcraft-ce.com/account), which is off by default. See [Andy client headers and retention](https://docs.mindcraft-ce.com/andy/mindcraft-clients/) and [Data and privacy](https://docs.mindcraft-ce.com/andy/privacy/).

## Agent System

Native function calling is **enabled by default**. Brain/Task/RP orchestration, decision endpoints and task-model selection are **off by default**. See the [settings guide](https://github.com/mindcraft-ce/mindcraft-ce/blob/develop/docs/agent-system.md) and [verification results and limits](https://github.com/mindcraft-ce/mindcraft-ce/blob/develop/docs/agent-system-verification.md).

- **`use_function_calling`** uses native tools backed by the existing command implementations. Set it to `false` to keep using the legacy text-command agent, including with a provider that lacks native tool support. Players can still enter `!commands` in either mode.
- **`use_brain_agent`** enables a supervisory Brain, a Task executor and optional RP replies with explicit handoffs and saved goals.
- **`decisions.enabled`** enables a separate classifier. Without Brain, it only classifies player chat. MindServer ADMIN messages bypass it. With Brain, it also helps check task progress and goals. It needs a supported decision endpoint and credentials.
- **`model_selection.enabled`** lets Brain choose a Task model from your configured roster for each task. Fixed `brain_model`, `task_model` and `rp_model` overrides are also available; empty values use the main model.
- **`tool_narration`** selects `all`, `periodic` (default), or `none`. Periodic updates use plain language after three completed tools or 30 seconds of silence during work. Questions, completion and important blockers remain visible.
- **`prompt_format`** selects `auto` or `xml`. Explicit profile prompts and the legacy `use_xml_prompts` flag remain supported.
- **`load_memory`** restores saved conversation and agent state at startup. It defaults to `false`; memory is saved automatically. With the default setting, a restart starts fresh. Agents loaded from a saved MindServer session always restore theirs.

Ordinary mining, crafting and building use predefined tools and work with `allow_insecure_coding: false`. That flag controls generated executable code. Mining fixes cover tool speed, server-confirmed breaks and overhead reach. Idle automatic behavior no longer competes between native tool calls.

Default prompts remain in `_default.json`; XML templates are under `profiles/defaults/commands/` and `profiles/defaults/tools/`. Provider text, vision, and embedding interfaces remain available. ACP and retrieval-augmented memory are deferred. Skill documentation, wiki lookup, and example embeddings remain available.

### Other Features

- **Fair play and perception** (`fair_play`): searches answer only from what the bot can see, using a shared perception layer. See [docs/fair-play.md](docs/fair-play.md) and [docs/perception.md](docs/perception.md).
- **World memory** (`world_memory`): remembers seen blocks, chest containers and places, and notices changes. Adds `!recall`, `!places` and `!namePlace`. See [docs/world-memory.md](docs/world-memory.md).
- **Smelting** (`smelting`): `!smeltItem` uses only a furnace nobody is using, plans the fuel, shuts the furnace while it works, and shares a big smelt between several. `!loadFurnace` and `!collectFurnace` leave one working while the bot does something else. See [docs/smelting.md](docs/smelting.md).
- **Notes for your bots** (`owner_notes`): `.md` files in `bots/notes/` tell every bot a server's rules and commands, or what belongs to whom. A folder can be for one server or one bot, and a change is read while they play. See [docs/owner-notes.md](docs/owner-notes.md).
- **How things stand** (`situation`): each request ends with what is worth acting on, such as a bag nearly full, night about to fall or a tool about to break, and with nothing when nothing is. See [docs/agent-system.md](docs/agent-system.md#how-things-stand).
- **Native vision and building tools** (`native_vision`, `building_tools`): image-aware native tools, building and block-state inspection, explicit block-state placement, and non-destructive walking. See [docs/native-vision.md](docs/native-vision.md), [docs/block-state-tools.md](docs/block-state-tools.md) and [docs/walking-tool.md](docs/walking-tool.md).
- **Prompt layout and caching** (`prompt_caching`): stable request layout and Claude prompt cache controls. See [docs/prompt-caching.md](docs/prompt-caching.md).
- **Minecraft 26.1 support**: defaults to `26.1.2`; set `minecraft_version` to an older version or `"auto"`. Native vision screenshots still need a viewer-supported 1.21.x server (up to 1.21.4).
- **Synced upstream work**: combat, reflex and mode updates, MindServer sessions, bot history and firehose, hardened generated-code sandbox and dependency patch fixes.

## Cartography

Optional support for [Cartography for Mindcraft-CE](https://github.com/milkucha/cartography-service), a small
local map service (Python, standard library only). The bot sends it the chunks it loads, and the service builds
a terrain map of the Overworld from what the bot has seen. With it, the bot gets:

- a short terrain summary in its prompt (`$TOPOGRAPHY`)
- map commands: `!topography`, `!overview`, `!flatAreas`, `!shoreline`, `!landforms`, `!area_composition`,
  `!bridgeSpan` and `!mapRecall`
- long-range routing for `!goToCoordinates` and `!goToRememberedPlace`

It is off by default. Start the service, then enable it in `settings.js` or a profile:

```bash
python main.py --name my-world   # in the cartography-service checkout
```
```json
{ "cartography_enabled": true, "cartography_service_url": "http://127.0.0.1:8090" }
```

See [docs/cartography.md](docs/cartography.md) for per-bot settings and how routing works, and the
[service README](https://github.com/milkucha/cartography-service) for the service itself.

# Getting Started
## Requirements

- [Minecraft Java Edition](https://www.minecraft.net/en-us/store/minecraft-java-bedrock-edition-pc) (up to and including 26.1.2; native vision screenshots need a viewer-supported 1.21.x server, up to 1.21.4)
- [Node.js Installed](https://nodejs.org/) (use Node 22, v22.13 or newer. `nvm use` selects the configured version)
- An available model from a [supported provider](#model-customization). The default profile uses Andy API; local Ollama and LM Studio are also supported. Provider credentials are needed only when your chosen service requires them.

> [!Important]
> If installing node on windows, ensure you check `Automatically install the necessary tools`
>
> If you encounter `npm install` errors on macOS, see the [FAQ](docs/FAQ.md#common-issues) for troubleshooting native module build issues

## Install and Run

1. Make sure you have the requirements above.

2. Download the [latest release](https://github.com/mindcraft-ce/mindcraft-ce/releases/latest) and unzip it, or clone the repository.

3. Copy `keys.example.json` to `keys.json` and fill in credentials required by your chosen provider. Set the model in `andy.json` or another profile. The default `andy.json` uses `andy/auto/mindcraft`; the default Andy configuration and local providers do not require a paid API key, and a [free Andy key](#get-a-free-andy-key) raises the anonymous limits and adds an account usage allowance.

4. In terminal/command prompt, run `npm install` from the installed directory. Vision and the browser view (`allow_vision`, `render_bot_view`) need packages that are an optional install; `npm install --omit=optional` leaves them out if you don't use either

5. Start a Minecraft Java server or open a world to LAN. Set `host`, `port` and `auth` in `settings.js` to match it. A LAN world's displayed port can change each time. The sample configuration uses `localhost:55916`.

6. Run `node main.js` from the installed directory

If you encounter issues, check the [FAQ](docs/FAQ.md#common-issues) or find support on [discord](https://discord.gg/XT6ZapM4rm). We are currently not very responsive to github issues.


# Configuration
## Model Customization

You can configure project details in `settings.js`. [See file.](settings.js)

You can configure the agent's name, model, and prompts in a profile such as `andy.json`. Use a provider/model string such as `"model": "ollama/your-installed-model"`, or a model object as shown below. Provide credentials when the selected provider requires them. See the supported APIs below.

<details>
<summary><strong>⭐ VIEW SUPPORTED APIs ⭐</strong></summary>

<table>
  <thead>
    <tr>
      <th>API Name</th>
      <th>Config Variable</th>
      <th>Docs</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td><pre>andy</pre></td>
      <td><pre>ANDY_API_KEY</pre> (optional)</td>
      <td><a href="https://docs.mindcraft-ce.com/andy/">docs</a></td>
    </tr>
    <tr>
      <td><pre>openai</pre></td>
      <td><pre>OPENAI_API_KEY</pre></td>
      <td><a href="https://platform.openai.com/docs/models">docs</a></td>
    </tr>
    <tr>
      <td><pre>google</pre></td>
      <td><pre>GEMINI_API_KEY</pre></td>
      <td><a href="https://ai.google.dev/gemini-api/docs/models/gemini">docs</a></td>
    </tr>
    <tr>
      <td><pre>anthropic</pre></td>
      <td><pre>ANTHROPIC_API_KEY</pre></td>
      <td><a href="https://docs.anthropic.com/claude/docs/models-overview">docs</a></td>
    </tr>
    <tr>
      <td><pre>claude-code</pre></td>
      <td>n/a (signed-in <a href="https://claude.com/claude-code">Claude Code</a> CLI)</td>
      <td><a href="https://claude.com/claude-code">docs</a> (<pre>claude-code/sonnet</pre>, <pre>opus</pre>, <pre>haiku</pre>)</td>
    </tr>
    <tr>
      <td><pre>azure</pre></td>
      <td><pre>AZURE_OPENAI_API_KEY</pre> (or <pre>OPENAI_API_KEY</pre>)</td>
      <td><a href="https://learn.microsoft.com/azure/ai-services/openai/">docs</a></td>
    </tr>
    <tr>
      <td><pre>xai</pre></td>
      <td><pre>XAI_API_KEY</pre></td>
      <td><a href="https://docs.x.ai/docs">docs</a></td>
    </tr>
    <tr>
      <td><pre>deepseek</pre></td>
      <td><pre>DEEPSEEK_API_KEY</pre></td>
      <td><a href="https://api-docs.deepseek.com/">docs</a></td>
    </tr>
    <tr>
      <td><pre>ollama (local)</pre></td>
      <td>n/a</td>
      <td><a href="https://ollama.com/library">docs</a></td>
    </tr>
    <tr>
      <td><pre>ollama_cloud</pre></td>
      <td><pre>OLLAMA_API_KEY</pre></td>
      <td><a href="https://docs.ollama.com/cloud">docs</a></td>
    </tr>
    <tr>
      <td><pre>qwen</pre></td>
      <td><pre>QWEN_API_KEY</pre></td>
      <td><a href="https://www.alibabacloud.com/help/en/model-studio/developer-reference/use-qwen-by-calling-api">Intl.</a>/<a href="https://help.aliyun.com/zh/model-studio/getting-started/models">cn</a></td>
    </tr>
    <tr>
      <td><pre>mistral</pre></td>
      <td><pre>MISTRAL_API_KEY</pre></td>
      <td><a href="https://docs.mistral.ai/getting-started/models/models_overview/">docs</a></td>
    </tr>
    <tr>
      <td><pre>replicate</pre></td>
      <td><pre>REPLICATE_API_KEY</pre></td>
      <td><a href="https://replicate.com/collections/language-models">docs</a></td>
    </tr>
    <tr>
      <td><pre>groq (not grok)</pre></td>
      <td><pre>GROQCLOUD_API_KEY</pre></td>
      <td><a href="https://console.groq.com/docs/models">docs</a></td>
    </tr>
    <tr>
      <td><pre>huggingface</pre></td>
      <td><pre>HUGGINGFACE_API_KEY</pre></td>
      <td><a href="https://huggingface.co/models">docs</a></td>
    </tr>
    <tr>
      <td><pre>novita</pre></td>
      <td><pre>NOVITA_API_KEY</pre></td>
      <td><a href="https://novita.ai/model-api/product/llm-api?utm_source=github_mindcraft&utm_medium=github_readme&utm_campaign=link">docs</a></td>
    </tr>
    <tr>
      <td><pre>openrouter</pre></td>
      <td><pre>OPENROUTER_API_KEY</pre></td>
      <td><a href="https://openrouter.ai/models">docs</a></td>
    </tr>
    <tr>
      <td><pre>hyperbolic</pre></td>
      <td><pre>HYPERBOLIC_API_KEY</pre></td>
      <td><a href="https://docs.hyperbolic.xyz/docs/getting-started">docs</a></td>
    </tr>
    <tr>
      <td><pre>vllm</pre></td>
      <td>n/a</td>
      <td>n/a</td>
    </tr>
    <tr>
      <td><pre>cerebras</pre></td>
      <td><pre>CEREBRAS_API_KEY</pre></td>
      <td><a href="https://inference-docs.cerebras.ai/introduction">docs</a></td>
    </tr>
    <tr>
      <td><pre>mercury</pre></td>
      <td><pre>MERCURY_API_KEY</pre></td>
      <td><a href="https://www.inceptionlabs.ai/">docs</a></td>
    </tr>
    <tr>
      <td><pre>lmstudio</pre></td>
      <td>n/a</td>
      <td><a href="https://www.lmstudio.ai/">docs</a></td>
    </tr>
  </tbody>
</table>

</details>

For more comprehensive model configuration and syntax, see [Model Specifications](#model-specifications). The `azure` provider needs a model object with your deployment name, endpoint `url` and `params.apiVersion`; see [profiles/azure.json](profiles/azure.json).

### Ollama Cloud and local Ollama

Use `ollama/modelname` for a local Ollama server (default: `http://127.0.0.1:11434`),
with no API key required. Use `ollama_cloud/modelname` for direct Ollama Cloud
access and set `OLLAMA_API_KEY` in `keys.json` or your environment. `ollamacloud/`
and `ollama-cloud/` are also accepted prefixes.

Cloud models accessed through a signed-in local Ollama server still use `ollama/`;
the local server handles authentication. Use the model name recognized by the
server you connect to. See the example profiles for [local Ollama](profiles/ollama.json)
and [Ollama Cloud](profiles/ollama_cloud.json).

For Andy model downloads and model-specific setup, see the [Mindcraft CE Hugging Face collection](https://huggingface.co/collections/Mindcraft-CE). Use the exact model name installed in your chosen local server.

## Online Servers
To connect to online servers your bot will need an official Microsoft/Minecraft account. You can use your own personal one, but will need another account if you want to connect too and play with it. To connect, change these lines in `settings.js`:
```javascript
"host": "111.222.333.444",
"port": 55920,
"auth": "microsoft",

// rest is same...
```
> [!Important]
> The bot's name in the profile.json must exactly match the Minecraft profile name! Otherwise the bot will spam talk to itself.

To use different accounts, Mindcraft will connect with the account that the Minecraft launcher is currently using. You can switch accounts in the launcher, then run `node main.js`, then switch to your main account after the bot has connected.

## MineCollab

MineCollab, the benchmark of collaborative tasks from the [paper](https://mindcraft-minecollab.github.io/index.html), is no longer part of Mindcraft or Mindcraft CE. Its tasks, evaluation scripts and the `--task_path` and `--task_id` options were removed after release v0.1.4; Mindcraft CE also removed its remaining MineCollab profiles.

To run MineCollab, use [upstream release v0.1.4](https://github.com/mindcraft-bots/mindcraft/tree/v0.1.4), which is the last one that contains it, and follow the [instructions in that release](https://github.com/mindcraft-bots/mindcraft/blob/v0.1.4/minecollab.md).

## MindServer access

MindServer binds to `127.0.0.1` by default. Set `MINDCRAFT_BIND_HOST` to choose another address; a non-loopback address requires `MINDCRAFT_CONTROL_TOKEN`. Keep this token private because it authorizes agent management, messaging, and shutdown.

When a token is configured, open `http://localhost:8080/?token=<your-token>` once to authorize the UI. MindServer stores an HttpOnly cookie and redirects to `/`. Automatic UI startup supplies the token for you. Socket.IO control clients supply `auth: { controlToken: "<your-token>" }` when connecting; the Python client reads the token from the environment. Agent processes use separate credentials and have no operator access.

## Docker Container

If you intend to `allow_insecure_coding`, it is a good idea to run the app in a docker container to reduce risks of running unknown code. This is strongly recommended before connecting to remote servers, although still does not guarantee complete safety.

```bash
export MINDCRAFT_CONTROL_TOKEN="$(openssl rand -hex 32)"
docker build -t mindcraft . && docker run --rm --add-host=host.docker.internal:host-gateway -p 127.0.0.1:8080:8080 -p 127.0.0.1:3000-3003:3000-3003 -e MINDCRAFT_BIND_HOST=0.0.0.0 -e MINDCRAFT_CONTROL_TOKEN -e SETTINGS_JSON='{"auto_open_ui":false,"profiles":["./profiles/gemini.json"],"host":"host.docker.internal"}' --volume ./keys.json:/app/keys.json --name mindcraft mindcraft
```
or simply
```bash
export MINDCRAFT_CONTROL_TOKEN="$(openssl rand -hex 32)"
docker-compose up --build
```

When running in docker, if you want the bot to join your local minecraft server, you have to use a special host address `host.docker.internal` to call your localhost from inside your docker container. Put this into your [settings.js](settings.js):

```javascript
"host": "host.docker.internal", // instead of "localhost", to join your local minecraft from inside the docker container
```

To connect to an unsupported minecraft version, you can try to use [viaproxy](services/viaproxy/README.md)

# Bot Profiles

Bot profiles are json files (such as `andy.json`) that define:

1. Bot backend LLMs to use for talking, coding, and embedding.
2. Prompts used to influence the bot's behavior.
3. Examples help the bot perform tasks.

## Model Specifications

LLM models can be specified simply as `"model": "gpt-5.4"`, or more specifically with `"{api}/{model}"`, like `"openrouter/google/gemini-2.5-pro"`. See all supported APIs [here](#model-customization).

The `model` field can be a string or an object. A model object must specify an `api`, and optionally a `model`, `url`, and additional `params`. You can also use different models/providers for chatting, coding, vision, embedding, and voice synthesis. See the example below.

```json
"model": {
  "api": "openai",
  "model": "gpt-5.4",
  "url": "https://api.openai.com/v1/",
  "params": {
    "max_tokens": 1000,
    "temperature": 1
  }
},
"code_model": {
  "api": "openai",
  "model": "gpt-5.4-mini",
  "url": "https://api.openai.com/v1/"
},
"vision_model": {
  "api": "openai",
  "model": "gpt-5.4",
  "url": "https://api.openai.com/v1/"
},
"embedding": {
  "api": "openai",
  "url": "https://api.openai.com/v1/",
  "model": "text-embedding-3-small"
},
"speak_model": "openai/tts-1/echo"
```

`model` is used for chat, `code_model` is used for newAction coding, `vision_model` is used for image interpretation, `embedding` is used to embed text for example selection, and `speak_model` is used for voice synthesis. `model` will be used by default for all other models if not specified. Not all APIs support embeddings, vision, or voice synthesis.

All apis have default models and urls, so those fields are optional. The `params` field is optional and can be used to specify additional parameters for the model. It accepts any key-value pairs supported by the api. Is not supported for embedding models.

## Embedding Models

Embedding models are used to embed and efficiently select relevant examples for conversation and coding.

Embedding adapters include `andy`, `openai`, `azure`, `google`, `replicate`, `ollama` (local), `lmstudio`, `qwen` and `mistral`. The selected model must support embeddings. Direct Ollama Cloud does not provide this adapter's embedding interface. `"embedding": false` disables embedding requests; adapters without embeddings fall back to word overlap.

If you try to use an unsupported model, then it will default to a simple word-overlap method. Expect reduced performance. We recommend using supported embedding APIs.

## Voice Synthesis Models

Voice synthesis models are used to narrate bot responses and specified with `speak_model`. Use a string formatted as `"{api}/{model}/{voice}"`, like `"openai/tts-1/echo"`, or an object with `api`, `model`, `voice` and optional `url`. Remote voice synthesis supports `openai` and `google`; `"system"` uses the local system TTS.

## Specifying Profiles via Command Line

By default, the program will use the profiles specified in `settings.js`. You can specify one or more agent profiles using the `--profiles` argument: `node main.js --profiles ./andy.json ./profiles/claude.json`


# Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) for contribution and documentation guidelines. We welcome contributions to the project! We are generally less responsive to github issues, and more responsive to pull requests. Join the [discord](https://discord.gg/XT6ZapM4rm) for more active support and direction.

While AI generated code is allowed, please vet it carefully. Submitting tons of sloppy code and documentation actively harms development.

## Modules

A feature that can be turned on or left off (world memory, fair play) is a module: a folder under `src/agent/` with a manifest, set up through a small kernel instead of edits to `agent.js`. See [docs/framework.md](docs/framework.md) for how one attaches, and how to run a module of your own from `extra_modules/`.

## Patches

Some of the node modules that we depend on have bugs in them. Patches live in `patches/` and `npm install`/`npm ci` apply them automatically through `patches/apply.js`; every required patch must apply or the install fails. To add a patch, change your local node module file and run `npx patch-package [package-name]`. See [patches/README.md](patches/README.md) for what each patch covers.

## Development Team
[@Sweaterdog](https://github.com/Sweaterdog) | [@riqvip](https://github.com/riqvip) | [@uukelele](https://github.com/uukelele) | [@mrelmida](https://github.com/mrelmida)


Also thanks to all the other developers of the Mindcraft project: [@MaxRobinsonTheGreat](https://github.com/MaxRobinsonTheGreat), [@kolbytn](https://github.com/kolbytn), [@icwhite](https://github.com/icwhite), [@Ninot1Quyi](https://github.com/Ninot1Quyi)



## Citation:
This work is published in the paper [Collaborating Action by Action: A Multi-agent LLM Framework for Embodied Reasoning](https://arxiv.org/abs/2504.17950). Please use this citation if you use this project in your research:
```
@article{mindcraft2025,
  title = {Collaborating Action by Action: A Multi-agent LLM Framework for Embodied Reasoning},
  author = {White*, Isadora and Nottingham*, Kolby and Maniar, Ayush and Robinson, Max and Lillemark, Hansen and Maheshwari, Mehul and Qin, Lianhui and Ammanabrolu, Prithviraj},
  journal = {arXiv preprint arXiv:2504.17950},
  year = {2025},
  url = {https://arxiv.org/abs/2504.17950},
}
```

## Contributors

Thanks to everyone who has submitted issues on and off Github, made suggestions, and generally helped make this a better project.

![Contributors](https://contrib.rocks/image?repo=mindcraft-ce/mindcraft-ce)
