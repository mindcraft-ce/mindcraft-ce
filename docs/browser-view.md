# The Browser View

A page in your browser that shows what the bot sees, live, from where its eyes are. It is for you: nothing of it reaches
the model, which has [its own ways](native-vision.md) of looking.

## Turning It On

In `settings.js`:

```javascript
"render_bot_view": true,
```

The view is then in the bot's card on the MindServer page, where the eye button hides and shows it, and by itself at
`http://localhost:3000` (3001 for a second bot, and so on). A view that could not start says why on the eye button. It
draws with packages that are an optional install, so `npm install --omit=optional` leaves it out.

It listens where the MindServer does: on this computer alone, unless `MINDCRAFT_BIND_HOST` names another address. The
view asks for no sign-in, so with such an address anyone who can reach it can watch (and nothing more: a page can't do
anything to the bot). Other websites open in your browser can't see it.

It can be switched while the bot plays, in its [settings](running.md#changing-settings-while-a-bot-plays), and comes on at once: it only
watches, so it doesn't wait for what the bot is doing. The button with the arrows, on the view, has it fill the window.

It works on every game version Mindcraft plays, with fair play on or off.

## The First Time on a Game Version

The blocks' models and textures belong to Mojang and don't come with this repository. For a version
prismarine-viewer has none for (every one after 1.21.4, and some before), they are taken from that version's
Minecraft client, which is downloaded from Mojang once, about 40 MB, and checked against Mojang's checksum. What is
made of it is kept in `server_data/browser_view/`, and the client is not. Without a network the view opens all the same, with 1.21.4's
blocks and a "missing" picture for newer ones, and the bot's log says so.

## What It Doesn't Show

- **Time of day, weather and darkness.** Everything is lit alike, so a cave is as bright as a meadow.
- **Things on the ground, and a few newer mobs** (a frostbite, a warden, an armadillo), which are magenta boxes.
- **Banners, heads, decorated pots, conduits, copper golem statues and the End's portals,** which the game draws in
  its own code and which have no model to draw. Chests and shulker boxes, drawn the same way there, are shown, always
  shut. On the versions prismarine-viewer has blocks for itself, such as 1.21.4, they are missing too, and so they are
  on a newer one drawn with 1.21.4's blocks for want of a network.
- **Water in a block that stands in it,** such as a waterlogged stair or kelp.
- Land more than six chunks away.

## How It Is Built

| File in `src/agent/browser_view/` | What it does |
|---|---|
| `index.js` | The module: opens the view when the bot is in the world, and tells the MindServer how that went |
| `assets.js`, `make_assets.js`, `client_jar.js` | The block models and textures of a version: found, or made in a program of its own |
| `block_assets.js`, `atlas.js`, `built_in_shapes.js` | What is made of a client's files: one picture of all textures, and each block's model |
| `drawn_world.js` | The bot's world as the page is told of it: blocks by name and state |
| `view_server.js`, `mob_models.js` | The page's server, and what each open page is sent |
| `page_code.js`, `page/` | The page and its meshing worker, put together from prismarine-viewer's source when the view opens |

[prismarine-viewer](https://github.com/PrismarineJS/prismarine-viewer) does the drawing. The page needs no game data:
the bot's side reads the chunks and tells the page what each block looks like. So a new game version needs nothing done
here.

`tests/live/browser_view_scenarios.js` checks it on a real server; with `--hold` it leaves its scene open to look at.
