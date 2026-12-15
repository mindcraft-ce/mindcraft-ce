import { Vec3 } from 'vec3';
import { createRequire } from 'module';
import * as world from '../library/world.js';
import fs from 'fs';
import settings from '../settings.js';
import { visionSettings } from './vision_settings.js';

const require = createRequire(import.meta.url);

// The packages the camera draws with (prismarine-viewer, three and a headless WebGL canvas), an optional
// install: `npm ci --omit=optional` leaves them out.
export const VIEWER_PACKAGES = 'prismarine-viewer, three, canvas and node-canvas-webgl';

// The camera is loaded only when vision is on, with the packages it draws with. Loaded synchronously
// (require of an ES module), so the interpreter is ready as soon as it is made.
function loadCamera() {
    try {
        return require('./camera.js').Camera;
    } catch (cause) {
        const error = new Error(`vision needs the optional packages ${VIEWER_PACKAGES}, which are not installed (${cause.message.split('\n')[0]}). Install them with npm install, without --omit=optional.`);
        error.code = 'viewer_not_installed';
        throw error;
    }
}

export class VisionInterpreter {
    constructor(agent, allow_vision) {
        this.agent = agent;
        this.allow_vision = allow_vision;
        this.fp = './bots/'+agent.name+'/screenshots/';
        if (allow_vision) {
            let Camera;
            try {
                Camera = loadCamera();
            } catch (error) {
                this.cameraError = error;
                console.error('Camera unavailable:', error.message);
                return;
            }
            const profile = agent.prompter?.profile || {};
            const options = visionSettings(profile, settings);
            if (!options.nativeVision) {
                this.camera = new Camera(agent.bot, this.fp);
                return;
            }
            try {
                this.camera = new Camera(agent.bot, this.fp, options);
            } catch (error) {
                this.cameraError = error;
                console.error('Camera initialization failed:', error.message);
                // Native tools report cameraError. The legacy look commands keep
                // working as they did without native vision, on the viewer's
                // fallback version.
                try {
                    this.legacyCamera = new Camera(agent.bot, this.fp);
                } catch (legacyError) {
                    console.error('Legacy camera initialization failed:', legacyError.message);
                }
            }
        }
    }

    async lookAtPlayer(player_name, direction) {
        if (!this.allow_vision || !this.agent.prompter.vision_model.sendVisionRequest) {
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
        if (!this.allow_vision || !this.agent.prompter.vision_model.sendVisionRequest) {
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
