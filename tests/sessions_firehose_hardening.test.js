import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
    mkdirSync, writeFileSync, readFileSync, symlinkSync, existsSync, mkdtempSync, rmSync, readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as sessions from '../src/mindcraft/sessions.js';
import * as firehose from '../src/mindcraft/firehose.js';
import { historyPage, historyLength } from '../src/mindcraft/bot_history.js';
import { profileDefaults } from '../src/mindcraft/mindserver.js';

const root = mkdtempSync(path.join(tmpdir(), 'ce-session-hardening-'));
const bots = path.join(root, 'bots');
const saves = path.join(root, 'sessions');
sessions.setDirs({ bots, sessions: saves });
const write = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
const read = file => readFileSync(file, 'utf8');
const settingsFor = (name) => ({
    host: '127.0.0.1', port: 25565, minecraft_version: 'auto', auth: 'offline',
    profile: { name, model: 'test-model' },
});

after(() => {
    firehose.closeFirehose();
    rmSync(root, { recursive: true, force: true });
});

test('agent names are strict: no traversal, separators, spaces or prototype keys', () => {
    for (const good of ['andy', 'andy_1', 'Bot-2', 'A'.repeat(64)]) assert.equal(sessions.validAgentName(good), true, good);
    for (const bad of ['', '.', '..', '../../tmp/escaped', '../x', 'a/b', 'a\\b', 'a.b', 'has space',
        '__proto__', 'constructor', 'prototype', 'A'.repeat(65), null, undefined, 12]) {
        assert.equal(sessions.validAgentName(bad), false, String(bad));
    }
});

test('syncDir and restoreSession refuse symlinks and do not copy outside files', () => {
    const dir = path.join(root, 'symlink-test');
    const outside = path.join(dir, 'outside');
    write(path.join(outside, 'secret.txt'), 'top secret');
    const working = path.join(dir, 'working');
    write(path.join(working, 'ok.txt'), 'ok');
    symlinkSync(outside, path.join(working, 'linked-dir'));
    assert.throws(() => sessions.syncDir(working, path.join(dir, 'copy')), /symbolic link/i);
    assert.equal(existsSync(path.join(dir, 'copy', 'linked-dir', 'secret.txt')), false);
    assert.equal(read(path.join(outside, 'secret.txt')), 'top secret');

    // a symlinked file inside the source tree is refused too
    rmSync(path.join(working, 'linked-dir'));
    symlinkSync(path.join(outside, 'secret.txt'), path.join(working, 'secret-link.txt'));
    assert.throws(() => sessions.syncDir(working, path.join(dir, 'copy2')), /symbolic link/i);

    // restore validates the whole session first: a symlinked saved memory file cannot leak or overwrite working data
    sessions.setDirs({ bots, sessions: saves });
    const name = 'symlink-save';
    sessions.saveSession({ name, agents: [{ name: 'victim', settings: settingsFor('victim'), connected: true }], world: null });
    const savedMemory = path.join(saves, name, 'bots', 'victim', 'memory.json');
    rmSync(savedMemory, { force: true });
    symlinkSync(path.join(outside, 'secret.txt'), savedMemory);
    write(path.join(bots, 'victim', 'memory.json'), JSON.stringify({ memory: 'keep' }));
    assert.throws(() => sessions.restoreSession(name), /symbolic link/i);
    assert.equal(read(path.join(bots, 'victim', 'memory.json')), JSON.stringify({ memory: 'keep' }));
});

test('bot history ignores symlinked folders and files instead of reading outside files', () => {
    const dir = path.join(root, 'history-symlink');
    const box = path.join(dir, 'bot');
    const outside = path.join(dir, 'outside.json');
    write(outside, JSON.stringify([{ role: 'user', content: 'SECRET OUTSIDE DATA' }]));
    mkdirSync(path.join(box, 'histories'), { recursive: true });
    symlinkSync(outside, path.join(box, 'memory.json'));
    write(path.join(box, 'histories', 'ok.json'), JSON.stringify([{ role: 'user', content: 'inside turn' }]));
    symlinkSync(outside, path.join(box, 'histories', 'bad.json'));
    const page = historyPage(box);
    assert.equal(page.total, 1);
    assert.equal(page.turns[0].content, 'inside turn');
    assert.doesNotMatch(JSON.stringify(page), /SECRET OUTSIDE DATA/);

    const linkedFolder = path.join(dir, 'linked-bot');
    symlinkSync(box, linkedFolder);
    assert.equal(historyLength(linkedFolder), 0);
    assert.deepEqual(historyPage(linkedFolder).turns, []);
});

test('restoring a session replaces only its own agents\' folders, and sets the old ones aside whole', () => {
    const dir = path.join(root, 'stale-test');
    const workBots = path.join(dir, 'bots');
    const store = path.join(dir, 'sessions');
    sessions.setDirs({ bots: workBots, sessions: store });
    write(path.join(workBots, 'keeper', 'memory.json'), JSON.stringify({ memory: 'in B' }));
    write(path.join(workBots, 'other_bot', 'memory.json'), JSON.stringify({ memory: 'never saved anywhere' }));
    write(path.join(workBots, 'notes.txt'), 'unrelated file');
    write(path.join(workBots, 'firehose.jsonl'), '{"from":"a","text":"x"}\n');
    write(path.join(workBots, 'not a bot', 'memory.json'), '{}');
    sessions.saveSession({
        name: 'B',
        agents: [{ name: 'keeper', settings: settingsFor('keeper'), connected: true }],
        world: null,
    });
    write(path.join(workBots, 'keeper', 'memory.json'), JSON.stringify({ memory: 'written since the save' }));
    write(path.join(workBots, 'keeper', 'kept_by_a_module', 'book.json'), '{"pages":1}');

    const { set_aside } = sessions.restoreSession('B');
    // the session's agent gets its saved folder as it was saved, and nothing else
    assert.equal(read(path.join(workBots, 'keeper', 'memory.json')), JSON.stringify({ memory: 'in B' }));
    assert.equal(existsSync(path.join(workBots, 'keeper', 'kept_by_a_module')), false);
    // what it had is set aside beside it, all of it
    assert.equal(set_aside.length, 1);
    assert.equal(set_aside[0].name, 'keeper');
    assert.match(path.basename(set_aside[0].aside), /^keeper\.replaced-\d+$/);
    assert.equal(read(path.join(set_aside[0].aside, 'memory.json')), JSON.stringify({ memory: 'written since the save' }));
    assert.equal(read(path.join(set_aside[0].aside, 'kept_by_a_module', 'book.json')), '{"pages":1}');
    // folders of agents the session does not name are not touched
    assert.equal(read(path.join(workBots, 'other_bot', 'memory.json')), JSON.stringify({ memory: 'never saved anywhere' }));
    assert.equal(read(path.join(workBots, 'notes.txt')), 'unrelated file');
    assert.equal(read(path.join(workBots, 'firehose.jsonl')), '{"from":"a","text":"x"}\n');
    assert.equal(existsSync(path.join(workBots, 'not a bot', 'memory.json')), true);
    assert.equal(existsSync(path.join(store, 'B', 'session.json')), true);

    // an agent with no working folder yet is restored without anything to set aside
    rmSync(path.join(workBots, 'keeper'), { recursive: true });
    assert.deepEqual(sessions.restoreSession('B').set_aside, []);
    assert.equal(read(path.join(workBots, 'keeper', 'memory.json')), JSON.stringify({ memory: 'in B' }));
    sessions.setDirs({ bots, sessions: saves });
});

test('copy names stay within 64 characters and copies get a fresh firehose id', () => {
    const dir = path.join(root, 'copy-name-test');
    const workBots = path.join(dir, 'bots');
    const store = path.join(dir, 'sessions');
    sessions.setDirs({ bots: workBots, sessions: store });
    const long = 'a'.repeat(64);
    sessions.saveSession({ name: long, agents: [], world: null });
    const copy = sessions.nextCopyName(long);
    assert.equal(sessions.validName(copy), true);
    assert.ok(copy.length <= 64);
    assert.match(copy, /_2$/);
    assert.equal(copy.length, 64);
    sessions.saveSession({ name: long, agents: [], world: null });
    // occupy the first candidate to force the next count while still truncating
    mkdirSync(path.join(store, copy), { recursive: true });
    const third = sessions.nextCopyName(long);
    assert.equal(sessions.validName(third), true);
    assert.ok(third.length <= 64);
    assert.match(third, /_3$/);
    sessions.setDirs({ bots, sessions: saves });
});

test('saving a copied or diverged session firehose replaces it instead of appending blindly', () => {
    const dir = path.join(root, 'firehose-copy-test');
    const workBots = path.join(dir, 'bots');
    const store = path.join(dir, 'sessions');
    sessions.setDirs({ bots: workBots, sessions: store });
    firehose.closeFirehose();
    const workingFile = path.join(workBots, 'firehose.jsonl');
    firehose.startFirehose(workingFile);
    firehose.logEvent('a', 'one');
    const info = firehose.firehoseInfo();
    sessions.saveSession({
        name: 'A', agents: [{ name: 'bot', settings: settingsFor('bot'), connected: true }], world: null,
        firehose: { file: workingFile, id: info.id },
    });
    sessions.copySession('A', 'B');
    const a = sessions.readSession('A');
    const b = sessions.readSession('B');
    assert.equal(b.copied_from, 'A');
    assert.notEqual(b.firehose_id, a.firehose_id, 'a copy must not share its firehose lineage id');

    // same id, but the saved B log is not a byte-prefix of the working log: replace instead of corrupting
    const bFirehose = path.join(store, 'B', 'firehose.jsonl');
    write(bFirehose, '{"n":0,"from":"x","text":"different"}\n');
    write(workingFile, '{"n":0,"from":"y","text":"diverged"}\n{"n":1,"from":"z","text":"more"}\n');
    sessions.saveSession({
        name: 'B', agents: [{ name: 'bot', settings: settingsFor('bot'), connected: true }], world: null,
        firehose: { file: workingFile, id: b.firehose_id },
    });
    assert.equal(read(bFirehose), read(workingFile));

    // when it really is a prefix, the save still appends only the new tail
    write(bFirehose, '{"n":0,"from":"y","text":"diverged"}\n');
    write(workingFile, '{"n":0,"from":"y","text":"diverged"}\n{"n":1,"from":"z","text":"more"}\n');
    sessions.saveSession({
        name: 'B', agents: [{ name: 'bot', settings: settingsFor('bot'), connected: true }], world: null,
        firehose: { file: workingFile, id: b.firehose_id },
    });
    assert.equal(read(bFirehose), read(workingFile));
    firehose.closeFirehose();
    sessions.setDirs({ bots, sessions: saves });
});

test('firehose skips malformed lines, normalizes fields, truncates partial tails and pages safely', async () => {
    const dir = path.join(root, 'firehose-hardening');
    const file = path.join(dir, 'firehose.jsonl');
    mkdirSync(dir, { recursive: true });
    write(file,
        '{"n":0,"from":"a","text":"first"}\n' +
        'not json at all\n' +
        'null\n' +
        '{"n":2,"from":"b","text":123}\n' +
        '{"n":3,"from":"a","text":"last"}\n');
    const page = await firehose.savedFirehosePage(file, {});
    assert.equal(page.total, 3);
    assert.deepEqual(page.events.map(e => e.text), ['first', '123', 'last']);
    assert.deepEqual(page.events.map(e => e.from), ['a', 'b', 'a']);
    assert.deepEqual(page.events.map(e => e.n), [0, 1, 2]);
    const filtered = await firehose.savedFirehosePage(file, { text: '12' });
    assert.deepEqual(filtered.events.map(e => e.text), ['123']);
    assert.deepEqual(page.senders, ['a', 'b']);

    // a partial last line is not read and is overwritten (and truncated) on resume
    const saved = path.join(dir, 'saved.jsonl');
    write(saved, '{"n":0,"from":"a","text":"kept"}\n{"n":1,"from":"b","text":"cut');
    const working = path.join(dir, 'working.jsonl');
    firehose.resumeFirehose(working, saved, 'log-id');
    firehose.logEvent('c', 'new');
    const resumed = await firehose.savedFirehosePage(working, {});
    assert.deepEqual(resumed.events.map(e => e.text), ['kept', 'new']);
    assert.doesNotMatch(read(working), /cut/);
    assert.equal(read(working).trim().split('\n').length, 2);
    firehose.closeFirehose();
});

test('profileDefaults mirrors Prompter legacy use_xml_prompts selection', () => {
    const tools = profileDefaults('assistant', { use_function_calling: true });
    const legacy = profileDefaults('assistant', { use_function_calling: false, prompt_format: 'auto' });
    const legacyXml = profileDefaults('assistant', { use_function_calling: false, prompt_format: 'auto', use_xml_prompts: true });
    const explicitXml = profileDefaults('assistant', { use_function_calling: false, prompt_format: 'xml' });
    assert.notEqual(legacy.conversing, tools.conversing);
    assert.equal(legacyXml.conversing, explicitXml.conversing);
    assert.match(legacyXml.conversing, /<system>|<conversing>/);
    // profile flag false overrides a true global flag when passed explicitly
    const overridden = profileDefaults('assistant', { use_function_calling: false, prompt_format: 'auto', use_xml_prompts: false });
    assert.equal(overridden.conversing, legacy.conversing);
});
