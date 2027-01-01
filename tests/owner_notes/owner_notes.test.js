// Notes the bot's owner writes for it, in every prompt but the one that only gives its words a voice.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { run } from '../../src/agent/framework/index.js';
import { INSTRUCTIONS } from '../../src/models/points.js';
import { MAX_CHARS, installOwnerNotes } from '../../src/agent/owner_notes/install.js';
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
    assert.ok(prompt().length < MAX_CHARS + 500, `${prompt().length}`);
    prompt();
    assert.equal(warned.length, 1);
    assert.match(warned[0], /a\.md \(its beginning/);
});

test('a cut never leaves half a character, which a provider can refuse the request for', () => {
    const { prompt } = setup({ 'notes/a.md': 'a'.repeat(MAX_CHARS - 1) + '🏠'.repeat(20) });
    assert.ok(prompt().isWellFormed());
});

test('a note is cut between its lines', () => {
    const { prompt } = setup({ 'notes/a.md': `${'a'.repeat(MAX_CHARS - 20)}\nNever open the vault unless I ask.` });
    assert.doesNotMatch(prompt(), /Never open/);
});

test('where there is no room for all, what is the bot\'s own is kept and the general goes, by name', () => {
    const { warned, prompt } = setup({ 'notes/general.md': 'g'.repeat(4000), 'notes/play.example.org/rules.md': 's'.repeat(4000), 'Andy/notes/me.md': 'The red chest is mine.' });
    const text = prompt();
    assert.match(text, /s{4000}[^]*red chest/, 'still from the general to the particular');
    assert.doesNotMatch(text, /g{5}/);
    assert.match(warned[0], /general\.md/);
    assert.doesNotMatch(warned[0], /rules\.md|me\.md/);
});

test('what follows the notes in a request can be told from them', () => {
    assert.match(setup({ 'notes/a.md': 'Be kind.' }).prompt(), /<owner_notes>\nBe kind\.\n<\/owner_notes>$/);
});

test('a note that can\'t be read is told of once, and is there as soon as it can be', t => {
    const { dir, warned, prompt } = setup({ 'notes/a.md': 'Be kind.', 'notes/b.md': 'No griefing.' });
    const read = fs.readFileSync;
    // A read that is refused while the file stays as it is: what its permissions do, on every system.
    const refused = t.mock.method(fs, 'readFileSync', (file, ...rest) => {
        if (String(file).endsWith('b.md')) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
        return read(file, ...rest);
    });
    syncBuiltinESMExports();
    t.after(() => { refused.mock.restore(); syncBuiltinESMExports(); });
    assert.match(prompt(), /Be kind/);
    assert.doesNotMatch(prompt(), /No griefing/);
    assert.equal(warned.length, 1);
    assert.ok(warned[0].includes(path.join(dir, 'notes', 'b.md')));
    refused.mock.restore();
    syncBuiltinESMExports();
    assert.match(prompt(), /No griefing/);
});

test('a bot whose folder would be the shared one is warned of', () => {
    for (const name of ['notes', 'Notes']) {
        const warned = [];
        installOwnerNotes({ name, bot: {} }, { dir: tempDir('owner-notes-'), warn: text => warned.push(text), config: { owner_notes: true } });
        assert.match(warned[0] ?? '', /another name/, name);
    }
    assert.deepEqual(setup({}).warned, []);
});
