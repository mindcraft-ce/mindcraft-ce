# Online servers, MindServer and Docker

## Online servers

Online servers need an official Microsoft account for the bot. You can use your own, but you need a second account to play alongside it.

```javascript title="settings.js"
"host": "111.222.333.444",
"port": 55920,
"auth": "microsoft",
```

Mindcraft CE connects with the account the Minecraft launcher is using. Switch to the bot's account in the launcher, run `node main.js`, then switch back once the bot has connected.

> [!IMPORTANT]
> The profile's `name` must exactly match the bot account's Minecraft name.

## When the server is away

A bot whose Minecraft server stops, or isn't up yet when you start Mindcraft CE, goes on trying to join it: five times in the first half minute, then after 30 seconds, and less and less often down to every 5 minutes. After an hour it gives up and says so in the log; start it again once the server is up. Stop the bot to end the wait sooner.

A bot that crashes, is banned or not on the whitelist, or has another version than the server is given up on after five tries.

## MindServer

MindServer is the web UI and control server for running bots. It binds to `127.0.0.1` by default. To reach it from another address, set `MINDCRAFT_BIND_HOST` and also `MINDCRAFT_CONTROL_TOKEN`, which is required for any non-loopback address.

With a token set, open `http://localhost:8080/?token=<your-token>` once; MindServer stores an HttpOnly cookie and redirects to `/`. Automatic UI startup supplies the token for you. Socket.IO control clients supply `auth: { controlToken: "<your-token>" }` when connecting; the Python client reads the token from the environment. Agent processes use separate credentials and have no operator access. Keep the token private: it authorises managing agents, messaging and shutdown.

![The MindServer page in a browser, listing the running agents](https://docs.mindcraft-ce.com/img/screenshots/mindserver.png)

### Addresses it answers to

MindServer accepts connections from its own page only, so that other websites open in your browser can't control your bots. Programs that aren't web pages connect as before.

- **On the same computer,** open it as `localhost`, `127.0.0.1` or `[::1]`. Without a token it answers to no other name.
- **From another computer,** with `MINDCRAFT_BIND_HOST` and a token, open it by the computer's name or address.
- **Behind a reverse proxy,** set `MINDCRAFT_CONTROL_TOKEN`, also when the proxy runs on the same computer, and have the proxy pass on the `Host` header as the browser sent it, with its port. In nginx: `proxy_set_header Host $http_host;`.

A refused connection is logged once, with both addresses.

[The MindServer page](mindserver-page.md) says what the page shows of each bot and what you can do from it, or from a terminal.

### Changing settings while a bot plays

The gear on a bot's card opens its settings, [in sections](mindserver-page.md#a-bots-settings). **Apply** hands a change to the bot as it plays: it stays in the world, and goes on with what it is doing. A feature that is switched on or off, fair play included, waits for the action under way to end, for a minute at most. **Discard changes** calls off one that is still waiting.

A few settings need a restart, and are marked with a circling arrow: the server and how the bot joins it (`host`, `port`, `auth`, `minecraft_version`, `world_id`), what drives it (`use_function_calling`, `use_brain_agent`) and `extra_modules`. When you change one, the button reads **Apply and restart**. **Restart later** takes up the rest now and keeps these for the bot's next restart; its restart button turns amber until then.

`init_message`, `load_memory`, `spawn_timeout` and `pause_before_tools` (how the pause's switch on the card starts) are only read as a bot starts. A change with a mistake in it, such as a rule or a model that doesn't exist, is turned down with the reason, and the bot plays on as it was.

Changes made here last as long as MindServer runs, or as the session you save them in. `settings.js` and the profile files are not rewritten.

## Docker

If you enable `allow_insecure_coding`, run Mindcraft CE in a container to limit what generated code can reach. This is strongly recommended before connecting to remote servers, though it is not a complete guarantee.

```bash
export MINDCRAFT_CONTROL_TOKEN="$(openssl rand -hex 32)"
docker-compose up --build
```

Inside Docker, reach a Minecraft server on your own machine with the special host `host.docker.internal`:

```javascript title="settings.js"
"host": "host.docker.internal",
```

To connect to an unsupported Minecraft version, try [ViaProxy](https://github.com/mindcraft-ce/mindcraft-ce/tree/develop/services/viaproxy).
