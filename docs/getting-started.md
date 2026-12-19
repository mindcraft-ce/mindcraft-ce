# Getting started

## Requirements

- [Minecraft Java Edition](https://www.minecraft.net/en-us/store/minecraft-java-bedrock-edition-pc), up to and including 26.1.2. Native vision screenshots need a viewer-supported 1.21.x server, up to 1.21.4.
- [Node.js](https://nodejs.org/) 22 (v22.13 or newer).
- A model from a [supported provider](models.md). The default profile uses the Andy API; local Ollama and LM Studio are also supported. You only need credentials when your provider requires them.

> [!IMPORTANT]
> On Windows, tick **Automatically install the necessary tools** when installing Node.js. On macOS, see the [FAQ](FAQ.md) if `npm install` fails to build native modules.

## Install and run

### Download
Get the [latest release](https://github.com/mindcraft-ce/mindcraft-ce/releases/latest) and unzip it, or clone the repository.

### Add credentials
Copy `keys.example.json` to `keys.json` and fill in what your provider needs. The default profile is `andy/auto/mindcraft`; the default Andy configuration and local providers need no paid key.

### Get a free Andy key
The default Andy profile works without a key, but anonymous access is limited to 6 requests a minute and 120 a day. Create a free key at [andy.mindcraft-ce.com/keys](https://andy.mindcraft-ce.com/keys) (sign in with your Mindcraft CE account, then open **API keys**) and add it to `keys.json` as `ANDY_API_KEY`. A free key raises the rate limits to 30 requests a minute and 2,000 a day and adds a cost-based usage allowance shared across your models, keys and bots, with 5-hour session and 7-day weekly windows. See [Limits and usage](https://docs.mindcraft-ce.com/andy/limits/).

### Install dependencies
```bash
npm install
```
Vision and the browser viewer need packages that are an optional install; `npm install --omit=optional` leaves them out if you do not use either.

### Open a world
Start a Java server, or open a world to LAN. Set `host`, `port` and `auth` in `settings.js` to match. `minecraft_version` defaults to `26.1.2`; set it to your server's version or `"auto"` if needed. A LAN world's port can change every time you open it.

### Start the bot
```bash
node main.js
```

The bot joins your world. Talk to it in chat, for example `andy, come here` or `andy, get me some oak logs`.

![An Andy bot in a world, replying in chat after it joins](https://docs.mindcraft-ce.com/img/screenshots/mindcraft-ce-andy-chat.jpg)

## Next

- [Pick a model](models.md)
- [Configure settings](configuration.md)
- Problems? [FAQ](FAQ.md) or the [Discord](https://www.mindcraft-ce.com/discord)
