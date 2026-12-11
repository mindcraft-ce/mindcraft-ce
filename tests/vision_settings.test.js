import test from 'node:test';
import assert from 'node:assert/strict';
import { visionSettings } from '../src/agent/vision/vision_settings.js';

test('vision settings use global defaults and allow per-bot overrides including zero', () => {
    const global = {max_context_images: 3, vision_image_width: 640, vision_image_height: 480, vision_image_quality: 75};
    assert.deepEqual(visionSettings({}, global), {buildingTools:false, nativeVision:false, maxContextImages:3, width:640, height:480, quality:75});
    assert.deepEqual(visionSettings({max_context_images:0, vision_image_width:1024}, global),
        {buildingTools:false, nativeVision:false, maxContextImages:0, width:1024, height:480, quality:75});
    assert.deepEqual(visionSettings(), {buildingTools:false, nativeVision:false, maxContextImages:4, width:800, height:512, quality:85});
    assert.equal(visionSettings({}, {native_vision:true}).nativeVision, false);
    assert.equal(visionSettings({}, {allow_vision:true,native_vision:true}).nativeVision, true);
    assert.equal(visionSettings({native_vision:false}, {allow_vision:true,native_vision:true}).nativeVision, false);
    assert.equal(visionSettings({native_vision:true}, {allow_vision:true,native_vision:false}).nativeVision, true);
    assert.equal(visionSettings({native_vision:true}, {allow_vision:false}).nativeVision, false);
});
