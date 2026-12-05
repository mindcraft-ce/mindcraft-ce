# Native vision

Set `native_vision: true` in `settings.js` to enable native vision tools globally. `max_context_images`, `vision_image_width`, `vision_image_height`, and `vision_image_quality` also have global defaults there; a bot profile can override each value. A profile may override this with its own `native_vision` value; an explicit `false` disables the tools for that bot. `allow_vision: true` and native function calling are also required. A model must explicitly declare its tool-image capability; the provider name alone does not imply that a particular model can understand images. For example, the following profile enables the tools even when the global setting is off:

```json
{
  "name": "observer",
  "use_function_calling": true,
  "use_brain_agent": false,
  "native_vision": true,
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

Add an embedding configuration if needed by the installation. Only set `capabilities.tool_image_input` to `true` for a model and endpoint verified to support image-bearing tool results. The Qwen adapter currently supplies the supported serialization format. Do not enable it for text-only models. In Brain mode, set it on the Task model that receives the images; in single-agent mode, set it on the main model. An optional `vision_model` with `sendVisionRequest` provides a **text description** fallback for a text-only Task model; without one, the screenshot is saved and the model is told that it cannot analyze it. The legacy vision interface remains independent of native vision.

`captureView` captures at the bot's current position. `observeFrom` walks to a loaded destination using the existing pathfinder and checks the actual position before capturing; it does not teleport. `observePlayer` looks at a player or matches their direction from the bot's own position. An orientation can use either all three target coordinates or both yaw and pitch, never both. Angles use Mineflayer radians: yaw zero faces negative Z, positive yaw turns toward negative X; positive pitch looks up, in the range -π/2 to π/2. The returned pose reports actual position, camera position, angles, dimensions and screenshot ID. A stopped, failed or timed-out movement does not return an image.

The tool result contains a screenshot file reference. Configure `max_context_images` globally in `settings.js` or override it at the top level of the bot profile (default 4, maximum 8). During the current tool conversation, at most that many recent references are loaded for a compatible Qwen request. The raw combined image limit is 8 MiB per request. Older, missing or oversized images become text notices; the assistant/tool-call IDs remain intact. The long-term history contains text and pose only, and image data is not logged as Base64. When native vision is enabled, after each successful screenshot the bot deletes its older, automatically named screenshots under `bots/<name>/screenshots`, retaining the same number; unrelated files are untouched. When native vision is disabled, screenshots are not automatically deleted. A value of 0 sends no native context images but retains the newest screenshot on disk for the legacy vision path. Cleanup happens on the next successful capture, not at startup. Context images are scoped to the current tool loop and are not restored as visual context after a restart.

Images default to 800×512 JPEG quality 85; dimensions are clamped to 128–1600 by 128–1024 and quality to 1–100. The renderer waits for loaded chunk geometry with a bounded timeout. It cannot show chunks unavailable to the bot. Entity models and modern Minecraft versions depend on Prismarine Viewer support and may differ from the game client. Free camera is not implemented.

For a live check, connect a bot with this profile to a local server and ask it to look around or look in a player's direction. Verify the call to `captureView` or `observePlayer`, the screenshot in its directory, and a response based on that image. Test `observeFrom` separately with an accessible loaded coordinate; a failed path must produce a failure instead of a misleading screenshot. Automatic tests can be run with `node --test tests/native_vision.test.js tests/native_tools.test.js tests/qwen_vision.test.js`.

The implementation keeps provider serialization in `src/models/_tool_request.js`, new native tools in `src/agent/commands/tools/native_vision.js`, and reuses the existing action manager and camera. When syncing upstream, review those integration points, `TaskAgent`'s tool history, model factory capability propagation, and camera changes together. Alibaba's [function-calling documentation](https://www.alibabacloud.com/help/en/model-studio/qwen-function-calling) describes image arrays in tool messages; model and endpoint support must still be checked against the deployment in use.
