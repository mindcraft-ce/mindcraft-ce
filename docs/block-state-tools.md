# Building with block states

Enable `building_tools: true` globally or in the bot profile. It defaults to
false and works independently of `native_vision` and `allow_vision`. Native
function calling is required.

The native `inspectBlock` tool returns the name and state properties at one coordinate. `inspectBlocks` checks a specific exact `type` of construction block in a cube centered on a coordinate; `radius` is limited to 0–4. Both report unloaded areas rather than treating them as air. Under [fair play](fair-play.md) a spot the bot hasn't seen is reported as unseen (`"seen": false`, an `unseen` count, an `unseen` palette entry), never as what the server sent. Do not use `inspectBlocks` for terrain observation or classification; use visual observation or terrain queries instead.

For a building containing multiple materials, `inspectBuilding` reads an inclusive rectangular volume with up to 16 blocks per axis and 4096 cells. For example, `{"minX":-523,"minY":72,"minZ":537,"maxX":-517,"maxY":79,"maxZ":543}` inspects an entire small house. Each returned layer has a `y` and rows ordered by increasing `z`; each space-separated base-36 palette ID corresponds to a block at increasing `x`. The palette gives the block name, state properties and count; air and unloaded cells have distinct IDs. At most 128 distinct states are accepted; inspect a smaller region if the limit is exceeded.

`placeBlockAt` accepts an optional `properties` object with string state values, for example:

```json
{"type":"oak_stairs","x":-499,"y":64,"z":466,"properties":{"facing":"north","half":"bottom"}}
```

The bot validates the requested properties against the server's block registry and reads the result back after placement. A mismatch or unloaded chunk is a failure, not a confirmed placement. Existing matching blocks need no change. In cheat mode, valid block states use `/setblock`. In normal mode, explicit `facing` and `half` are supported for stairs; other explicit properties are reported as unsupported. Reorienting an existing stair in normal mode may require breaking and replacing it, consuming an item and requiring a suitable support block. Neighboring blocks may affect stair shape.

`!fillBlocks` takes states after the block's name, as in `oak_stairs[facing=north,half=top]`, whether or not `building_tools` is on. In normal mode it, too, can give only the `facing` and `half` of stairs, and refuses other states before it places anything.

The inspection tools' descriptions steer the model away from using them on terrain; nothing enforces it. Whether the bot inspects and repairs its work is up to the model.
