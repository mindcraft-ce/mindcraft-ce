// A module of one's own, start to finish: one made-up house rule that stands at every kind of point there is,
// on a bot with the agent's real command list, with no file of the agent's edited for it (docs/framework.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { getCommand } from '../../src/agent/commands/index.js';
import { createKernel, followBot, defineModule, defineSlot, ask, Refusal } from '../../src/agent/framework/index.js';
import { RESULT } from '../../src/agent/turn/points.js';
import { readByModel, withLines } from '../../src/agent/turn/result.js';
import { COMMANDS } from '../../src/agent/commands/points.js';
import { OPEN_BLOCK } from '../../src/agent/body/points.js';

// ---- The module: a curfew. At night the bot opens no chest, unless the rule is lifted ----

/** A slot of the module's own: what another module would ask, without importing this one. */
const CURFEW = defineSlot({ name: 'curfew', about: 'Whether the bot is kept out of the chests for the night', fallback: () => false });

const NIGHTFALL = 13000;

const curfew = defineModule({
    name: 'curfew',
    about: 'Keeps the bot out of the chests at night',
    enabled: config => config.curfew === true,
    setup(ctx) {
        const { bot } = ctx;
        let told = false, opened = 0, turnedAway = 0, ended = false;
        const inForce = () => bot.time.timeOfDay >= NIGHTFALL;

        // A slot: one answer to a question.
        ctx.provide(CURFEW, inForce);

        // A command the model has.
        ctx.register(COMMANDS, { name: '!testCurfew', description: 'Says whether the curfew is in force.',
            perform: () => inForce() ? 'The curfew is in force.' : 'There is no curfew now.' });
        // The body: no chest is opened under the curfew, whoever asks the bot to (a skill, the model's own code).
        ctx.intercept(OPEN_BLOCK, 'reach', (next, block, ...rest) => {
            if (inForce()) throw new Refusal('It is night, and the house rule is to leave the chests shut.', { code: 'curfew' });
            return next(block, ...rest);
        });
        // And every try is counted, however it ended.
        ctx.observe(OPEN_BLOCK, ({ outcome }) => { if (outcome === 'done') opened++; else turnedAway++; });
        // The result the model reads: it is told once that night fell.
        ctx.intercept(RESULT, 'notes', (next, text) => {
            if (!inForce() || told) return next(text);
            told = true;
            return withLines(next(text), ['Night has fallen: the curfew is in force.']);
        });
        // The life: at every spawn the bot watches the clock, and a new day starts the rule over.
        ctx.at('spawn', life => life.listen(bot, 'time', () => { if (!inForce()) told = false; }));
        // And the end, which the agent waits for before it exits.
        ctx.at('end', async () => { await new Promise(resolve => setTimeout(resolve, 5)); ended = true; });

        return { counts: () => ({ opened, turnedAway }), ended: () => ended };
    },
});

// ---- An agent for it: a bot with no world, and a chest that opens ----

const CHEST = { name: 'chest', position: { x: 3, y: 64, z: 0 } };

function agentOnABot() {
    const openBlock = block => Promise.resolve({ of: block.name });
    const bot = Object.assign(new EventEmitter(), { game: { dimension: 'overworld' }, time: { timeOfDay: 1000 }, openBlock });
    return { agent: { name: 'Bot', bot, blocked_actions: [] }, bot, openBlock };
}

/** Starts the agent's modules as a real start does, and brings the bot into the world. */
function start(agent, manifests, config) {
    const kernel = createKernel({ agent, config });
    kernel.bind(agent.bot);
    kernel.load(manifests);
    followBot(kernel, agent.bot, { scope: () => 'overworld' });
    agent.bot.emit('inject_allowed');
    agent.bot.emit('spawn');
    return kernel;
}

test('one module stands in the turn, the body and the bot\'s life, through points alone', async t => {
    const { agent, bot } = agentOnABot();
    const kernel = start(agent, [curfew], { curfew: true });
    t.after(() => kernel.dispose());
    const handle = kernel.module('curfew').handle;
    const listing = kernel.describe();
    for (const line of [/^curfew +on$/m, /^spawn +curfew$/m, /^end +curfew$/m, /^curfew +curfew$/m, /^open_block +reach: curfew; observed by: curfew$/m,
        /^result +notes: curfew$/m, /^commands +curfew: !testCurfew$/m])
        assert.match(listing, line, `the kernel's listing says where the module stands:\n${listing}`);

    // By day the module is in nobody's way.
    assert.equal(ask(agent, CURFEW)(), false);
    assert.equal(getCommand('!testCurfew', agent).perform(agent), 'There is no curfew now.');
    assert.deepEqual(await bot.openBlock(CHEST), { of: 'chest' });
    assert.equal(readByModel(agent, 'Collected 3 oak_log.'), 'Collected 3 oak_log.');
    assert.deepEqual(handle.counts(), { opened: 1, turnedAway: 0 });

    // Night falls.
    bot.time.timeOfDay = NIGHTFALL + 500;
    assert.equal(ask(bot, CURFEW)(), true, 'asked of the bot, as code that has no agent in hand asks');
    assert.equal(getCommand('!testCurfew', agent).perform(agent), 'The curfew is in force.');
    await assert.rejects(bot.openBlock(CHEST), error => error instanceof Refusal && error.code === 'curfew'
        && error.message === 'It is night, and the house rule is to leave the chests shut.');
    assert.deepEqual(handle.counts(), { opened: 1, turnedAway: 1 });
    assert.equal(readByModel(agent, 'Could not open the chest.'), 'Could not open the chest.\nNight has fallen: the curfew is in force.');
    assert.equal(readByModel(agent, 'Nothing to do.'), 'Nothing to do.', 'told once');

    // A new day starts the rule over: the next night the model is told again.
    bot.time.timeOfDay = 1000;
    bot.emit('time');
    assert.deepEqual(await bot.openBlock(CHEST), { of: 'chest' });
    bot.time.timeOfDay = NIGHTFALL + 500;
    assert.match(readByModel(agent, 'Nothing to do.'), /Night has fallen/);

    // The end is waited for.
    assert.deepEqual(await kernel.end({ deadlineMs: 1000 }), { late: [] });
    assert.equal(handle.ended(), true);
});

test('with its setting off the module attaches nothing, and taken off the agent it leaves nothing behind', async () => {
    const { agent, bot, openBlock } = agentOnABot();

    const off = start(agent, [curfew], {});
    assert.match(off.describe(), /^curfew +off$/m);
    assert.equal(bot.openBlock, openBlock);
    assert.equal(getCommand('!testCurfew', agent), undefined);
    off.dispose();

    const on = start(agent, [curfew], { curfew: true });
    assert.notEqual(bot.openBlock, openBlock, 'the kernel stands over the bot\'s method while a module is at its pipeline');
    assert.ok(getCommand('!testCurfew', agent));
    on.dispose();
    assert.equal(bot.openBlock, openBlock);
    assert.equal(bot.listenerCount('time'), 0);
    assert.equal(getCommand('!testCurfew', agent), undefined);
    assert.equal(ask(agent, CURFEW)(), false, 'the slot is back to its stock answer');
    bot.time.timeOfDay = NIGHTFALL + 500;
    assert.deepEqual(await bot.openBlock(CHEST), { of: 'chest' });
    assert.equal(readByModel(agent, 'Nothing to do.'), 'Nothing to do.');
});
