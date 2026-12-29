# Models and providers

Set a model in a [profile](profiles.md) with a provider and model name, such as `"model": "ollama/your-installed-model"`, or a model object for full control.

## Supported APIs

| API | Key in `keys.json` | Model string |
| :--- | :--- | :--- |
| `andy` | `ANDY_API_KEY` (optional) | `andy/auto/mindcraft` |
| `openai` | `OPENAI_API_KEY` | `openai/<model>` |
| `google` | `GEMINI_API_KEY` | `google/<model>` |
| `anthropic` | `ANTHROPIC_API_KEY` | `anthropic/<model>` |
| `claude-code` | none (signed-in `claude` CLI) | `claude-code/sonnet`, `opus`, `haiku` |
| `azure` | `AZURE_OPENAI_API_KEY` (or `OPENAI_API_KEY`) | `azure/<deployment>` |
| `xai` | `XAI_API_KEY` | `xai/<model>` |
| `deepseek` | `DEEPSEEK_API_KEY` | `deepseek/<model>` |
| `ollama` (local) | none | `ollama/your-installed-model` |
| `ollama_cloud` | `OLLAMA_API_KEY` | `ollama_cloud/<model>` |
| `qwen` | `QWEN_API_KEY` | `qwen/<model>` |
| `mistral` | `MISTRAL_API_KEY` | `mistral/<model>` |
| `replicate` | `REPLICATE_API_KEY` | `replicate/<model>` |
| `groq` | `GROQCLOUD_API_KEY` | `groq/<model>` |
| `huggingface` | `HUGGINGFACE_API_KEY` | `huggingface/<model>` |
| `novita` | `NOVITA_API_KEY` | `novita/<model>` |
| `openrouter` | `OPENROUTER_API_KEY` | `openrouter/<vendor>/<model>` |
| `hyperbolic` | `HYPERBOLIC_API_KEY` | `hyperbolic/<model>` |
| `vllm` | none | `vllm/<model>` |
| `cerebras` | `CEREBRAS_API_KEY` | `cerebras/<model>` |
| `mercury` | `MERCURY_API_KEY` | `mercury/<model>` |
| `lmstudio` | none | `lmstudio/<model>` |

Use the exact model name your provider or local server lists, for example `openrouter/google/gemini-2.5-pro`. The `azure` provider needs a model object with your deployment name, endpoint `url` and `params.apiVersion`; see `profiles/azure.json`.

## The Andy API

The default profile can use the [Andy API](https://docs.mindcraft-ce.com/andy/) with no key at all: `andy/auto/mindcraft` prefers models tagged for Mindcraft and falls back to the rest of the pool. Add `ANDY_API_KEY` to `keys.json` for your account's limits. See [Use it from Mindcraft CE](https://docs.mindcraft-ce.com/andy/mindcraft/) and [Limits and usage](https://docs.mindcraft-ce.com/andy/limits/).

## Ollama, locally or in the cloud

- `ollama/modelname` uses a local Ollama server (default `http://127.0.0.1:11434`), no key needed.
- `ollama_cloud/modelname` uses Ollama Cloud directly; set `OLLAMA_API_KEY`.
- Cloud models reached through a signed-in local Ollama server still use `ollama/`.

For the open Andy models to run locally, see [Andy models](andy.md).

## OpenAI

`"params": { "reasoning_effort": "low" }` sets how much a model reasons before it answers. OpenAI's other way to write it,
`"reasoning": { "effort": "low" }`, does the same.

Requests go to OpenAI's responses endpoint, with native tools too. `max_tokens` and `verbosity` in `params` are sent under
the names it has for them. It refuses some others that chat completions takes, such as `presence_penalty` and `seed`. With a
`url` of your own, and on Azure, the bot uses chat completions and sends `params` as they are. There, OpenAI's models from
GPT-5.4 on take native tools only with `"reasoning_effort": "none"`.

## DeepSeek

DeepSeek's own API. With no model named the bot asks for `deepseek-flash`; `deepseek-v4-pro` is its larger one. Both
think before they answer unless told otherwise, which costs output tokens and time on every request:
`"params": { "thinking": { "type": "disabled" } }` turns it off, and `"params": { "reasoning_effort": "low" }` shortens it.

## Model objects

A `model` can be an object with an `api`, and optionally `model`, `url` and `params`. Each role can use a different model:

```json title="andy.json"
"model": {
  "api": "openai",
  "model": "gpt-5.4",
  "url": "https://api.openai.com/v1/",
  "params": { "max_tokens": 1000, "temperature": 1 }
},
"code_model": { "api": "openai", "model": "gpt-5.4-mini" },
"vision_model": { "api": "openai", "model": "gpt-5.4" },
"embedding": { "api": "openai", "model": "text-embedding-3-small" },
"speak_model": "openai/tts-1/echo"
```

| Field | Used for |
| :--- | :--- |
| `model` | Chat, and the default for every other role |
| `code_model` | Writing code for `newAction` |
| `vision_model` | Interpreting images |
| `embedding` | Picking relevant examples (`andy`, `openai`, `azure`, `google`, `replicate`, `ollama`, `lmstudio`, `qwen`, `mistral`); `false` turns it off |
| `speak_model` | Voice, written `"{api}/{model}/{voice}"` or an object with `api`, `model`, `voice` and optional `url` (`openai` and `google`, or `"system"`) |

Every API has a default model and URL, so those fields are optional. Unsupported embedding models fall back to simple word overlap, which works less well.
