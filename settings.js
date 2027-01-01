const settings = {
    "minecraft_version": "26.1.2", // or specific version like "1.21.11", or "auto" to use the server's
    "host": "localhost", // or "localhost", "your.ip.address.here"
    "port": 55916, // set to -1 to automatically scan for open ports
    "auth": "offline", // or "microsoft"

    // the mindserver manages all agents and hosts the UI
    "mindserver_port": 8080,
    "auto_open_ui": false, // opens UI in browser on startup
    
    "base_profile": "assistant", // survival, assistant, creative, or god_mode
    "profiles": [
        "./andy.json",
        // "./profiles/gpt.json",
        // "./profiles/claude.json",
        // "./profiles/claude_code.json",
        // "./profiles/gemini.json",
        // "./profiles/llama.json",
        // "./profiles/qwen.json",
        // "./profiles/grok.json",
        // "./profiles/mistral.json",
        // "./profiles/deepseek.json",
        // "./profiles/mercury.json",
        // "./profiles/andy-4.2.json",

        // using more than 1 profile requires you to /msg each bot indivually
        // individual profiles override values from the base profile
    ],

    // Share official Andy requests for training. Keyless requests are kept regardless of this setting.
    "andy_data_sharing": false,

    // Individual bot profiles override these defaults. Restart the app after changing settings.
    // Native tools let the model mine, craft and build through predefined actions.
    // Set false for the legacy !command response format; player-entered !commands still work.
    "use_function_calling": true,

    // Brain mode adds planning, goal tracking and supervision around the Task executor.
    // It still controls one Minecraft bot, but can make more AI requests. Requires native tools.
    // RP optionally rewrites Brain replies in character; it does not control actions/narration.
    "use_brain_agent": false,
    "use_rp_agent": true,

    // Optional fixed models for Brain/Task/RP. Empty uses the profile's main "model".
    // These role overrides apply in Brain mode; the normal single-agent loop uses "model".
    "brain_model": "",
    "task_model": "",
    "rp_model": "",

    // Prompt formatting only: auto already selects XML templates for native tools.
    // "xml" also selects XML for legacy commands. Custom profile prompts take precedence.
    "prompt_format": "auto",

    // Progress updates: "all" = every tool, "periodic" = cadence below, "none" = no routine chatter.
    // Answers, questions, completion and important blockers remain visible in every mode.
    // Both cadence values apply ONLY to periodic mode: N completed tools OR T seconds of silence.
    "tool_narration": "periodic",
    "tool_narration_every": 3,
    "tool_narration_max_silence_seconds": 30,

    // Brain checks active work at this interval; it does not poll when idle. 0 disables timed checks.
    "brain_check_in_seconds": 60,
    // Maximum wait for a native model response before the request is stopped.
    "request_timeout_seconds": 120,

    // Brain can choose a Task model from your configured list for each assigned task.
    // Requires Brain mode. This is separate from the decision service below.
    // Entries: {"id":"worker", "model":"ollama/your-model", "notes":"Routine gathering"}
    // Optional scores are your hints about capabilities, not measured benchmarks.
    // default_task_model is an entry ID used when Brain makes no selection; empty uses task_model.
    "model_selection": {
        "enabled": false,
        "default_task_model": "",
        "models": []
    },

    // Optional separate AI classifier for narrow questions, not a second planner.
    // With Brain OFF: only classifies player chat (addressed to bot? stop request?).
    // MindServer ADMIN messages bypass that filter, so UI-only use gets little benefit.
    // With Brain ON: also helps check task progress and goals, and can skip routine Brain checks.
    // Requires access/key for a supported decision endpoint; ordinary chat models are not substitutes.
    // Missing keys, errors or uncertain answers fall back to normal behavior. Plain "stop" needs no AI.
    "decisions": {
        "enabled": false,
        "provider": "openrouter", // typesafe, openrouter or openai; uses that provider's key
        "model": "", // empty uses the adapter's default decision model
        "timeout_ms": 4000, // give up and fall back after this wait
        "min_confidence": 0.6, // minimum confidence to accept a category such as done/blocked
        "min_probability": 0.85, // minimum probability to accept a yes/no judgment
        "chat_triage": true, // decide whether player chat is for the bot and recognize intent
        "task_status": true, // done/blocked/continue checks; used with Brain mode
        "goal_check": true // evidence-based goal checks; used with Brain mode
    },

    // Shared usage limits across model roles and decisions. null means no limit.
    // Daily/hourly usage survives restart; session usage resets. In-flight requests can cross a cap.
    // If a configured limit cannot be measured, further requests pause rather than assuming zero usage.
    "usage_budget": {
        "usd_per_session": null,
        "usd_per_day": null,
        "tokens_per_hour": null
    },
    // Optional USD rates when the provider reports tokens but no cost:
    // {"input_per_million":1, "output_per_million":2, "cached_input_per_million":0.5}
    // Add "cache_write_per_million" for a model that charges more to write its prompt cache (Claude: 1.25x
    // the input price, 2x for a one-hour cache); writes cost plain input without it.
    // Use your model's actual rates; roster entries and decisions can have separate pricing.
    "model_pricing": null,
    // Claude reads the part of a request that repeats (tools, instructions, the conversation so far) from
    // its prompt cache, at a tenth of the input price or less. "5m" keeps a cached start 5 minutes from its
    // last use, "1h" an hour (twice the price to write, for a bot spoken to with long pauses), "off" sends no
    // cache markers. Other providers cache a repeated start by themselves. See docs/prompt-caching.md.
    "prompt_caching": "5m",

    // Bounds for one native conversation/task loop, preventing endless attempts.
    "agent_max_steps": 50, // model turns
    "agent_max_tool_calls": 80,
    "max_tool_calls_per_response": 12,
    "log_level": "info",
    "log_module_levels": {},

    // Memory is saved automatically. true restores it on startup; false starts a fresh conversation.
    "load_memory": false,
    "init_message": "Respond with hello world and your name", // sends to all on spawn
    "only_chat_with": [], // users that the bots listen to and send general messages to. if empty it will chat publicly

    "speak": false,
    // allows all bots to speak through text-to-speech. 
    // specify speech model inside each profile with format: {provider}/{model}/{voice}.
    // if set to "system" it will use basic system text-to-speech. 
    // Works on windows and mac, but linux requires you to install the espeak package through your package manager eg: `apt install espeak` `pacman -S espeak`.

    "chat_ingame": true, // bot responses are shown in minecraft chat
    "language": "en", // translate to/from this language. Supports these language names: https://cloud.google.com/translate/docs/languages
    "max_ingame_chat_chars": 1000, // max number of characters allowed in a single in-game chat message (avoids being kicked for spam)
    "render_bot_view": false, // show bot's view in browser at localhost:3000, 3001...

    // Live log: each bot's card on the MindServer page shows what the bot does as it happens: the tools its models
    // call and what came of them, what the Brain decided, what woke it, what was said to it and what it said. The last
    // few hundred lines are kept, in memory alone. API keys never show in it. See docs/mindserver-page.md.
    "live_log": true,
    // Pause before each tool call: the bot's models wait for you to look at each call on the MindServer page, where you
    // run it, skip it, change it, or tell the bot something instead. Reflexes go on. It is a switch on the bot's card;
    // this is how it starts. Calls wait only while the page is open. See docs/mindserver-page.md.
    "pause_before_tools": false,

    // Fair play: the bot knows only what a survival player could see. With it on, block and mob searches
    // find only what is in the bot's line of sight, nothing through walls.
    // "strict" = every rule on; "off" = stock Mindcraft; "custom" = strict, loosened by fair_play_custom.
    // Rules and defaults are listed in src/agent/fairplay/policy.js (STRICT_RULES) and docs/fair-play.md.
    "fair_play": "off",
    "fair_play_custom": {
        // "ores_through_walls": true,   // example: ores are found through walls, everything else only in view
    },
    // World memory: the bot remembers every block it has seen, chests and their contents, places, and notices
    // when a place has changed. Adds !recall, !places and !namePlace; with fair play on, searches find what it
    // remembers as well as what it sees. It records only what was in view either way. See docs/world-memory.md.
    "world_memory": false,
    // Smelting: !smeltItem finds a furnace that isn't in use (or places the bot's own), loads it with the fuel it
    // needs, shuts it and comes back for what is done. Adds !loadFurnace, !collectFurnace and !furnaces, to load a
    // furnace and do something else meanwhile. Works with fair play on or off. See docs/smelting.md.
    "smelting": false,
    // Owner's notes: what you write in .md files under bots/notes/ is part of what your bots go by, such as a server's
    // rules and commands, or what belongs to whom. bots/notes/<server>/ is for one server alone, bots/<name>/notes/ for
    // one bot. Changes are read while the bot runs, and with no notes nothing is added. See docs/owner-notes.md.
    "owner_notes": true,
    // How things stand: with each request on native tools the model is told what is worth acting on, in a line each: a
    // bag nearly full, little food, night about to fall, tools about to break, how far home is. Nothing when nothing
    // is. With text commands, only where the profile's prompt has $SITUATION in it. See docs/agent-system.md.
    "situation": false,

    // Modules of your own, by name, set up after the built-in ones in the order listed. Each name is looked for
    // in the extra_modules/ folder at the repository's root (not committed): extra_modules/<name>/index.js or
    // extra_modules/<name>.js. Names only, never paths. See docs/framework.md.
    "extra_modules": [],

    // Allows generated executable code (newAction/executeCode/augments) with host access.
    // Ordinary mining, crafting and building tools work while this is false.
    "allow_insecure_coding": false,
    "allow_vision": false, // allows vision model to interpret screenshots as inputs
    "building_tools": false, // enable building inspection, explicit block states and non-destructive walking
    "native_vision": false, // enable native tool image input when vision is allowed
    "max_context_building_inspections": 2, // full recent building snapshots attached per active tool request (0-20); profiles may override
    "max_context_images": 4, // maximum recent images per tool conversation (0-8); also controls screenshot retention
    "vision_image_width": 800, // screenshot width in pixels
    "vision_image_height": 512, // screenshot height in pixels
    "vision_image_quality": 85, // JPEG quality (1-100)
    "blocked_actions" : [], // commands to disable and remove from docs. Ex: ["!setMode"]
    "code_timeout_mins": 10, // minutes generated code is allowed to run. -1 for no timeout
    "relevant_docs_count": 5, // number of relevant code function docs to select for prompting. -1 for all

    "max_messages": 15, // max number of messages to keep in context
    "max_memory_chars": 4000, // length the agent is asked to keep its memory summary under. it is cut off at 1.5 times this
    "num_examples": 2, // number of examples to give to the model
    "max_commands": -1, // max number of commands that can be used in consecutive responses. -1 for no limit
    "show_command_syntax": "full", // "full", "shortened", or "none"
    "narrate_behavior": true, // chat simple automatic actions ('Picking up item!')
    "chat_bot_messages": true, // publicly chat messages to other bots

    "listen_cooldown": 1000, // ms to wait after a player's message before answering, so messages sent in a row are answered together. 0 to answer each at once
    "bot_view_distance": 8, // chunks around a bot that it asks the server for (the server's view-distance caps it). 0 for mineflayer's default, 12
    "spawn_timeout": 30, // num seconds allowed for the bot to spawn before throwing error. Increase when spawning takes a while.
    "block_place_delay": 0, // delay between placing blocks (ms) if using newAction. helps avoid bot being kicked by anti-cheat mechanisms on servers.
    "restrict_to_inventory": false, // in cheat or creative mode, place only blocks the bot carries, as in survival. profiles can override

    // Optional Cartography map service (https://github.com/milkucha/cartography-service).
    // Off by default. The bot forwards chunks it loads and can read a short terrain summary into
    // its prompt; only the Overworld is mapped. Profiles can override every value below except those
    // marked settings.js only.
    "cartography_enabled": false,
    "cartography_service_url": "", // empty uses CARTOGRAPHY_SERVICE_URL, then http://127.0.0.1:8090
    "cartography_token": "", // bearer token for the service, if it needs one
    "topography_perception": true, // add the TOPOGRAPHY block to prompts
    "topography_seen_only": true, // tell the service which chunks this bot has seen
    "topography_feed": "bot", // "bot" forwards loaded chunks; "off" disables the feed
    "topography_debug": false,
    "topography_far_line": true,
    "topography_routing": true, // route far go-to targets over the map (needs cartography_enabled)
    "topography_handback": {}, // change when a routed trip hands back, e.g. { "lowHealth": 4, "playerNear": null }; null or false turns a check off
    "topography_max_chars": 1200, // settings.js only
    "topography_render_chunks": 16, // settings.js only
    "topography_perception_materials": false, // settings.js only
    "topography_perception_timeout_ms": 1500, // settings.js only

    "log_all_prompts": false, // log ALL prompts to file
};

export default settings;
