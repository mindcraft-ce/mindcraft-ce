# FAQ

## Common Issues

- `Error: connect ECONNREFUSED`: Minecraft refused to connect to the bot. Most likely due to:
  - you have not opened your game to LAN in game settings
  - your LAN port is incorrect; make sure the port matches the one in `settings.js`
  - you have the wrong Minecraft version; set `minecraft_version` in `settings.js` to match your server, use `"auto"` to use the server's version, or check the [supported versions](getting-started.md#requirements)

- `ERR_MODULE_NOT_FOUND`: You are missing an npm package. Run `npm install`.

- Many issues are caused by out-of-date node modules or patches, especially after updates. Run `npm run reinstall` to clean `node_modules` and reinstall the locked dependency tree.

- **`npm install` fails with Python or C++ build errors**: This typically happens when building native modules like `gl`. `gl` and `canvas` are needed only for vision and the browser view (`allow_vision`, `render_bot_view`), and are an optional install: a failed build of either is skipped, and `npm install --omit=optional` leaves them out altogether. If the install still stops, common solutions:
  - **Python not found** (macOS/Linux): If you see `python: command not found`, create a symlink: `sudo ln -s $(which python3) /usr/local/bin/python`
  - **C++20 errors or Node version issues**: Make sure you are using the supported Node 22 LTS release (v22.13 or newer). You can switch versions with:
    ```bash
    nvm install 22
    nvm use 22
    npm run reinstall
    ```

- `My brain disconnected, try again`: Something is wrong with the LLM api. You may have the wrong API key, exceeded your rate limits, or other. Check the program outputs for more details.

- **Andy API warns about anonymous access or returns `429`**: The default profile uses the Andy API anonymously (6 requests a minute and 120 a day). Copy `keys.example.json` to `keys.json` and add a free `ANDY_API_KEY` from [andy.mindcraft-ce.com/keys](https://andy.mindcraft-ce.com/keys), or set the `ANDY_API_KEY` environment variable. See [Use it from Mindcraft CE](https://docs.mindcraft-ce.com/andy/mindcraft/) and [Limits and usage](https://docs.mindcraft-ce.com/andy/limits/).

- `I'm stuck!` or other issues with constantly getting stuck:
  - Mineflayer's pathfinder is imperfect. We have improved upon it with patches, but these might not have been applied properly. Make sure your code is up to date with the repository and run `npm run reinstall`.
  - The bot will still get stuck occasionally, but not constantly.
    
- `Why I added the api key but still prompted that the key can't be found?`
  - Possible reason 1: Did not copy `keys.example.json` to `keys.json`, or set the key as the matching environment variable.
  - Possible reason 2: If you use VS Code to edit, you need to `ctrl+s` to save the file for the changes to take effect.
  - Possible reason 3: Not setting the profile path correctly in `settings.js`; the default profile is `andy.json`.

## Common Questions
- **Do I need a paid API key?** No. The default profile uses the free Andy API (anonymous, or with a free account key), and local Ollama and LM Studio need no key. Other providers require their own credentials; see [Models and providers](models.md#supported-apis).

- **Mod Support?** Mindcraft CE is a headless Mineflayer bot and does not load Fabric/NeoForge mods, so mods that change Minecraft mechanics are not supported. Client-side visual mods like OptiFine and Sodium do not change that. For an AI player that runs inside the real game client and supports mods and mod packs, see [Mindcraft Unleashed](https://docs.mindcraft-ce.com/unleashed/).

- **Texture Packs?** Texture packs only change rendering in the Minecraft client; Mindcraft CE runs through Mineflayer and its own viewer, so texture packs do not affect how the bot plays.

- **Baritone?** Mindcraft CE runs on Mineflayer and does not use Baritone, and there is no easy way to combine them. For a client-side agent that runs inside Minecraft and uses the Baritone API, see [Mindcraft Unleashed](https://docs.mindcraft-ce.com/unleashed/install/).

- **MineCollab / tasks?** Removed from both Mindcraft and Mindcraft CE after v0.1.4. Use [upstream release v0.1.4](https://github.com/mindcraft-bots/mindcraft/tree/v0.1.4) if you need MineCollab; see [MineCollab](https://github.com/mindcraft-ce/mindcraft-ce#minecollab).

- **Why doesn't native vision work on my 26.1.2 server?** Native vision screenshots (`native_vision`) need a Prismarine Viewer block-state registry for the exact server version, and the bundled viewer only has data up to 1.21.4. They therefore need a supported 1.21.x server; building tools (`building_tools: true`) work without the viewer. The older `!lookAtPlayer` and `!lookAtPosition` work on 26.1.2, but draw the world with 1.21.4 block data, so some blocks can look wrong. Enable `allow_vision: true` (and `native_vision: true` for native vision tools) with a compatible model, and see [native-vision.md](native-vision.md) for details.
