<div>
<h1 align="center">🧠Mindcraft CE⛏️</h1>


<p align="center">Crafting minds for Minecraft with LLMs and <a href="https://prismarinejs.github.io/mineflayer/#/">Mineflayer!</a></p>
<p align="center">The experimental version of <a href="https://github.com/mindcraft-bots/mindcraft">Mindcraft!</a>

<p align="center">
  <a href="docs/FAQ.md#common-issues">FAQ</a> | 
  <a href="https://discord.gg/mindcraft-ce">Discord Support</a> | 
  <a href="https://mindcraft-ce.com">Website</a> | 
  <a href="https://andy.mindcraft-ce.com">Andy API</a>
<br>
  <a href="https://www.youtube.com/watch?v=gRotoL8P8D8">Video Tutorial</a> | 
  <a href="https://kolbynottingham.com/mindcraft/">Blog Post</a> | 
  <a href="https://mindcraft-minecollab.github.io/index.html">Paper Website</a> | 
  <a href="https://github.com/mindcraft-bots/mindcraft/blob/main/minecollab.md">MineCollab</a>
</p>
</div>

> [!Caution]
Do not connect this bot to public servers with coding enabled. This project allows an LLM to write/execute code on your computer. The code is sandboxed, but still vulnerable to injection attacks. Code writing is disabled by default, you can enable it by setting `allow_insecure_coding` to `true` in `settings.js`. Ye be warned.

# New Experimental Features

Mindcraft CE is an experimental fork of Mindcraft with its own features and changes from the upstream project.

| Branch | Focus | Status | Key Features |
|--------|-------|--------|--------------|
| `stable` | Production ready | Stable | Confirmed working snapshot |
| [`develop`](#develop) | Active development | Beta | Mindcraft CE features and the [agent system](#agent-system) |

> [!Warning]
> Some of the new features may not work right, proceed at your own risk. If you encounter problems, consider contributing by submitting a pull request to the corresponding branch.

## Cartography

Optional support for [Cartography for Mindcraft-CE](https://github.com/milkucha/cartography-service), a small
local map service (Python, standard library only). The bot forwards the chunks it loads; the service builds a
terrain map from them. With it, the bot gets a short terrain summary in its prompt (`$TOPOGRAPHY`) and map
commands (`!topography`, `!overview`, `!flatAreas`, `!shoreline`, `!landforms`, `!area_composition`,
`!bridgeSpan`, `!mapRecall`), which native tool calling exposes as tools, and long-range routing for
`!goToCoordinates` and `!goToRememberedPlace`. It needs no server mod or world save,
and the bot only knows what it has seen. Only the Overworld is mapped: chunks from other dimensions are sent
with their own dimension and ignored by the service, and the map commands answer that terrain data is
Overworld-only.

**Off by default.** To use it, start the service and enable it in `settings.js` or a profile:

```powershell
python main.py --name my-world      # in the cartography-service checkout
```
```json
{ "cartography_enabled": true, "cartography_service_url": "http://127.0.0.1:8090" }
```

The service URL is resolved per agent: the profile's `cartography_service_url`, then the
`CARTOGRAPHY_SERVICE_URL` environment variable, then `settings.js`, then `http://127.0.0.1:8090`. Give each
bot its own URL in its profile to point bots at different services (different worlds, or a remote service);
a profile `cartography_token` is sent as the bearer token for that service (a profile with its own URL
never sends the global token). `topography_perception`,
`topography_feed` (`bot` or `off`), `topography_routing`, `topography_handback` and `topography_debug` can also be
set per profile.

**Routing.** With `topography_routing` on (the default once Cartography is enabled), `!goToCoordinates` and
`!goToRememberedPlace` ask the service for a route (`GET /route`) when the target is far (its chunk is not
loaded, or it is 96 blocks or more away) and walk it waypoint by waypoint with the ordinary pathfinder,
re-planning at each one. The route only uses ground the bot has seen, goes around wide water and cliffs, and
follows a shoreline when water blocks the way (at most 150 blocks without progress per side, 600 per trip).
The trip hands back to the model, with a short report, when something needs a decision: damage, low health
or food, a player nearby or speaking, a known place or settlement, nightfall on a long trip, a much longer
reroute, the edge of the explored map, or a route that cannot be walked. `topography_handback` changes those
limits: its keys are those of `HANDBACK` in `src/agent/library/route_travel.js`, a number replaces the
default, and `null` or `false` turns that check off (for example `{ "lowHealth": 4, "playerNear": null }`).
Near targets, other dimensions, and
a service that cannot be reached use plain pathfinding as before. While a routed trip runs it does the
`unstuck` mode's job itself (same 20 s threshold, same 3-block move away) and re-plans from there instead of
being cancelled: at most twice per trip, and a bot stuck again within 10 blocks of an earlier spot is handed
back to the `unstuck` mode as usual. `!stop`, other modes and death stop a routed trip as they stop any action.
Cheat-mode commands with a known destination height keep their usual teleport behavior. Set `topography_routing: false` to keep Cartography without routing.

Results and architecture are in the [service README](https://github.com/milkucha/cartography-service).

## Develop

`develop` is the default branch and includes the agent system described below.

### 🦙 Andy API
The [Andy API](https://andy.mindcraft-ce.com/) is Mindcraft CE's OpenAI-compatible model gateway. The current public service is a standalone gateway while the integrated Mindcraft compute-pool and Unleashed platform continue development. Mindcraft CE uses it by default through `andy/auto` in `andy.json`, and it remains usable by ordinary OpenAI-compatible clients.

You can use the API without a key, but anonymous access is limited to 6 requests a minute and 120 a day. A free signed-in key raises that to 30 requests a minute and 2,000 a day; keys do not multiply an account's capacity beyond its tier. The available models and service limits are live and may change, so use the API's model list and documentation for the current values.

#### Get a free Andy key

1. Sign in at [andy.mindcraft-ce.com/keys](https://andy.mindcraft-ce.com/keys).
2. Create a key on the Keys page.
3. Add it to `keys.json` as `ANDY_API_KEY`, or set the `ANDY_API_KEY` environment variable.

Mindcraft CE warns at startup when it is about to use the Andy API anonymously.

#### Share requests for training

**Share Andy requests for training** is off by default. Use the checkbox in MindServer's bot settings or set `"andy_data_sharing": true` in `settings.js` to opt in. This adds the sharing header on requests to the official Andy API and gives those requests the sharing discount. Andy always keeps keyless requests. For keyed requests, Andy follows either this opt-in or the sharing preference you set on the Andy site. [Andy client headers and retention](https://docs.mindcraft-ce.com/andy/mindcraft-clients/)


For OpenAI-compatible clients, use:

```text
https://andy.mindcraft-ce.com/api/v1/
```

> [!Note]
> Andy API supports embeddings through `/api/v1/embeddings`. The `andy/auto` model selects an embedding-capable model automatically.

You do not need to run the Andy API local client or open a port to use the API.

The public endpoint and API contract are documented here independently of the gateway's internal implementation. Any future account or key migration will be announced in advance.

## Agent System

Native function calling is **enabled by default**. Brain/Task/RP orchestration, decision endpoints and task-model selection are **off by default**. See the [settings guide](https://github.com/mindcraft-ce/mindcraft-ce/blob/develop/docs/agent-system.md) and [verification results and limits](https://github.com/mindcraft-ce/mindcraft-ce/blob/develop/docs/agent-system-verification.md).

- **`use_function_calling`** uses native tools backed by the existing command implementations. Set it to `false` to keep using the legacy text-command agent, including with a provider that lacks native tool support. Players can still enter `!commands` in either mode.
- **`use_brain_agent`** enables a supervisory Brain, a Task executor and optional RP replies with explicit handoffs and saved goals.
- **`decisions.enabled`** enables a separate classifier. Without Brain, it only classifies player chat. MindServer ADMIN messages bypass it. With Brain, it also helps check task progress and goals. It needs a supported decision endpoint and credentials.
- **`model_selection.enabled`** lets Brain choose a Task model from your configured roster for each task. Fixed `brain_model`, `task_model` and `rp_model` overrides are also available; empty values use the main model.
- **`tool_narration`** selects `all`, `periodic` (default), or `none`. Periodic updates use plain language after three completed tools or 30 seconds of silence during work. Questions, completion and important blockers remain visible.
- **`prompt_format`** selects `auto` or `xml`. Explicit profile prompts and the legacy `use_xml_prompts` flag remain supported.
- **`load_memory`** restores saved conversation and agent state at startup. It defaults to `false`; memory is saved automatically. With the default setting, a restart starts fresh.

Ordinary mining, crafting and building use predefined tools and work with `allow_insecure_coding: false`. That flag controls generated executable code. Mining fixes cover tool speed, server-confirmed breaks and overhead reach. Idle automatic behavior no longer competes between native tool calls.

Default prompts remain in `_default.json`; XML templates are under `profiles/defaults/commands/` and `profiles/defaults/tools/`. Provider text, vision, and embedding interfaces remain available. ACP and retrieval-augmented memory are deferred. Skill documentation, wiki lookup, and example embeddings remain available.

### 👁️ Enhanced Vision & Models
- Improved vision request handling across all model providers
- Andy API TTS implementation

### 🎯 Other Improvements
- 🐳 Docker support with improved container configuration
- 📊 Multi-agent MineCollab framework
- 🌐 OpenRouter-compatible model configuration

# Getting Started
## Requirements

- [Minecraft Java Edition](https://www.minecraft.net/en-us/store/minecraft-java-bedrock-edition-pc) (up to and including v1.21.11)
- [Node.js Installed](https://nodejs.org/) (use Node 22, v22.13 or newer. `nvm use` selects the configured version)
- An available model from a [supported provider](#model-customization). The default profile uses Andy API; local Ollama and LM Studio are also supported. Provider credentials are needed only when your chosen service requires them.

> [!Important]
> If installing node on windows, ensure you check `Automatically install the necessary tools`
>
> If you encounter `npm install` errors on macOS, see the [FAQ](docs/FAQ.md#common-issues) for troubleshooting native module build issues

## Install and Run

1. Make sure you have the requirements above.

2. Download the [latest release](https://github.com/mindcraft-ce/mindcraft-ce/releases/latest) and unzip it, or clone the repository.

3. Copy `keys.example.json` to `keys.json` and fill in credentials required by your chosen provider. Set the model in `andy.json` or another profile. The default Andy configuration and local providers do not require a paid API key; a [free Andy key](#get-a-free-andy-key) raises the anonymous limits.

4. In terminal/command prompt, run `npm install` from the installed directory. Vision and the browser view (`allow_vision`, `render_bot_view`) need packages that are an optional install; `npm install --omit=optional` leaves them out if you don't use either

5. Start a Minecraft Java server or open a world to LAN. Set `host`, `port` and `auth` in `settings.js` to match it. A LAN world's displayed port can change each time. The sample configuration uses `localhost:55916`.

6. Run `node main.js` from the installed directory

If you encounter issues, check the [FAQ](docs/FAQ.md#common-issues) or find support on [discord](https://discord.gg/mindcraft-ce). We are currently not very responsive to github issues. To run tasks please refer to [Minecollab Instructions](docs/minecollab.md#installation)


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
      <td><a href="https://andy.mindcraft-ce.com/docs">docs</a></td>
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

For more comprehensive model configuration and syntax, see [Model Specifications](#model-specifications).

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

## Tasks

Tasks automatically start the bot with a prompt and a goal item to acquire or blueprint to construct. To run a simple task that involves collecting 4 oak_logs run 

`node main.js --task_path tasks/basic/single_agent.json --task_id gather_oak_logs`

Here is an example task json format: 

```json
{
    "gather_oak_logs": {
      "goal": "Collect at least four logs",
      "initial_inventory": {
        "0": {
          "wooden_axe": 1
        }
      },
      "agent_count": 1,
      "target": "oak_log",
      "number_of_target": 4,
      "type": "techtree",
      "max_depth": 1,
      "depth": 0,
      "timeout": 300,
      "blocked_actions": {
        "0": [],
        "1": []
      },
      "missing_items": [],
      "requires_ctable": false
    }
}
```

The `initial_inventory` is what the bot will have at the start of the episode, `target` refers to the target item and `number_of_target` refers to the number of target items the agent needs to collect to successfully complete the task. 

If you want more optimization and automatic launching of the minecraft world, you will need to follow the instructions in [Minecollab Instructions](docs/minecollab.md#installation)

## MindServer access

MindServer binds to `127.0.0.1` by default. Set `MINDCRAFT_BIND_HOST` to choose another address; a non-loopback address requires `MINDCRAFT_CONTROL_TOKEN`. Keep this token private because it authorizes agent management, messaging, and shutdown.

When a token is configured, open `http://localhost:8080/?token=<your-token>` once to authorize the UI. MindServer stores an HttpOnly cookie and redirects to `/`. Automatic UI startup supplies the token for you. Socket.IO control clients supply `auth: { controlToken: "<your-token>" }` when connecting; the Python client reads the token from the environment. Agent processes use separate credentials and can end a configured task run without operator access.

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

Embedding adapters include `andy`, `openai`, `google`, `replicate`, `huggingface`, `novita` and `ollama` (local). The selected model must support embeddings. Direct Ollama Cloud does not provide this adapter's embedding interface. `"embedding": false` disables embedding requests.

If you try to use an unsupported model, then it will default to a simple word-overlap method. Expect reduced performance. We recommend using supported embedding APIs.

## Voice Synthesis Models

Voice synthesis models are used to narrate bot responses and specified with `speak_model`. This field is parsed differently than other models and only supports strings formatted as `"{api}/{model}/{voice}"`, like `"openai/tts-1/echo"`. We only support `openai` and `google` for voice synthesis.

## Specifying Profiles via Command Line

By default, the program will use the profiles specified in `settings.js`. You can specify one or more agent profiles using the `--profiles` argument: `node main.js --profiles ./andy.json ./profiles/claude.json`


# Contributing

We welcome contributions to the project! We are generally less responsive to github issues, and more responsive to pull requests. Join the [discord](https://discord.gg/mindcraft-ce) for more active support and direction.

While AI generated code is allowed, please vet it carefully. Submitting tons of sloppy code and documentation actively harms development.

## Patches

Some of the node modules that we depend on have bugs in them. To add a patch, change your local node module file and run `npx patch-package [package-name]`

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
