# Building with block states

The native `inspectBlock` tool returns the name and state properties at one coordinate. `inspectBlocks` checks a specific exact `type` of construction block in a cube centered on a coordinate; `radius` is limited to 0–4. Both report unloaded areas rather than treating them as air. Do not use `inspectBlocks` for terrain observation or classification; use visual observation or terrain queries instead.

For a building containing multiple materials, `inspectBuilding` reads an inclusive rectangular volume with up to 16 blocks per axis and 4096 cells. For example, `{"minX":-523,"minY":72,"minZ":537,"maxX":-517,"maxY":79,"maxZ":543}` inspects an entire small house. Each returned layer has a `y` and rows ordered by increasing `z`; each space-separated base-36 palette ID corresponds to a block at increasing `x`. The palette gives the block name, state properties and count; air and unloaded cells have distinct IDs. At most 128 distinct states are accepted; inspect a smaller region if the limit is exceeded. This building tool is also prohibited for terrain observation.

`placeBlockAt` accepts an optional `properties` object with string state values, for example:

```json
{"type":"oak_stairs","x":-499,"y":64,"z":466,"properties":{"facing":"north","half":"bottom"}}
```

The bot validates the requested properties against the server's block registry and reads the result back after placement. A mismatch or unloaded chunk is a failure, not a confirmed placement. Existing matching blocks need no change. In cheat mode, valid block states use `/setblock`. In normal mode, explicit `facing` and `half` are supported for stairs; other explicit properties are reported as unsupported. Reorienting an existing stair in normal mode may require breaking and replacing it, consuming an item and requiring a suitable support block. Neighboring blocks may affect stair shape.

These tools use native function calling and are available independently of native vision and code execution settings. The agent's decision to inspect or repair remains model-dependent.

The Task loop also hides `inspectBlocks` and `inspectBuilding` for an objective explicitly mentioning terrain, landscape, topography, 地形, 地貌 or 地势. This guard is keyword-based and applies for the whole task; an ambiguously worded terrain request may not be recognized, while a mixed terrain-and-building task may also lose access to these tools until a new task is started.
