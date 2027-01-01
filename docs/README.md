# Mindcraft CE docs

Mindcraft CE (Community Edition) runs Minecraft bots driven by large language models. Bots join a world like players, take goals in chat, and mine, craft, build, fight and cooperate. It builds on the original Mindcraft project with native tool calling, an optional Brain, Task and RP agent system, the Andy models and the Andy API.

These docs are published at [docs.mindcraft-ce.com/mindcraft-ce/](https://docs.mindcraft-ce.com/mindcraft-ce/). Edit them here in `docs/`, and see [CONTRIBUTING.md](../CONTRIBUTING.md) for guidelines.

## Start here

1. [Getting started](getting-started.md): Node.js, a Minecraft world and five commands.
2. [Models and providers](models.md): the default profile uses the free [Andy API](https://docs.mindcraft-ce.com/andy/); local Ollama and LM Studio work without any key.
3. [Bot profiles](profiles.md): profiles set the bot's name, models, prompts and examples.

## Going further

- [Commands](commands.md): how to call `!commands` in chat — arguments, quoting and where to find the list.
- [The agent system](agent-system.md): native tools, a supervising Brain, task models and decisions.
- [Fair play](fair-play.md) and [perception](perception.md): limit the bot to what a survival player could see.
- [World memory](world-memory.md): remember seen blocks, chests, places and changes.
- [Smelting](smelting.md): load a furnace, leave it working and come back for what is done.
- [Notes for your bots](owner-notes.md): what your bots should always know, such as a server's rules.
- [Native vision](native-vision.md), [building with block states](block-state-tools.md) and [walking](walking-tool.md): opt-in observation and building tools.
- [Cartography](cartography.md) and [prompt caching](prompt-caching.md): optional map routing and request caching.
- [The browser view](browser-view.md): a page that shows you what the bot sees.
- [Online servers, MindServer and Docker](running.md), and [the MindServer page](mindserver-page.md): what it shows of each bot, and what you can do from it.
- [Andy models](andy.md): open models built for Minecraft, to run locally.
- [The framework](framework.md): for contributors, how a module (self-prompting, vision, the tick reflexes, world memory, fair play, smelting, the owner's notes, how things stand, the browser view, the live log, one of your own) attaches to an agent.

> [!TIP]
> Looking for AI players inside the real game client, with mods? That is [Mindcraft Unleashed](https://docs.mindcraft-ce.com/unleashed/).

## Get help

Check the [FAQ](FAQ.md) first, then ask on the [Discord](https://www.mindcraft-ce.com/discord). The source is on [GitHub](https://github.com/mindcraft-ce/mindcraft-ce).
