// Generated code is compiled and run behind one small contract: compile(src) gives { main } and maybe an unwrap.
// A failed sandbox setup is reported as itself and tried again, and anything the code throws becomes text
// without the host calling into the thrown value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'fs';
import path from 'path';
import * as coderModule from '../src/agent/coder.js';

const { Coder } = coderModule;

// An agent whose coding model answers with the given code blocks in turn, recording what it was told.
function codingAgent(t, answers, bot = {}) {
    const name = `.tmp_coder_runner_${process.pid}_${Math.random().toString(36).slice(2)}`;
    t.after(() => rmSync(path.join(process.cwd(), 'bots', name), { recursive: true, force: true }));
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});
    Object.assign(bot, { output: '', interrupt_code: false, modes: { pause() {} } });
    const asked = [];
    const agent = {
        name,
        bot,
        prompter: {
            skill_libary: { getAllSkillDocs: () => [] },
            promptCoding: messages => {
                asked.push(messages);
                return Promise.resolve('```\n' + answers[asked.length - 1] + '\n```');
            },
        },
        actions: { getBotOutputSummary() { const output = bot.output; bot.output = ''; return output; } },
    };
    return { coder: new Coder(agent), asked, history: { getHistory: () => [] } };
}

const lastSystemMessage = messages => messages.filter(m => m.role === 'system').at(-1)?.content ?? '';

test('a sandbox setup that fails is reported as itself, and set up again on the next try', async t => {
    let setups = 0;
    const bot = {};
    // The first look at the registry fails, as on a bot that is still connecting.
    Object.defineProperty(bot, 'registry', {
        get() { if (setups++ === 0) throw new Error('registry not ready'); return undefined; },
    });
    const { coder, asked, history } = codingAgent(t, [
        'await null; log(bot, "first");',
        'await null; log(bot, "second");',
    ], bot);
    const summary = await coder.generateCode(history);
    assert.equal(asked.length, 2);
    assert.match(lastSystemMessage(asked[1]), /registry not ready/);
    assert.match(summary, /second/);
});

test('console.log in the code tells the model every value it is given', async t => {
    const { coder, history } = codingAgent(t, ['await null; console.log("logs left:", 3, { type: "oak" });']);
    assert.match(await coder.generateCode(history), /logs left: 3 \{"type":"oak"\}/);
});

for (const [label, thrown, text] of [['null', 'null', /THREW ERROR: null/], ['undefined', 'undefined', /THREW ERROR: undefined/]]) {
    test(`code that throws ${label} gets another try`, async t => {
        const { coder, asked, history } = codingAgent(t, [
            `await null; throw ${thrown};`,
            'await null; log(bot, "fixed");',
        ]);
        const summary = await coder.generateCode(history);
        assert.equal(asked.length, 2);
        assert.match(lastSystemMessage(asked[1]), text);
        assert.match(summary, /fixed/);
    });
}

test('an error the code throws reaches the model with its name and message', async t => {
    const { coder, asked, history } = codingAgent(t, [
        'await null; throw new RangeError("too far");',
        'await null; log(bot, "fixed");',
    ]);
    await coder.generateCode(history);
    assert.match(lastSystemMessage(asked[1]), /THREW ERROR: RangeError: too far/);
});

test('an error from the host side of the sandbox reaches the model with its message', async t => {
    const { coder, asked, history } = codingAgent(t, [
        'await null; require("not-a-package");',
        'await null; log(bot, "fixed");',
    ]);
    await coder.generateCode(history);
    assert.match(lastSystemMessage(asked[1]), /THREW ERROR: Error: Can not require 'not-a-package'/);
});

test('a thrown object\'s own toString is not called by the host', async t => {
    const { coder, asked, history } = codingAgent(t, [
        'await null; throw { toString() { bot.called = true; return "custom"; } };',
        'await null; log(bot, "fixed");',
    ]);
    await coder.generateCode(history);
    assert.equal(coder.agent.bot.called, undefined);
    assert.equal(asked.length, 2);
    assert.doesNotMatch(lastSystemMessage(asked[1]), /custom/);
});

test('describeThrown turns anything into text without calling into it', () => {
    const { describeThrown } = coderModule;
    assert.equal(describeThrown(null), 'null');
    assert.equal(describeThrown(undefined), 'undefined');
    assert.equal(describeThrown('plain'), 'plain');
    assert.equal(describeThrown(42), '42');
    assert.equal(describeThrown(new TypeError('bad thing')), 'TypeError: bad thing');
    assert.equal(describeThrown(new Error('')), 'Error');
    let called = false;
    const sneaky = { toString() { called = true; return 'x'; }, get message() { called = true; return 'y'; } };
    assert.equal(typeof describeThrown(sneaky), 'string');
    assert.equal(typeof describeThrown(new Proxy({}, { get() { called = true; }, getPrototypeOf() { called = true; return null; } })), 'string');
    assert.equal(called, false);
});

test('a runner may leave out unwrap', async t => {
    const { coder, asked, history } = codingAgent(t, [
        'await null; throw new Error("from the code");',
        'await null; log(bot, "fixed");',
    ]);
    coder._compileCode = () => ({ main: () => Promise.reject(new Error('from the code')) });
    const summary = await coder.generateCode(history);
    assert.equal(asked.length, 5, 'every try is reported back to the model');
    assert.match(lastSystemMessage(asked[1]), /Error: from the code/);
    assert.match(summary, /failed after 5 attempts/);
});
