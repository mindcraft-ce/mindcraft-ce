// The Commands page shows example calls. Every one of them must parse, so the page cannot
// drift from the command definitions: a renamed parameter or a new required argument makes
// this test fail rather than shipping a page that teaches a call the bot rejects.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';
import { initBot } from '../src/utils/mcdata.js';
import { parseCommandMessage } from '../src/agent/commands/index.js';

async function loadGameData() {
    setSettings({ ...rootSettings, host: '127.0.0.1', port: 1, auth: 'offline' });
    const bot = initBot('GameData');
    bot.on('error', () => {});
    bot.emit('login');
    bot.end();
}

test('every call the Commands page shows parses', async () => {
    await loadGameData();
    // The repo stores the page with LF, but a Windows checkout hands it over with CRLF; read it
    // as LF either way so the example blocks are found on every platform.
    const page = readFileSync(new URL('../docs/commands.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const blocks = [...page.matchAll(/```\n([\s\S]*?)```/g)].map(match => match[1]);
    const calls = blocks.flatMap(block => block.match(/^![A-Za-z_]+(?:\([^)]*\))?/gm) ?? [])
        .filter(call => !call.startsWith('!commandName')); // the page's placeholder
    assert.ok(calls.length > 0, 'the page shows example calls');
    const failing = calls.map(call => [call, parseCommandMessage(call)])
        .filter(([, parsed]) => typeof parsed === 'string');
    assert.deepEqual(failing, [], 'every example call parses');
});
