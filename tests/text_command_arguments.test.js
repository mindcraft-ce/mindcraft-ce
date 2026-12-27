// A text model's command whose arguments a module changed on the way (src/agent/commands/tool_call.js). The command has
// them by their places alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_CALL } from '../src/agent/commands/points.js';
import { carryOutCommand } from '../src/agent/commands/tool_call.js';
import { getCommand } from '../src/agent/commands/index.js';
import { agentAtWork } from './helpers/brain_at_work.js';
import { attach } from './helpers/attach.js';

/** Runs `!stats` as a command with three arguments, the last two optional, with `change` made to what it is given. */
async function ran(t, change) {
    const { agent } = agentAtWork(t, { mode: 'text' });
    const command = getCommand('!stats');
    const { params, perform } = command;
    const got = [];
    command.params = {
        name: { type: 'string', description: 'x' },
        count: { type: 'int', description: 'x', optional: true, default: 4, domain: [-1, 100] },
        deep: { type: 'boolean', description: 'x', optional: true, default: false },
        note: { type: 'string', description: 'x', optional: true },
        last: { type: 'int', description: 'x', optional: true, default: 9, domain: [0, 100] },
    };
    command.perform = (_agent, ...args) => { got.push(args); return 'Done.'; };
    attach(agent, ctx => ctx.intercept(TOOL_CALL, 'review', (next, call, how) => next({ ...call, arguments: change(call.arguments) }, how)));
    try { return { answer: await carryOutCommand(agent, '!stats', '!stats("oak", 7, true)', () => false), got }; }
    finally { Object.assign(command, { params, perform }); if (!params) delete command.params; }
}

test('one left out before another gives way to its default, and the later ones keep their places', async t => {
    const { got } = await ran(t, ({ name, deep }) => ({ name, deep }));
    assert.deepEqual(got[0].slice(0, 3), ['oak', 4, true]);
    assert.deepEqual((await ran(t, given => ({ ...given, count: 8 }))).got[0].slice(0, 3), ['oak', 8, true], 'the defaults at the end need none of those before them');
});

test('what no command can be written with is not run, and the words say why', async t => {
    for (const [change, why] of [
        [({ count }) => ({ count }), /NOT run: it needs name/],
        [given => ({ ...given, last: 3 }), /NOT run: it needs note/],
        [given => ({ ...given, colour: 'red' }), /NOT run: it has no argument colour/],
        [given => ({ ...given, count: { a: 1 } }), /NOT run: count can't be \{"a":1\}/],
        [given => ({ ...given, count: 1e30 }), /NOT run: count can't be/],
    ]) {
        const { answer, got } = await ran(t, change);
        assert.match(answer, why);
        assert.deepEqual(got, []);
    }
});
