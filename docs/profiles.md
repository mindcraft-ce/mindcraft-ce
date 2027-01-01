# Bot profiles

A profile is a JSON file, such as `andy.json`, that defines one bot:

1. The models it uses for talking, coding, vision, embedding and voice ([Models and providers](models.md)).
2. The prompts that shape its behaviour.
3. Examples that help it perform tasks.

```json title="andy.json"
{
  "name": "andy",
  "model": "andy/auto/mindcraft",
  "embedding": "andy/auto/mindcraft"
}
```

Anything not set in a profile comes from `profiles/defaults/_default.json`. XML prompt templates are under `profiles/defaults/commands/` and `profiles/defaults/tools/`.

To tell a bot about a server or about your base, there is no need to change its prompts: write it down in [notes for your bots](owner-notes.md).

> [!IMPORTANT]
> On online servers, the profile's `name` must exactly match the bot's Minecraft account name, or it will talk to itself.

## Several bots

List several profiles in `settings.js`, or pass them with `--profiles`. Each profile becomes one bot. Give each a different `name` and, on online servers, its own account.
