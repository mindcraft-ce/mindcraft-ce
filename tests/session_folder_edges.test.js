import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as sessions from '../src/mindcraft/sessions.js';

const root = mkdtempSync(path.join(tmpdir(), 'ce-session-folder-edges-'));
const bots = path.join(root, 'bots');
const saves = path.join(root, 'sessions');
sessions.setDirs({ bots, sessions: saves });
const write = (file, text = '') => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
const WORLD = { host: '127.0.0.1', port: 25565, minecraft_version: 'auto', auth: 'offline' };
const agentSettings = name => ({ profile: { name }, init_message: '' });

test.after(() => rmSync(root, { recursive: true, force: true }));

test('validateSession requires a real saved folder for every session agent', () => {
    write(path.join(bots, 'agent', 'memory.json'), JSON.stringify({ memory: 'stale working memory' }));
    write(path.join(saves, 'missing', 'session.json'), JSON.stringify({
        name: 'missing', saved: Date.now(), world: WORLD,
        agents: [{ name: 'agent', settings: agentSettings('agent'), connected: true }],
    }));
    mkdirSync(path.join(saves, 'missing', 'bots'), { recursive: true });
    assert.throws(() => sessions.validateSession('missing'), /no saved folder for agent agent/);
    assert.throws(() => sessions.restoreSession('missing'), /no saved folder for agent agent/);
    // Rejected before touching the existing working folder.
    assert.match(readFileSync(path.join(bots, 'agent', 'memory.json'), 'utf8'), /stale working memory/);
});

test('saveSession removes stale saved files when the working agent folder is missing', () => {
    write(path.join(saves, 'stale', 'bots', 'ghost', 'memory.json'), JSON.stringify({ memory: 'old saved memory' }));
    sessions.saveSession({
        name: 'stale',
        agents: [{ name: 'ghost', settings: agentSettings('ghost'), connected: true }],
        world: WORLD,
    });
    assert.equal(existsSync(path.join(saves, 'stale', 'bots', 'ghost', 'memory.json')), false);
    assert.equal(existsSync(path.join(saves, 'stale', 'bots', 'ghost')), true);
});
