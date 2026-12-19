# Cartography

[Cartography for Mindcraft-CE](https://github.com/milkucha/cartography-service) is a separate map service.
The bot sends it the chunks it loads, and the service builds a terrain map of the Overworld from what the bot
has seen. It is off by default. Start the service, then enable it in `settings.js` or a profile:

```bash
python main.py --name my-world   # in the cartography-service checkout
```
```json
{ "cartography_enabled": true, "cartography_service_url": "http://127.0.0.1:8090" }
```

## Settings

`settings.js` lists every Cartography setting with a comment. A profile can override any of them except
the few marked `settings.js only`.

Each bot uses the first service URL it finds: its profile's `cartography_service_url`, the
`CARTOGRAPHY_SERVICE_URL` environment variable, `settings.js`, then `http://127.0.0.1:8090`. Give bots
their own URLs to use different services, for example one per world.

`cartography_token` (or the `CARTOGRAPHY_TOKEN` environment variable) is sent to the service as a bearer
token. A profile with its own URL sends only its own token, never the global one.

## Routing

`!goToCoordinates` and `!goToRememberedPlace` ask the service for a route when the target is far: its chunk
isn't loaded, or it is 96 or more blocks away. The bot then walks the route one waypoint at a time with the
normal pathfinder. Routes only cross ground the bot has seen, go around wide water and cliffs, and follow the
shoreline when water is in the way.

Plain pathfinding is used instead for near targets, outside the Overworld, and when the service can't be
reached. In cheat mode, a target with a known height is teleported to as usual. Set
`topography_routing: false` to turn routing off.

### Hand-back

A routed trip stops and reports to the model when something needs a decision:

- the bot takes damage, or its health or food runs low
- a player comes near or speaks to it
- it reaches a known place or settlement
- night falls with a long way still to go
- the route becomes much longer
- it reaches the edge of the explored map, or the route can't be walked

To change these limits, set `topography_handback` to an object with keys from `HANDBACK` in
`src/agent/library/route_travel.js`. A number replaces the default, and `null` or `false` turns that check
off:

```json
"topography_handback": { "lowHealth": 4, "playerNear": null }
```

### Getting stuck

A routed trip handles getting stuck itself instead of the `unstuck` mode: like the mode, it moves the bot
3 blocks away after 20 seconds without progress, then plans a new route. It does this at most twice per trip.
After that, or if the bot gets stuck again within 10 blocks of an earlier spot, the `unstuck` mode takes over.
