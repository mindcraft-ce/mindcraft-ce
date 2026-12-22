import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'fs';
import path from 'path';
import { addInterruptChecks, Coder } from '../src/agent/coder.js';
import { CHECKED_BOT } from '../src/agent/loop_guard.js';

const template = readFileSync(new URL('../bots/execTemplate.js', import.meta.url), 'utf8');

// runs generated code the way the coder does, minus the sandbox
async function run(code, bot = {}) {
    bot.output = '';
    bot.interrupt_code = bot.interrupt_code ?? false;
    const log = (bot, message) => { bot.output += message + '\n'; };
    const src = addInterruptChecks(template.replace('/* CODE HERE */', code));
    const main = new Function('log', CHECKED_BOT, `return ${src}`)(log, bot);
    await main(bot);
    return bot;
}

test('if/else keeps its meaning', async () => {
    const bot = await run(`
        let ok = 0;
        const bad = [];
        for (const n of [1, 2, 3]) {
            if (n > 0) ok++;
            else bad.push(n);
        }
        log(bot, ok + ' ok, ' + bad.length + ' bad');
    `);
    assert.match(bot.output, /3 ok, 0 bad/);
});

test('else if chains keep their meaning', async () => {
    const bot = await run(`
        const seen = [];
        for (const n of [1, 2, 3]) {
            if (n === 1) seen.push('one');
            else if (n === 2) seen.push('two');
            else seen.push('other');
        }
        log(bot, seen.join(','));
    `);
    assert.match(bot.output, /one,two,other/);
});

test('multiline strings are left alone', async () => {
    const bot = await run('const text = `first;\nsecond;\nthird`;\nlog(bot, text);\n');
    assert.match(bot.output, /first;\nsecond;\nthird/);
});

test('code without semicolons still runs', async () => {
    const bot = await run(`
        let total = 0
        for (let i = 0; i < 3; i++) total += i
        log(bot, 'total ' + total)
    `);
    assert.match(bot.output, /total 3/);
});

test('callbacks and loop headers split over lines still run', async () => {
    const bot = await run(`
        const doubled = [1, 2, 3].map(n => {
            const d = n * 2;
            return d;
        });
        let count = 0;
        for (let i = 0;
             i < doubled.length;
             i++) {
            count += doubled[i];
        }
        log(bot, 'count ' + count);
    `);
    assert.match(bot.output, /count 12/);
});

test('an interrupt stops a loop with a block body', async () => {
    const bot = { ticks: 0 };
    await run(`
        while (true) {
            bot.ticks++;
            if (bot.ticks === 5) bot.interrupt_code = true;
        }
    `, bot);
    assert.equal(bot.ticks, 5);
    assert.match(bot.output, /Code interrupted/);
});

test('an interrupt stops a loop with a single statement body', async () => {
    const bot = { ticks: 0 };
    const tick = 'bot.ticks++ === 4 ? bot.interrupt_code = true : null';
    await run(`for (;;) ${tick};`, bot);
    assert.equal(bot.ticks, 5);
});

test('an interrupt stops straight line code between statements', async () => {
    const bot = { steps: [] };
    await run(`
        bot.steps.push(1);
        bot.interrupt_code = true;
        bot.steps.push(2);
    `, bot);
    assert.deepEqual(bot.steps, [1]);
});

test('class static blocks compile and still stop', async () => {
    const bot = { steps: [] };
    await assert.rejects(run(`
        class Probe {
            static {
                bot.steps.push(1);
                bot.interrupt_code = true;
                bot.steps.push(2);
            }
        }
        void Probe;
    `, bot), /Code interrupted/);
    assert.deepEqual(bot.steps, [1]);
    assert.match(bot.output, /Code interrupted/);
});

test('an interrupt stops switch case statements and fallthrough', async () => {
    const bot = { steps: [] };
    await run(`
        switch (1) {
            case 1:
                bot.steps.push(1);
                bot.interrupt_code = true;
                bot.steps.push(2);
            case 2:
                bot.steps.push(3);
        }
    `, bot);
    assert.deepEqual(bot.steps, [1]);
});

test('code that does not parse throws a SyntaxError', () => {
    assert.throws(() => addInterruptChecks(template.replace('/* CODE HERE */', 'let x = ;')), SyntaxError);
});

test('coder stops waiting for the model when interrupted and waits out its abandoned answer', async () => {
    const name = `.tmp_coder_abandon_${process.pid}`;
    // The model answers its first request when the test says so, not after a set time: nothing here is measured
    // by the clock, which a busy machine would fail.
    let answer_first;
    const first_answer = new Promise(resolve => { answer_first = resolve; });
    try {
        let asked = 0;
        let in_flight = false;
        let first_asked;
        const asked_once = new Promise(resolve => { first_asked = resolve; });
        const bot = {
            output: '', interrupt_code: false,
            modes: { pause() {} },
        };
        const agent = {
            name,
            bot,
            prompter: {
                skill_libary: { getAllSkillDocs: () => [] },
                promptCoding: async () => {
                    asked++;
                    if (in_flight) return '```//no response```';
                    in_flight = true;
                    const n = asked;
                    first_asked();
                    try {
                        if (n === 1) await first_answer;
                        return '```\nawait null; log(bot, "written ' + n + ' " + typeof goals + " " + typeof require("vec3").Vec3);\n```';
                    } finally {
                        in_flight = false;
                    }
                },
            },
            actions: { getBotOutputSummary() { const output = bot.output; bot.output = ''; return output; } },
        };
        const coder = new Coder(agent);
        const history = { getHistory: () => [] };

        const first = coder.generateCode(history);
        await asked_once;
        bot.interrupt_code = true;
        // The model has not answered yet, so this returns only if generateCode stopped waiting for it.
        const gave_up = await Promise.race([first, new Promise(resolve => setTimeout(resolve, 30_000, 'still waiting').unref())]);
        assert.equal(gave_up, null, 'generateCode kept waiting for the coding model after interrupt');

        // The model is still busy with the abandoned request. The next ask waits for it instead of getting no response.
        bot.interrupt_code = false;
        const second = coder.generateCode(history);
        await new Promise(resolve => setTimeout(resolve, 300));
        assert.equal(asked, 1, 'the model is not asked again while it is still busy');
        answer_first();
        const summary = await second;
        assert.equal(asked, 2);
        assert.match(summary, /written 2 object function/);
    } finally {
        answer_first(); // a failed test leaves nothing waiting for it
        rmSync(path.join(process.cwd(), 'bots', name), { recursive: true, force: true });
    }
});
