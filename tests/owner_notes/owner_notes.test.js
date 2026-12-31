// Notes the bot's owner writes for it, in every prompt but the one that only gives its words a voice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { run } from '../../src/agent/framework/index.js';
import { INSTRUCTIONS } from '../../src/models/points.js';
import { installOwnerNotes } from '../../src/agent/owner_notes/install.js';
import { tempDir } from '../helpers/temp_dir.js';

const write = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
function setup(files, config = {}) {
    const dir = tempDir('owner-notes-');
    for (const [name, text] of Object.entries(files)) write(path.join(dir, name), text);
    const warned = [];
    const agent = { name: 'Andy', bot: {} };
    installOwnerNotes(agent, { dir, warn: text => warned.push(text), config: { owner_notes: true, host: 'play.example.org', port: 25565, ...config } });
    return { dir, warned, prompt: (role = 'brain') => run(agent, INSTRUCTIONS, text => text, 'You are Andy.', role) };
}

test('every note there is for the bot follows the template: for all bots, for this server, for this bot', () => {
    const { prompt } = setup({ 'notes/b.md': 'No griefing.', 'notes/a.md': 'Be kind.', 'notes/play.example.org/rules.md': '/home takes you home.',
        'notes/other.example.org/rules.md': 'WRONG SERVER', 'Andy/notes/me.md': 'The red chest is mine.', 'Bob/notes/me.md': 'WRONG BOT', 'notes/list.txt': 'NOT A NOTE' });
    const text = prompt();
    assert.match(text, /^You are Andy\.\n/);
    assert.ok(text.indexOf('Be kind.') < text.indexOf('No griefing.'), 'by name');
    assert.ok(text.indexOf('No griefing.') < text.indexOf('/home takes'));
    assert.ok(text.indexOf('/home takes') < text.indexOf('red chest'));
    assert.doesNotMatch(text, /WRONG|NOT A NOTE/);
});

test('a server on another port than the first can have notes of its own', () => {
    const { prompt } = setup({ 'notes/localhost/a.md': 'any port', 'notes/localhost_25570/a.md': 'this port', 'notes/localhost_1/a.md': 'WRONG' }, { host: 'localhost', port: 25570 });
    assert.match(prompt(), /any port[^]*this port/);
    assert.doesNotMatch(prompt(), /WRONG/);
});

test('those who act or decide are told, and the one that only voices a message is not', () => {
    const { prompt } = setup({ 'notes/a.md': 'Be kind.' });
    for (const role of ['brain', 'task', 'conversation', 'coding']) assert.match(prompt(role), /Be kind/, role);
    assert.doesNotMatch(prompt('rp'), /Be kind/);
});

test('with no notes the prompt is as it was', () => assert.equal(setup({}).prompt(), 'You are Andy.'));

test('a note changed while the bot runs is read again, and reads the same until then', () => {
    const { dir, prompt } = setup({ 'notes/a.md': 'Old words.' });
    assert.equal(prompt(), prompt());
    write(path.join(dir, 'notes/a.md'), 'New words.');
    utimesSync(path.join(dir, 'notes/a.md'), new Date(), new Date(Date.now() + 5000));
    assert.match(prompt(), /New words/);
    assert.doesNotMatch(prompt(), /Old words/);
});

test('notes past the limit are cut, and the owner is told once', () => {
    const { warned, prompt } = setup({ 'notes/a.md': 'a'.repeat(9000) });
    assert.ok(prompt().length < 6500, `${prompt().length}`);
    prompt();
    assert.equal(warned.length, 1);
    assert.match(warned[0], /9000/);
});
