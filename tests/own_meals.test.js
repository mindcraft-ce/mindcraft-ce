// What the bot eats by itself when it is hungry, of what the eating plugin takes for food.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import minecraftData from 'minecraft-data';
import { loader as autoEat } from 'mineflayer-auto-eat';
import rootSettings from '../settings.js';
import { Agent } from '../src/agent/agent.js';
import { setSettings } from '../src/agent/settings.js';

test('of its own accord the bot eats nothing that makes it ill, and uses no bucket with a fish in it', async t => {
    t.mock.method(console, 'log', () => {});
    t.after(() => setSettings({}));
    setSettings({ ...rootSettings, language: 'en' });
    const registry = minecraftData('26.1.2');
    const bot = Object.assign(new EventEmitter(), { registry, modes: { behavior_log: '' }, hasPlugin: () => true });
    autoEat(bot);
    t.mock.method(bot.autoEat, 'enableAuto', () => {});
    const agent = Object.assign(new Agent(), { name: 'Andy', bot });
    await agent._setupEventHandlers(null, null, 'note');
    const bag = ['salmon_bucket', 'cod_bucket', 'tropical_fish_bucket', 'pufferfish_bucket', 'rotten_flesh', 'chicken', 'bread', 'salmon'];
    assert.deepEqual(bot.autoEat.findBestChoices(bag.map(name => ({ name })), 'foodPoints').map(({ name }) => name), ['bread', 'salmon']);
});
