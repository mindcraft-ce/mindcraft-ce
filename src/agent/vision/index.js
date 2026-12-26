// Vision as a module: the camera (`allow_vision`), which takes a picture from the bot's eye for the vision model
// to describe, or for the model itself to see (`native_vision`).
//
// The interpreter and the camera are vision_interpreter.js and camera.js. What the module adds is where they
// stand: the camera is made here once the bot is in the world, rather than by the agent, and the two look
// commands are the module's, so an agent without vision has neither. Native vision's tools ask for the camera
// through the VISION slot (points.js).
import { defineModule } from '../framework/index.js';
import { COMMANDS } from '../commands/points.js';
import { VisionInterpreter } from './vision_interpreter.js';
import { lookCommands } from './commands.js';
import { VISION } from './points.js';
import { hasCamera } from './vision_settings.js';

export const vision = defineModule({
    name: 'vision',
    about: 'The camera: pictures from the bot\'s eye, described by the vision model or seen by the model itself',
    enabled: (config, profile) => hasCamera(profile, config),
    // What the rest of the agent reads of vision without the module: the settings native vision's tools and the
    // prompt are shaped by, and the browser view of what the bot sees (`render_bot_view`), which is no camera, with
    // the check of its optional packages that it loads by.
    shares: ['vision_settings.js', 'browser_viewer.js', 'viewer_packages.js'],
    settings: ['allow_vision', 'fair_play', 'fair_play_custom', 'native_vision', 'vision_image_width', 'vision_image_height', 'vision_image_quality'],
    setup,
});

function setup(ctx) {
    // A test hands in its own interpreter: the real one draws with the graphics card.
    const { interpreter = agent => new VisionInterpreter(agent) } = ctx.options;
    for (const command of lookCommands) ctx.register(COMMANDS, command, { action: true });
    // The camera needs the bot's world and game version, which it has once it stands in the world.
    ctx.at('firstSpawn', async life => {
        let gone = false;
        life.own(() => { gone = true; });
        // Loading what it draws with holds everything else up for a while, and the bot may have spawned under
        // water: that comes first. An agent that has nothing to wait for (a test's) gets its camera at once.
        if (ctx.agent.spawnSettled) await ctx.agent.spawnSettled;
        if (gone) return;
        const made = interpreter(ctx.agent);
        life.provide(VISION, made);
        // Taken off the agent, the camera's workers and graphics context are freed with it.
        life.own(() => made.close?.());
    });
}

export default vision;
