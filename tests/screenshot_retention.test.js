import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Camera, cleanupScreenshots, pruneScreenshots } from '../src/agent/vision/camera.js';
import { Readable } from 'node:stream';
import { Vec3 } from 'vec3';

const name = n => `screenshot_2026-12-04T16-00-0${n}-000Z`;

test('legacy vision keeps existing screenshots while native vision enables cleanup', async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'screenshot-retention-'));
    t.after(() => rm(dir, {recursive:true, force:true}));
    for (let i=0; i<3; i++) await writeFile(path.join(dir, `${name(i)}.jpg`), 'image');
    await cleanupScreenshots(dir, 1, name(2), false);
    assert.equal((await readdir(dir)).length, 3);
    await cleanupScreenshots(dir, 1, name(2), true);
    assert.deepEqual(await readdir(dir), [`${name(2)}.jpg`]);
});

test('cleanup retains the current and newest generated screenshots, leaving other files alone', async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'screenshot-retention-'));
    t.after(() => rm(dir, {recursive:true, force:true}));
    for (let i=0; i<5; i++) await writeFile(path.join(dir, `${name(i)}.jpg`), 'image');
    await writeFile(path.join(dir, 'screenshot_family.jpg'), 'keep');
    await writeFile(path.join(dir, 'notes.txt'), 'keep');
    // Even if the clock moved backwards, the file just captured is protected.
    await pruneScreenshots(dir, 3, name(0));
    assert.deepEqual((await readdir(dir)).sort(), [
        'notes.txt', `${name(0)}.jpg`, `${name(3)}.jpg`, `${name(4)}.jpg`, 'screenshot_family.jpg',
    ].sort());
});

test('zero context images still leaves the current screenshot for legacy vision', async t => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'screenshot-retention-'));
    t.after(() => rm(dir, {recursive:true, force:true}));
    for (let i=0; i<2; i++) await writeFile(path.join(dir, `${name(i)}.jpg`), 'image');
    await pruneScreenshots(dir, 0, name(1));
    assert.deepEqual(await readdir(dir), [`${name(1)}.jpg`]);
});

test('cancelled captures do not commit and a new capture waits for the old renderer', async t => {
    const dir=await mkdtemp(path.join(os.tmpdir(),'camera-cancel-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    let release,updates=0,renders=0;
    const camera=Object.assign(Object.create(Camera.prototype),{
        fp:dir,ready:Promise.resolve(),nativeVision:true,maxContextImages:1,quality:85,
        bot:{entity:{position:new Vec3(0,64,0),height:1.8,yaw:0,pitch:0}},
        worldView:{updatePosition:()=>{updates++;return updates===1?new Promise(resolve=>{release=resolve;}):Promise.resolve();}},
        viewer:{world:{sectionsOutstanding:new Set()},setFirstPersonCamera(){},update(){},camera:{position:{set(){}}}},
        renderer:{render(){renders++;}},canvas:{createJPEGStream:()=>Readable.from([Buffer.from('image')])},
        lastPose:{old:true},
    });
    const controller=new AbortController();
    const old=camera.capture({signal:controller.signal});
    while (!release) await new Promise(resolve=>setImmediate(resolve));
    controller.abort();
    const newer=camera.capture({includePose:true});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(updates,1);assert.deepEqual(camera.lastPose,{old:true});
    release();
    await assert.rejects(old,{name:'AbortError'});
    const result=await newer;
    assert.equal(updates,2);assert.equal(renders,1);
    assert.deepEqual(result.pose,camera.lastPose);
    assert.deepEqual(await readdir(dir),[`${result.filename}.jpg`]);
});
