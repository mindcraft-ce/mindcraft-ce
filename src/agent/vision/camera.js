import { Viewer } from 'prismarine-viewer/viewer/lib/viewer.js';
import { WorldView } from 'prismarine-viewer/viewer/lib/worldView.js';
import { getBufferFromStream } from 'prismarine-viewer/viewer/lib/simpleUtils.js';

import THREE from 'three';
import { createCanvas } from 'node-canvas-webgl/lib/index.js';
import fs from 'fs/promises';
import { Vec3 } from 'vec3';
import { EventEmitter } from 'events';

import worker_threads from 'worker_threads';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
global.Worker = worker_threads.Worker;
// Prismarine Viewer's entity renderer expects the same global as its headless entry point.
global.THREE = THREE;

const screenshotName = /^screenshot_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(?:_[0-9a-f-]{36})?\.jpg$/i;

export async function pruneScreenshots(directory, maxContextImages, currentFilename, signal) {
    // A legacy vision request still needs to read its just-captured image when
    // no native images are retained in context.
    const limit = Math.max(1, Math.min(8, Number.isInteger(maxContextImages) ? maxContextImages : 4));
    const entries = await fs.readdir(directory, {withFileTypes:true});
    signal?.throwIfAborted();
    const names = entries.filter(entry => entry.isFile() && screenshotName.test(entry.name))
        .map(entry => entry.name).sort().reverse();
    const current = `${currentFilename}.jpg`;
    const keep = new Set(names.filter(name => name !== current).slice(0, limit - 1));
    keep.add(current);
    for (const name of names) {
        signal?.throwIfAborted();
        if (keep.has(name)) continue;
        try { await fs.unlink(path.join(directory, name)); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
}

export async function cleanupScreenshots(directory, maxContextImages, currentFilename, nativeVision, signal) {
    if (nativeVision) await pruneScreenshots(directory, maxContextImages, currentFilename, signal);
}


export class Camera extends EventEmitter {
    constructor (bot, fp, options = {}) {
        super();
        this.bot = bot;
        this.fp = fp;
        this.viewDistance = 12;
        this.width = Math.max(128, Math.min(1600, options.width ?? 800));
        this.height = Math.max(128, Math.min(1024, options.height ?? 512));
        this.quality = Math.max(1, Math.min(100, options.quality ?? 85));
        this.maxContextImages = options.maxContextImages;
        this.nativeVision = options.nativeVision === true;
        this.canvas = createCanvas(this.width, this.height);
        this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas });
        this.viewer = new Viewer(this.renderer);
        this.initError = null;
        this.ready = this._init();
        void this.ready.then(
            () => this.emit('ready'),
            (error) => {
                this.initError = error;
                console.error('Camera initialization failed:', error);
            }
        );
    }

    async _init () {
        const botPos = this.bot.entity.position;
        const center = new Vec3(botPos.x, botPos.y+this.bot.entity.height, botPos.z);
        this.viewer.setVersion(this.bot.version);
        const worldView = new WorldView(this.bot.world, this.viewDistance, center);
        this.viewer.listen(worldView);
        worldView.listenToBot(this.bot);
        await worldView.init(center);
        this.worldView = worldView;
    }

    capture({signal, includePose = false} = {}) {
        // A cancelled render may still be settling; serialize all users of the shared viewer.
        const pending = (this.captureQueue || Promise.resolve()).catch(() => {}).then(() => this._capture(signal, includePose));
        this.captureQueue = pending;
        return pending;
    }

    async _capture(signal, includePose) {
        const check = () => signal?.throwIfAborted();
        check();
        await this.ready;
        check();

        let center = new Vec3(this.bot.entity.position.x, this.bot.entity.position.y+this.bot.entity.height, this.bot.entity.position.z);
        await this.worldView.updatePosition(center);
        check();
        await this._waitForRender(20000);
        check();
        const position = this.bot.entity.position.clone();
        center = new Vec3(position.x, position.y + this.bot.entity.height, position.z);
        const yaw = this.bot.entity.yaw, pitch = this.bot.entity.pitch;
        this.viewer.setFirstPersonCamera(position, yaw, pitch);
        this.viewer.update();
        this.viewer.camera.position.set(center.x, center.y, center.z);
        this.renderer.render(this.viewer.scene, this.viewer.camera);
        const pose = {actualPosition:{x:position.x,y:position.y,z:position.z},
            cameraPosition:{x:center.x,y:center.y,z:center.z},yaw,pitch,timestamp:Date.now()};

        const imageStream = this.canvas.createJPEGStream({
            bufsize: 4096,
            quality: this.quality,
            progressive: false
        });

        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const filename = `screenshot_${timestamp}_${randomUUID()}`;

        const buf = await getBufferFromStream(imageStream);
        check();
        await this._ensureScreenshotDirectory();
        check();
        const imagePath = path.join(this.fp, `${filename}.jpg`);
        try {
            await fs.writeFile(imagePath, buf, {signal});
            check();
        } catch (error) {
            if (signal?.aborted) await fs.rm(imagePath, {force:true});
            throw error;
        }
        try { await cleanupScreenshots(this.fp, this.maxContextImages, filename, this.nativeVision, signal); }
        catch (error) { if (!signal?.aborted) console.warn('Screenshot cleanup failed:', error.message); }
        if (signal?.aborted) {
            await fs.rm(imagePath, {force:true});
            check();
        }
        this.lastPose = pose;
        console.log('saved', filename);
        return includePose ? {filename, pose} : filename;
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
