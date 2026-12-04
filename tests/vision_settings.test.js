import test from 'node:test';
import assert from 'node:assert/strict';
import { visionSettings } from '../src/agent/vision/vision_settings.js';

test('vision settings use global defaults and allow per-bot overrides including zero', () => {
    const global = {max_context_images: 3, vision_image_width: 640, vision_image_height: 480, vision_image_quality: 75};
    assert.deepEqual(visionSettings({}, global), {maxContextImages:3, width:640, height:480, quality:75});
    assert.deepEqual(visionSettings({max_context_images:0, vision_image_width:1024}, global),
        {maxContextImages:0, width:1024, height:480, quality:75});
    assert.deepEqual(visionSettings(), {maxContextImages:4, width:800, height:512, quality:85});
});
