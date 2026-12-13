import test from 'node:test';
import assert from 'node:assert/strict';
import { visionSettings } from '../src/agent/vision/vision_settings.js';

test('vision settings use global defaults and allow per-bot overrides including zero', () => {
    const global = {max_context_images: 3, vision_image_width: 640, vision_image_height: 480, vision_image_quality: 75};
    assert.deepEqual(visionSettings({}, global), {buildingTools:false, nativeVision:false, maxContextImages:3, maxContextBuildingInspections:2, width:640, height:480, quality:75});
    assert.deepEqual(visionSettings({max_context_images:0, vision_image_width:1024}, global),
        {buildingTools:false, nativeVision:false, maxContextImages:0, maxContextBuildingInspections:2, width:1024, height:480, quality:75});
    assert.deepEqual(visionSettings(), {buildingTools:false, nativeVision:false, maxContextImages:4, maxContextBuildingInspections:2, width:800, height:512, quality:85});
    assert.equal(visionSettings({}, {native_vision:true}).nativeVision, false);
    assert.equal(visionSettings({}, {allow_vision:true,native_vision:true}).nativeVision, true);
    assert.equal(visionSettings({native_vision:false}, {allow_vision:true,native_vision:true}).nativeVision, false);
    assert.equal(visionSettings({native_vision:true}, {allow_vision:true,native_vision:false}).nativeVision, true);
    assert.equal(visionSettings({native_vision:true}, {allow_vision:false}).nativeVision, false);
});

test('vision settings check every limit once, for the camera and model requests', () => {
    const high = visionSettings({max_context_images:20, vision_image_width:4000, vision_image_height:4000, vision_image_quality:150, max_context_building_inspections:7}, {});
    assert.deepEqual([high.maxContextImages, high.width, high.height, high.quality, high.maxContextBuildingInspections], [8, 1600, 1024, 100, 7]);
    const low = visionSettings({max_context_images:-1, vision_image_width:10, vision_image_height:10, vision_image_quality:0}, {});
    assert.deepEqual([low.maxContextImages, low.width, low.height, low.quality], [0, 128, 128, 1]);
    const invalid = visionSettings({max_context_images:2.5, vision_image_width:'wide', vision_image_quality:NaN, max_context_building_inspections:21}, {max_context_building_inspections:5});
    assert.deepEqual([invalid.maxContextImages, invalid.width, invalid.quality, invalid.maxContextBuildingInspections], [4, 800, 85, 2]);
    assert.equal(visionSettings({}, {max_context_building_inspections:0}).maxContextBuildingInspections, 0);
});

test('native vision is off while fair play limits sight: its camera draws dark places lit', () => {
    const on = {allow_vision:true, native_vision:true};
    assert.equal(visionSettings({}, {...on, fair_play:'strict'}).nativeVision, false);
    assert.equal(visionSettings({fair_play:'strict'}, on).nativeVision, false, 'a profile turning fair play on');
    assert.equal(visionSettings({fair_play:'off'}, {...on, fair_play:'strict'}).nativeVision, true, 'a profile turning it off');
    assert.equal(visionSettings({}, {...on, fair_play:'custom', fair_play_custom:{sight:'all'}}).nativeVision, true, 'sight all holds nothing back');
    assert.equal(visionSettings({}, {...on, fair_play:'custom', fair_play_custom:{fov_degrees:360}}).nativeVision, false);
    assert.equal(visionSettings({}, {...on, fair_play:'nonsense'}).nativeVision, false);
    assert.equal(visionSettings({}, {...on, fair_play:'strict', building_tools:true}).buildingTools, true, 'building tools are not the camera');
});

test('the older camera commands are hidden while fair play limits sight, and refused if called', async () => {
    const { setSettings } = await import('../src/agent/settings.js');
    const { isCommandHidden, commandUnavailableMessage, getCommandDocs } = await import('../src/agent/commands/index.js');
    const agent = profile => ({ prompter: { profile }, blocked_actions: [] });
    try {
        setSettings({ allow_vision: true, fair_play: 'strict' });
        for (const name of ['lookAtPlayer', '!lookAtPosition']) assert.equal(isCommandHidden(agent({}), name), true, name);
        assert.match(commandUnavailableMessage(agent({}), 'lookAtPlayer'), /disabled/);
        assert.doesNotMatch(getCommandDocs(agent({})), /lookAtPlayer|lookAtPosition/);
        assert.equal(isCommandHidden(agent({}), 'inventory'), false, 'only the camera\'s');
        assert.equal(isCommandHidden(agent({ fair_play: 'off' }), 'lookAtPlayer'), false, 'a profile turning fair play off');
        setSettings({ allow_vision: true, fair_play: 'custom', fair_play_custom: { sight: 'all' } });
        assert.equal(isCommandHidden(agent({}), 'lookAtPosition'), false, 'sight all holds nothing back');
        setSettings({ allow_vision: true, fair_play: 'off' });
        assert.equal(isCommandHidden(agent({}), 'lookAtPlayer'), false);
        assert.match(getCommandDocs(agent({})), /lookAtPlayer/);
    } finally {
        setSettings({});
    }
});
