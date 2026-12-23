import { Vec3 } from 'vec3';
import { createRequire } from 'module';
import * as world from '../library/world.js';
import fs from 'fs';
import settings from '../settings.js';
import { visionSettings } from './vision_settings.js';
import { viewerLoadError } from './viewer_packages.js';

const require = createRequire(import.meta.url);

// The camera is loaded only for an agent with vision (index.js), with the packages it draws with (an optional
// install, viewer_packages.js). Loaded synchronously (require of an ES module), so the interpreter is ready as
// soon as it is made.
function loadCamera() {
    try {
        return require('./camera.js').Camera;
    } catch (cause) {
        throw viewerLoadError(cause, 'vision');
    }
}

export class VisionInterpreter {
    /**
     * @param {object} agent
     * @param {() => Function} [load] - gives the Camera class; a test's draws nothing.
     */
    constructor(agent, load = loadCamera) {
        this.agent = agent;
        this.fp = './bots/'+agent.name+'/screenshots/';
        this.closed = false;
        let Camera;
        try {
            Camera = load();
        } catch (error) {
            this.cameraError = error;
            console.error('Camera unavailable:', error.message);
            return;
        }
        const options = visionSettings(agent.prompter?.profile || {}, settings);
        // An agent whose camera cannot start goes on without one: the look commands and the native tools say why.
        this._start('camera', () => new Camera(agent.bot, this.fp, options.nativeVision ? options : undefined), error => {
            this.cameraError = error;
            // The legacy look commands keep working as they did without native vision, on the viewer's fallback
            // version.
            if (options.nativeVision) this._start('legacyCamera', () => new Camera(agent.bot, this.fp));
        });
    }

    /**
     * Makes a camera and keeps it as `this[name]` for as long as it works. One can fail as it is made, or a moment
     * later while it finishes starting; either way it is let go, and `failed` is told why.
     */
    _start(name, make, failed = () => {}) {
        const letGo = error => {
            this[name] = undefined;
            failed(error);
        };
        try {
            this[name] = make();
        } catch (error) {
            console.error(`${name === 'camera' ? 'Camera' : 'Legacy camera'} initialization failed:`, error.message);
            letGo(error);
            return;
        }
        // The camera itself reports a late failure, and closes. One that was closed from here is not missed.
        this[name].ready.then(null, error => { if (!this.closed) letGo(error); });
    }

    /** Frees what the cameras hold: their workers and graphics context. */
    close() {
        this.closed = true;
        this.camera?.close();
        this.legacyCamera?.close();
    }

    async lookAtPlayer(player_name, direction) {
        if (!this.agent.prompter.vision_model.sendVisionRequest) {
            return "Vision is disabled. Use other methods to describe the environment.";
        }
        let result = "";
        const bot = this.agent.bot;
        const player = world.getPlayerEntity(bot, player_name);
        if (!player) {
            return `Could not find player ${player_name}`;
        }

        let filename;
        if (direction === 'with') {
            await bot.look(player.yaw, player.pitch);
            result = `Looking in the same direction as ${player_name}\n`;
            filename = await this._legacyCapture();
        } else {
            await bot.lookAt(new Vec3(player.position.x, player.position.y + player.height, player.position.z));
            result = `Looking at player ${player_name}\n`;
            filename = await this._legacyCapture();

        }

        return result + `Image analysis: "${await this.analyzeImage(filename)}"`;
    }

    async lookAtPosition(x, y, z) {
        if (!this.agent.prompter.vision_model.sendVisionRequest) {
            return "Vision is disabled. Use other methods to describe the environment.";
        }
        let result = "";
        const bot = this.agent.bot;
        await bot.lookAt(new Vec3(x, y + 2, z));
        result = `Looking at coordinate ${x}, ${y}, ${z}\n`;

        let filename = await this._legacyCapture();

        return result + `Image analysis: "${await this.analyzeImage(filename)}"`;
    }

    _legacyCapture() {
        const camera = this.camera || this.legacyCamera;
        if (!camera) throw new Error(this.cameraError ? `Camera unavailable: ${this.cameraError.message}` : 'Camera unavailable.');
        return camera.capture();
    }

    getCenterBlockInfo() {
        const bot = this.agent.bot;
        const maxDistance = 128; // Maximum distance to check for blocks
        const targetBlock = bot.blockAtCursor(maxDistance);
        
        if (targetBlock) {
            return `Block at center view: ${targetBlock.name} at (${targetBlock.position.x}, ${targetBlock.position.y}, ${targetBlock.position.z})`;
        } else {
            return "No block in center view";
        }
    }

    async analyzeImage(filename) {
        try {
            const imageBuffer = fs.readFileSync(`${this.fp}/${filename}.jpg`);
            const messages = this.agent.history.getHistory();

            const blockInfo = this.getCenterBlockInfo();
            const result = await this.agent.prompter.promptVision(messages, imageBuffer);
            return result + `\n${blockInfo}`;

        } catch (error) {
            console.warn('Error reading image:', error);
            return `Error reading image: ${error.message}`;
        }
    }
}
