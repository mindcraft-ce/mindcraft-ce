// SPDX-License-Identifier: CC0-1.0
// runCommand sends a server command and gives back the server's reply. It runs only in cheat mode, takes as
// the reply only what reads as one (not a death or an advancement that came in meanwhile), and says plainly
// when nothing was sent or no reply came. fillBlocks, which runs /fill through it, gives a lagging server
// time to show the filled blocks before it calls the fill a failure.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Vec3 from 'vec3';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';

// skills.js reads block names from mcdata.js, which loads its game data when a bot logs in. A bot pointed
// at a closed port never connects; telling it that it logged in loads the data all the same.
async function loadGameData() {
    setSettings({ ...rootSettings, host: '127.0.0.1', port: 1, auth: 'offline' });
    const mc = await import('../src/utils/mcdata.js');
    const bot = mc.initBot('GameData');
    bot.on('error', () => {});
    bot.emit('login');
    bot.end();
    return mc;
}

// A system message as mineflayer hands it over: its text, and the message itself with its translation key.
const system = (bot, text, translate) => bot.emit('messagestr', text, 'system', translate ? { translate, toString: () => text } : undefined);

// A bot whose server answers each command with `answer(command)`, after `lagMs`.
function commandBot({ cheat = true, answer = () => {}, lagMs = 0 } = {}) {
    const bot = Object.assign(new EventEmitter(), {
        output: '', interrupt_code: false,
        entity: { position: new Vec3(0, 64, 0) },
        modes: { isOn: mode => cheat && mode === 'cheat' },
        sent: [],
        chat(command) {
            this.sent.push(command);
            setTimeout(() => answer(command), lagMs);
        },
    });
    return bot;
}

test('with cheat mode off, runCommand sends nothing and says why', async () => {
    const { runCommand } = await import('../src/agent/library/skills.js');
    const bot = commandBot({ cheat: false });
    assert.equal(await runCommand(bot, '/time set day'), null);
    assert.deepEqual(bot.sent, []);
    assert.match(bot.output, /cheat mode/);
});

test('a death or an advancement that comes in meanwhile is not taken for the reply', async () => {
    const { runCommand } = await import('../src/agent/library/skills.js');
    const bot = commandBot({
        answer: () => {
            system(bot, 'Steve was slain by Zombie', 'death.attack.mob');
            system(bot, 'Alex has made the advancement [Stone Age]', 'chat.type.advancement.task');
            system(bot, 'Changed the block at 1, 64, 1', 'commands.setblock.success');
        },
    });
    assert.equal(await runCommand(bot, 'setblock 1 64 1 stone'), 'Changed the block at 1, 64, 1');
    assert.deepEqual(bot.sent, ['/setblock 1 64 1 stone']);
});

test('a reply from a server that sends plain text is still taken', async () => {
    const { runCommand } = await import('../src/agent/library/skills.js');
    const bot = commandBot({ answer: () => system(bot, 'Set the time to 1000') });
    assert.equal(await runCommand(bot, '/time set day'), 'Set the time to 1000');
});

test('with no reply at all, runCommand gives null, not an empty reply', async () => {
    const { runCommand } = await import('../src/agent/library/skills.js');
    const bot = commandBot({ answer: () => system(bot, 'Steve was slain by Zombie', 'death.attack.mob') });
    assert.equal(await runCommand(bot, '/time set day'), null);
});

test('a reply that comes half a second late is still the reply', async () => {
    const { runCommand } = await import('../src/agent/library/skills.js');
    const bot = commandBot({ lagMs: 500, answer: () => system(bot, 'Set the time to 1000', 'commands.time.set') });
    assert.equal(await runCommand(bot, '/time set day'), 'Set the time to 1000');
});

test('fillBlocks waits for a lagging server to show the filled blocks', async () => {
    await loadGameData();
    const { fillBlocks } = await import('../src/agent/library/skills.js');
    // Command feedback is off, so no reply comes, and the filled blocks show up most of a second later.
    let filled = false;
    const bot = commandBot({ lagMs: 900, answer: () => { filled = true; } });
    bot.blockAt = position => ({ name: filled ? 'stone' : 'air', position });
    assert.equal(await fillBlocks(bot, 'stone', 0, 64, 0, 1, 64, 1), true, bot.output);
    assert.doesNotMatch(bot.output, /Fill failed/);
});
