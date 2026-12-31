# Mindcraft CE agent instructions

Mindcraft CE is a Node.js / Mineflayer Minecraft bot powered by language models. Keep the public docs in `docs/` as the canonical documentation source.

## Repository map

- `main.js`, `settings.js`: entry point and global settings.
- `src/agent/`: agent runtime, commands/skills, modes, memory, perception, fair play, brain/task/RP agents, vision and decisions.
- `src/agent/modules.js`, `src/agent/framework/`: the list of the agent's modules (self-prompting, vision, the tick reflexes, world memory, fair play, smelting, the owner's notes, how things stand, what the MindServer page can do to a bot, the browser view, the live log) and the kernel they attach through; see `docs/framework.md`.
- `src/models/`: provider adapters (`andy`, `openai`, `google`, `anthropic`, `ollama`, `ollama_cloud`, etc.).
- `profiles/`: bot profiles and default prompts/templates.
- `docs/`: user and developer documentation; `docs/site-meta.json` holds docs-site metadata.
- `patches/`: dependency patches and `apply.js`.
- `tests/`: unit, live and integration tests; `services/viaproxy/` is the ViaProxy helper.

## Commands and checks

- `npm test` runs the unit tests.
- `node tests/live/...` runs live tests when the required local Minecraft Java 25 server jar is present (`MC_TEST_SERVER_JAR` / `MC_TEST_JAVA`); keep default test ports free.
- `npm run reinstall` cleans `node_modules` and runs `npm ci`; patches must all apply.
- Use Node 22.13 or newer (`.nvmrc` is 22).

## Documentation rules

- Edit `docs/*.md` as clean GitHub Markdown: one leading `#` title, relative `.md` links, GitHub callouts only, no docs-site front matter or generated files.
- `docs/site-meta.json` controls title, description, order and nav title for the public docs site. Add an entry when adding a page.
- Documentation is published at <https://docs.mindcraft-ce.com/mindcraft-ce/>; maintainers handle publishing from `docs/`.
- Keep the CE docs and `README.md` free of internal infrastructure details.

## Pitfalls

- Never commit `keys.json`, credentials or files under `bots/`; `keys.json` is ignored.
- Do not connect bots to public servers with `allow_insecure_coding` enabled.
- Preserve existing profiles, patches and unrelated working-tree changes. `allow_insecure_coding` defaults to false; predefined tools work without it.
- Keep new settings documented in `settings.js` and the relevant `docs/` page.
- A feature that can be turned on or left off attaches through the kernel (a module in `src/agent/modules.js`), not by edits to `agent.js` or by wrapping the bot's or the agent's methods; `docs/framework.md` has the points there are.
