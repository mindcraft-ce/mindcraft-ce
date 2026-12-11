# Native vision and building tools

Both feature groups are disabled by default. Set `native_vision: true` together
with `allow_vision: true` to expose native observation tools. Set
`building_tools: true` to expose structural inspection, explicit block-state
placement, and non-destructive physical walking. Either switch can be enabled
independently, globally in `settings.js` or per bot profile. Native function
calling is required to use these tools.

With both switches off, native tool names, descriptions, schemas, legacy vision,
capture quality (100), screenshot naming and retention, model request structure,
and agent scheduling/routing retain the upstream behavior. With building tools
off, `placeBlockAt` uses the unchanged upstream implementation. With them on,
it verifies server-observed placement and accepts explicit states. The renderer's
missing global THREE binding and staircase visibility are renderer fixes shared
with legacy captures; they do not introduce image input or cleanup in legacy mode.

The switches do not enable code execution. `allow_insecure_coding` remains an
independent opt-in; inspection, placement and walking work without it.

Set `allow_vision: true` and `native_vision: true` in `settings.js` to enable native vision tools globally. `max_context_images`, `vision_image_width`, `vision_image_height`, and `vision_image_quality` also have global defaults there; a bot profile can override each value. A profile may override `native_vision`; an explicit `false` disables native vision for that bot. When native vision is active and its camera starts, native tool calling hides legacy `lookAtPlayer` and `lookAtPosition`; otherwise they remain listed. If `allow_vision` is false, neither path can analyze images. Native function calling is also required. A model must explicitly declare its tool-image capability; the provider name alone does not imply that a particular model can understand images. For example, the following profile enables the tools when the global `native_vision` setting is off and `allow_vision` is on:

```json
{
  "name": "observer",
  "use_function_calling": true,
  "use_brain_agent": false,
  "native_vision": true,
  "building_tools": true,
  "max_context_images": 4,
  "vision_image_width": 800,
  "vision_image_height": 512,
  "vision_image_quality": 85,
  "model": {
    "api": "qwen",
    "url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
    "model": "qwen3.8-flash",
    "capabilities": { "tool_image_input": true },
    "params": { "reasoning_effort": "none" }
  }
}
```

Add an embedding configuration if needed by the installation. Only set `capabilities.tool_image_input` to `true` for a model and endpoint verified to support image-bearing tool results. The Qwen adapter currently supplies the supported serialization format. Do not enable it for text-only models. In Brain mode, set it on the Task model that receives the images; in single-agent mode, set it on the main model. For a model without that capability, the vision model the legacy look commands use (`vision_model`, or the main model when none is set) provides a **text description** fallback, if its provider has `sendVisionRequest`; otherwise the screenshot is saved and the model is told that it cannot analyze it. The legacy vision interface remains independent of native vision.

`observePosition` captures at the bot's current position. `observeFrom` walks to a loaded destination without digging or placing blocks, restores the previous pathfinder movement settings, and checks the actual position before capturing; it does not teleport. A failed, interrupted, cancelled or timed-out movement does not capture an image, and a walk that makes no progress for 12 seconds stops as `stuck`, as `walkToCoordinates` does. `observePlayer` looks at a player or matches their direction from the bot's own position. An orientation can use either all three target coordinates or both yaw and pitch, never both. Angles use Mineflayer radians: yaw zero faces negative Z, positive yaw turns toward negative X; positive pitch looks up, in the range -π/2 to π/2. The returned pose reports actual position, camera position, angles, dimensions and screenshot ID.

If `observeFrom` cannot reach a viewpoint, choose another viewpoint or move separately before using `observePosition`. `walkToCoordinates` tests a route without digging, placing blocks or teleporting. `goToCoordinates` may teleport in cheat mode; otherwise its navigation can dig or place blocks. A screenshot taken after changing the environment shows the changed state.

The tool result contains a screenshot file reference. Configure `max_context_images` globally in `settings.js` or override it at the top level of the bot profile (default 4, maximum 8). During the current tool conversation, at most that many recent references are loaded for a compatible Qwen request. The raw combined image limit is 8 MiB per request. Older, missing or oversized images become text notices; the assistant/tool-call IDs remain intact. The long-term history contains text and pose only, and image data is not logged as Base64. When native vision is enabled, after each successful screenshot the bot deletes its older, automatically named screenshots under `bots/<name>/screenshots`, retaining the same number; unrelated files are untouched. When native vision is disabled, screenshots are not automatically deleted. A value of 0 sends no native context images but retains the newest screenshot on disk for the legacy vision path. Cleanup happens on the next successful capture, not at startup. Context images are scoped to the current tool loop and are not restored as visual context after a restart.

Images default to 800×512 JPEG quality 85; dimensions are clamped to 128–1600 by 128–1024 and quality to 1–100. The renderer waits for loaded chunk geometry with a bounded timeout. It cannot show chunks unavailable to the bot. Native screenshots require a Prismarine Viewer block-state registry for the exact Minecraft server version. The bundled viewer has block data up to Java 1.21.4, so native screenshot tools return `unsupported_version` on later 1.21 servers, including 1.21.6 (the default `minecraft_version`) and 1.21.11. On those servers the legacy `lookAtPlayer` and `lookAtPosition` stay available, as they do without native vision, but they draw the world with 1.21.4 block data. Block IDs differ between versions, so their screenshots can show the wrong blocks: on 1.21.11, oak stairs were drawn as redstone wire. Building tools don't use the viewer and work on 1.21.11 too. Free camera is not implemented.

For a live check, connect a bot with this profile to a local server and ask it to look around or look in a player's direction. Verify the call to `observePosition` or `observePlayer`, the screenshot in its directory, and a response based on that image. Test `observeFrom` separately with an accessible loaded coordinate and verify the actual position. Automatic tests can be run with `node --test tests/native_vision.test.js tests/native_tools.test.js tests/feature_flags.test.js`.

The implementation keeps provider serialization in `src/models/_tool_request.js`, new native tools in `src/agent/commands/tools/native_vision.js`, and reuses the existing action manager and camera. When syncing upstream, review those integration points, `TaskAgent`'s tool history, model factory capability propagation, and camera changes together. Alibaba's [function-calling documentation](https://www.alibabacloud.com/help/en/model-studio/qwen-function-calling) describes image arrays in tool messages; model and endpoint support must still be checked against the deployment in use.

## Building inspection and context

`inspectBuilding` accepts `detail`: `grid` (default, complete layers) or `summary` (bounds and palette counts/states, no positions). In grid mode each layer is Y, rows advance Z and space-separated base36 palette IDs advance X. Air and unloaded entries remain distinct.

`inspectBlocks` accepts optional `limit` (1–729, default 729) and `offset` (default 0). It reports the total matches among loaded cells, unloaded count, `truncated` and `nextOffset`; an offset skips matches in deterministic scan order. The world can change between calls. Narrow the region or continue with `nextOffset` when needed.

`max_context_building_inspections` defaults to 2, can be overridden in a bot profile, and is independent of `max_context_images`. Values 0-20 select how many recent full building inspections are included per native tool request; invalid values fall back to 2. During the active tool loop, full grid results remain in the loop's in-memory history. Each model request replaces older results with short historical summaries, without changing tool IDs or message order. Full results included in a request consume input tokens.

`memory.json`, archived conversation history, memory summarization, recent task results, and optional tool-request logs receive only bounded summaries with bounds and up to eight counted states. Full grids are not saved by the inspection mechanism and are not automatically restored for later tasks or after restart. Existing files and archived logs are not modified. These summaries describe past observations and may be stale; reinspect the affected area for exact current structure.

Choose screenshots for appearance, summary for materials, full grid for spatial reasoning, `inspectBlocks` for a type, and `inspectBlock` for one precise state. Verify routes by walking, and inspect the affected local area after repairs.


## Repeatable live image validation

Run `npm ci` on this branch without adding the protocol acknowledgement patch.
Start a Minecraft Java 1.21.4 server. From a directory containing your private
`keys.json`, or with `QWEN_API_KEY` in the environment, run:

```sh
node /path/to/checkout/tests/live/native_vision_smoke.js --port=55916 --model=qwen3.8-flash
```

The script reads real loaded blocks, inspects a small region, walks to a safe
adjacent loaded cell when possible, and captures the bot's actual camera. It
does not place or remove blocks. Supplying `--model` makes a real API call that
can incur usage charges; omit it for Minecraft/rendering only. `--url` selects
another compatible Qwen endpoint, and `--model=deepseek-v4.1-flash-1017` exercises
that model through the same adapter. Local network restrictions may require a
proxy configured in the process's HTTP dispatcher.

The script uses `Prompter.requestTools` with the real Qwen SDK. Immediately
before forwarding the final request, it verifies `role: tool`, tool call ID,
an actual JPEG data URL and the SHA-256 of the decoded bytes against the captured
file. Its JSON summary records only image count, byte count, hash, model and
response. It never prints an API key, auth token or image Base64. No separate
vision model is configured, so a passed API result cannot be a text fallback.
Keep screenshots and local credentials in the ignored bot/runtime directories.

In the December 10, 2026 local validation, both `qwen3.8-flash` and
`deepseek-v4.1-flash-1017` returned descriptions from real Minecraft screenshots
after the split and upstream sync. These were real provider calls, separate from
the automated mock tests. Authenticated Minecraft chat belongs to the separate
protocol PR and is not established by this offline LAN test.
