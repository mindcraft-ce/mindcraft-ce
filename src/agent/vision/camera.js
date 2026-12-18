import { Viewer } from 'prismarine-viewer/viewer/lib/viewer.js';
import { WorldView } from 'prismarine-viewer/viewer/lib/worldView.js';
import { getBufferFromStream } from 'prismarine-viewer/viewer/lib/simpleUtils.js';

import THREE from 'three';
import { createCanvas } from 'node-canvas-webgl/lib/index.js';
import fs from 'fs/promises';
import { Vec3 } from 'vec3';
import { EventEmitter } from 'events';
import { getVersion, supportedVersions } from 'prismarine-viewer/viewer/lib/version.js';

import worker_threads from 'worker_threads';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
global.Worker = worker_threads.Worker;
// Prismarine Viewer's entity renderer expects the same global as its headless entry point.
global.THREE = THREE;

const screenshotName = /^screenshot_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(?:_[0-9a-f-]{36})?\.jpg$/i;

export function resolveViewerVersion(serverVersion) {
    const viewerVersion = getVersion(serverVersion);
    return viewerVersion === serverVersion ? viewerVersion : null;
}

export function assertSupportedViewerVersion(serverVersion) {
    const viewerVersion = getVersion(serverVersion);
    if (viewerVersion !== serverVersion) {
        const error = new Error(`Native vision is unsupported for Minecraft ${serverVersion}; Prismarine Viewer has no matching block-state registry${viewerVersion ? ` (would fall back to ${viewerVersion})` : ''}.`);
        error.code = 'unsupported_version';
        error.serverVersion = serverVersion;
        error.viewerVersion = viewerVersion;
        throw error;
    }
    return viewerVersion;
}

export function resolveViewerAssetVersion(serverVersion) {
    // prismarine-viewer only ships block models and textures for some versions.
    // Legacy/render_bot_view can draw with the closest set it has; native vision
    // still requires the exact matching block-state registry.
    return getVersion(serverVersion) ?? supportedVersions[supportedVersions.length - 1];
}

export async function pruneScreenshots(directory, maxContextImages, currentFilename) {
    // A legacy vision request still needs to read its just-captured image when
    // no native images are retained in context.
    const limit = Math.max(1, maxContextImages);
    const entries = await fs.readdir(directory, {withFileTypes:true});
    const names = entries.filter(entry => entry.isFile() && screenshotName.test(entry.name))
        .map(entry => entry.name).sort().reverse();
    const current = `${currentFilename}.jpg`;
    const keep = new Set(names.filter(name => name !== current).slice(0, limit - 1));
    keep.add(current);
    for (const name of names) {
        if (keep.has(name)) continue;
        try { await fs.unlink(path.join(directory, name)); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
}

export async function cleanupScreenshots(directory, maxContextImages, currentFilename, nativeVision) {
    if (nativeVision) await pruneScreenshots(directory, maxContextImages, currentFilename);
}


export class Camera extends EventEmitter {
    constructor (bot, fp, options = {}) {
        super();
        this.bot = bot;
        this.fp = fp;
        this.viewDistance = 12;
        this.nativeVision = options.nativeVision === true;
        // Native options come checked from visionSettings; legacy keeps its fixed capture.
        this.width = this.nativeVision ? options.width : 800;
        this.height = this.nativeVision ? options.height : 512;
        this.quality = this.nativeVision ? options.quality : 100;
        this.maxContextImages = options.maxContextImages;
        this.viewerVersion = this.nativeVision ? assertSupportedViewerVersion(this.bot.version) : null;
        this.canvas = createCanvas(this.width, this.height);
        this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas });
        // each meshing worker keeps its own copy of the world and block data, about 350 MB, so use one
        this.viewer = new Viewer(this.renderer, 1);
        this.closed = false;
        this.initError = null;
        // The viewer starts a tween for every move of every entity, and only viewer.update() ends and
        // frees them. render() calls it, but with nobody watching the view nothing renders, so the tweens
        // pile up until the process runs out of memory (about 30 MB a minute standing in the open).
        this.tweenTimer = setInterval(() => this.viewer.update(), 250);
        this.tweenTimer.unref?.();
        this.ready = this._init();
        void this.ready.then(
            () => {
                if (this.closed) return;
                this.emit('ready');
            },
            (error) => {
                this.initError = error;
                console.error('Camera initialization failed:', error);
                this.close();
            }
        );
    }

    /** Stops following the bot, clears the entity tween timer and frees the viewer workers and GL context. */
    close() {
        if (this.closed) return;
        this.closed = true;
        clearInterval(this.tweenTimer);
        this.tweenTimer = null;
        try { this.viewer.update(); } catch { /* it never finished starting */ }
        try { this.worldView?.removeListenersFromBot(this.bot); } catch { /* it never finished starting */ }
        for (const worker of this.viewer.world.workers) {
            try { worker.terminate(); } catch { /* already stopped */ }
        }
        // renderer.dispose() needs a browser window in node, so free the headless GL context directly
        try { this.renderer.getContext().getExtension('STACKGL_destroy_context')?.destroy(); }
        catch (error) { console.warn('Could not free the camera\'s GL context:', error.message); }
    }

    async _init () {
        const botPos = this.bot.entity.position;
        const center = new Vec3(botPos.x, botPos.y+this.bot.entity.height, botPos.z);
        if (this.nativeVision) {
            this.viewer.setVersion(this.viewerVersion);
        } else {
            // prismarine-viewer only has block models and textures for some versions, so use the closest set it has.
            // chunks still have to be decoded with the real version, or block state ids map to the wrong blocks.
            const assetVersion = resolveViewerAssetVersion(this.bot.version);
            this.viewer.setVersion(assetVersion);
            if (assetVersion !== this.bot.version) {
                for (const worker of this.viewer.world.workers) {
                    worker.postMessage({ type: 'version', version: this.bot.version });
                }
            }
        }
        const worldView = new WorldView(this.bot.world, this.viewDistance, center);
        this.worldView = worldView;
        this.viewer.listen(worldView);
        worldView.listenToBot(this.bot);
        await worldView.init(center);
    }

    async capture() {
        await this.ready;
        if (this.closed) throw new Error('Camera is closed.');

        let center = new Vec3(this.bot.entity.position.x, this.bot.entity.position.y+this.bot.entity.height, this.bot.entity.position.z);
        if (!this.nativeVision) this.viewer.camera.position.set(center.x, center.y, center.z);
        await this.worldView.updatePosition(center);
        if (this.nativeVision) await this._waitForRender(20000);
        const position = this.bot.entity.position.clone();
        center = new Vec3(position.x, position.y + this.bot.entity.height, position.z);
        const yaw = this.bot.entity.yaw, pitch = this.bot.entity.pitch;
        this.viewer.setFirstPersonCamera(position, yaw, pitch);
        this.viewer.update();
        if (this.nativeVision) this.viewer.camera.position.set(center.x, center.y, center.z);
        this.renderer.render(this.viewer.scene, this.viewer.camera);
        this.lastPose = {actualPosition:{x:position.x,y:position.y,z:position.z},
            cameraPosition:{x:center.x,y:center.y,z:center.z},yaw,pitch,timestamp:Date.now()};

        const imageStream = this.canvas.createJPEGStream({
            bufsize: 4096,
            quality: this.quality,
            progressive: false
        });

        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const filename = `screenshot_${timestamp}${this.nativeVision ? `_${randomUUID()}` : ""}`;

        const buf = await getBufferFromStream(imageStream);
        await this._ensureScreenshotDirectory();
        await fs.writeFile(`${this.fp}/${filename}.jpg`, buf);
        try { await cleanupScreenshots(this.fp, this.maxContextImages, filename, this.nativeVision); }
        catch (error) { console.warn('Screenshot cleanup failed:', error.message); }
        console.log('saved', filename);
        return filename;
    }

    async _ensureScreenshotDirectory() {
        await fs.mkdir(this.fp, { recursive: true });
    }

    async _waitForRender(timeoutMs) {
        const world = this.viewer.world;
        if (!world.sectionsOutstanding.size) return;
        await new Promise((resolve, reject) => {
            const cleanup = () => { clearTimeout(timer); world.renderUpdateEmitter.removeListener('update', onUpdate); };
            const onUpdate = () => { if (!world.sectionsOutstanding.size) { cleanup(); resolve(); } };
            const timer = setTimeout(() => { cleanup(); reject(new Error('World rendering timed out before all chunks were ready.')); }, timeoutMs);
            world.renderUpdateEmitter.on('update', onUpdate);
            onUpdate();
        });
    }
}
