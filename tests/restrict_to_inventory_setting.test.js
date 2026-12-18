// SPDX-License-Identifier: CC0-1.0
// In cheat or creative mode a bot can place blocks it doesn't have. The restrict_to_inventory setting keeps
// it to what it carries, as in survival; a profile can set it for one bot.
import test from 'node:test';
import assert from 'node:assert/strict';
import rootSettings from '../settings.js';
import settings, { setSettings } from '../src/agent/settings.js';
import { initModes } from '../src/agent/modes.js';

function agentWith(profile = {}) {
    return { name: 'Bot', blocked_actions: [], bot: { modes: null }, prompter: { profile, getInitModes: () => null } };
}

test('restrict_to_inventory is off unless asked for', t => {
    t.after(() => setSettings(rootSettings));
    assert.equal(rootSettings.restrict_to_inventory, false, 'settings.js has it, off');
    setSettings({ ...rootSettings });
    const agent = agentWith();
    initModes(agent);
    assert.equal(agent.bot.restrict_to_inventory, false);
});

test('the setting turns it on for every bot, and a profile can turn it off for one', t => {
    t.after(() => setSettings(rootSettings));
    setSettings({ ...rootSettings, restrict_to_inventory: true });
    const every = agentWith();
    initModes(every);
    assert.equal(every.bot.restrict_to_inventory, true);
    const one = agentWith({ restrict_to_inventory: false });
    initModes(one);
    assert.equal(one.bot.restrict_to_inventory, false);
    assert.equal(settings.restrict_to_inventory, true, 'the setting itself is left alone');
});

test('a profile can turn it on for one bot', t => {
    t.after(() => setSettings(rootSettings));
    setSettings({ ...rootSettings });
    const agent = agentWith({ restrict_to_inventory: true });
    initModes(agent);
    assert.equal(agent.bot.restrict_to_inventory, true);
});
