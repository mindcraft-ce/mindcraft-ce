# Contributing to Mindcraft CE

Thanks for helping improve Mindcraft CE. We are generally more responsive to pull requests than GitHub issues; join the [Discord](https://discord.gg/mindcraft-ce) for support and direction.

## Code contributions

- Use Node.js 22.13 or newer and run `npm install` after cloning.
- Keep changes focused. Update or add tests where behaviour changes, and run `npm test`.
- Generated code is sandboxed and disabled by default (`allow_insecure_coding: false`); keep it that way unless your change specifically concerns generated code.
- Never commit `keys.json`, local profiles with credentials, bot data under `bots/`, or live test worlds.
- A feature that can be turned on or left off (world memory, fair play, vision, smelting), or a part of the agent that stands by itself (self-prompting, the tick reflexes), is a module: a folder under `src/agent/` with a manifest, listed in `src/agent/modules.js` and set up through a small kernel instead of edits to `agent.js`. See [docs/framework.md](docs/framework.md) before adding one or attaching to an agent.
- Patches live in `patches/` and are applied automatically by `npm install` / `npm ci` through `patches/apply.js`. To add one, edit the local module and run `npx patch-package [package-name]`, then update [patches/README.md](patches/README.md).
- AI-generated code is allowed, but please vet it carefully. Submitting large amounts of unreviewed code or documentation harms development.

## Documentation

Mindcraft CE's documentation lives in [docs/](docs/) and is published at [docs.mindcraft-ce.com/mindcraft-ce/](https://docs.mindcraft-ce.com/mindcraft-ce/).

- Edit the Markdown files in `docs/` directly. Keep the leading `#` title and use relative links to other docs files, for example `[Models and providers](models.md)`.
- GitHub-style callouts (`> [!NOTE]`) are fine. Do not add site-specific front matter or generated metadata to docs files.
- Page titles, descriptions, navigation order and compact sidebar titles for the public docs site live in [docs/site-meta.json](docs/site-meta.json). Add an entry there when adding a new page.
- Update `README.md` or the relevant `docs/*.md` page whenever you change settings, profiles, providers or behaviour shown to users.
- See [docs/README.md](docs/README.md) for the documentation index.

Maintainers handle publishing the docs site from the files in `docs/`.
