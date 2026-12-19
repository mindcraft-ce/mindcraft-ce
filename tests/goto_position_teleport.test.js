// SPDX-License-Identifier: CC0-1.0
// In cheat mode goToPosition and goToPlayer teleport with /tp. The bot is where it was until the server moves it, a moment
// later, so they wait to be there before they say so, and says it isn't when the teleport never
// comes (refused, or the bot lacks the permission).
import test from 'node:test';
import assert from 'node:assert/strict';
import Vec3 from 'vec3';
import { goToPosition, goToPlayer } from '../src/agent/library/skills.js';

// A cheat-mode bot at the origin whose server moves it `lagMs` after a /tp, or never when `refused`.
function teleporter({ lagMs = 0, refused = false } = {}) {
    const bot = {
        output: '', interrupt_code: false,
        entity: { position: new Vec3(0.5, 64, 0.5) },
        modes: { isOn: mode => mode === 'cheat' },
        sent: [],
        chat(message) {
            this.sent.push(message);
            const [, x, y, z] = message.split(' ').slice(1).map(Number);
            if (!refused) setTimeout(() => { bot.entity.position = new Vec3(x, y, z); }, lagMs);
        },
    };
    return bot;
}

test('a teleport is reported once the bot is there, not when /tp is sent', async () => {
    const bot = teleporter({ lagMs: 300 });
    assert.equal(await goToPosition(bot, 10, 70, -4), true);
    assert.deepEqual(bot.sent, ['/tp @s 10 70 -4']);
    assert.ok(bot.entity.position.equals(new Vec3(10, 70, -4)), 'the bot had arrived when it returned');
    assert.match(bot.output, /Teleported to 10, 70, -4/);
});

test('a teleport that never happens is a failure', async () => {
    const bot = teleporter({ refused: true });
    assert.equal(await goToPosition(bot, 10, 70, -4), false);
    assert.doesNotMatch(bot.output, /Teleported to/);
    assert.match(bot.output, /did not move/);
});

// A cheat-mode bot at the origin, with Steve standing at (40, 70, -8), whom it can't see from here. The server
// moves it to him `lagMs` after a /tp, or never when `refused`; once there it sees him.
function teleporterToSteve({ lagMs = 0, refused = false } = {}) {
    const steve = { id: 2, type: 'player', username: 'Steve', position: new Vec3(40, 70, -8) };
    const me = { id: 1, type: 'player', username: 'Andy', position: new Vec3(0.5, 64, 0.5) };
    const bot = {
        username: 'Andy', output: '', interrupt_code: false,
        entity: me, entities: { 1: me },
        modes: { isOn: mode => mode === 'cheat' },
        sent: [],
        chat(message) {
            this.sent.push(message);
            if (refused) return;
            setTimeout(() => { me.position = steve.position.clone(); bot.entities[2] = steve; }, lagMs);
        },
    };
    return bot;
}

test('a teleport to a player is reported once the bot is beside them', async () => {
    const bot = teleporterToSteve({ lagMs: 300 });
    assert.equal(await goToPlayer(bot, 'Steve'), true);
    assert.deepEqual(bot.sent, ['/tp @s Steve']);
    assert.ok(bot.entity.position.equals(new Vec3(40, 70, -8)), 'the bot had arrived when it returned');
    assert.match(bot.output, /Teleported to Steve/);
});

test('a teleport to a player that never happens is a failure', async () => {
    const bot = teleporterToSteve({ refused: true });
    assert.equal(await goToPlayer(bot, 'Steve'), false);
    assert.doesNotMatch(bot.output, /Teleported to/);
    assert.match(bot.output, /did not move/);
});
