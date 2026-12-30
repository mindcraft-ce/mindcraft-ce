// A request that was cancelled or failed gives no usage. It is charged like the dearest finished request of its
// model, and never stops the budget from being kept: only a model whose replies carry no price or no counts does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { UsageMeter } from '../src/models/usage.js';
import { GPT } from '../src/models/gpt.js';
import { Mistral } from '../src/models/mistral.js';

test.before(() => { for (const key of ['OPENAI_API_KEY', 'MISTRAL_API_KEY']) process.env[key] ??= 'test-key-not-used'; });

const reply = (cost, input = 10, output = 5) => ({ usage: { input_tokens: input, output_tokens: output, ...(cost == null ? {} : { cost }) } });
const cancelled = () => new Error('Request cancelled');
const refused = (status, more = {}) => Object.assign(new Error(`HTTP ${status}`), { status, ...more });

/** A model that answers each request with the next thing in line: a reply, or an error to throw. */
function model(meter, line, pricing = null) {
    const provider = { sendRequest() {
        const next = line.shift();
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    } };
    return meter.instrument(provider, pricing);
}
const failing = async request => { await assert.rejects(request, error => !String(error.code).startsWith('budget_')); };

function usageFile(t) {
    const dir = mkdtempSync(path.join(tmpdir(), 'usage-unfinished-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return path.join(dir, 'usage.json');
}

test('a cancelled request is charged like the dearest finished one, and the next goes out', async () => {
    const meter = new UsageMeter({ usd_per_session: 1, usd_per_day: 1 });
    const provider = model(meter, [reply(0.1), reply(0.2), cancelled(), reply(0.1)]);
    await provider.sendRequest();
    await provider.sendRequest();
    await failing(provider.sendRequest());
    await provider.sendRequest();
    assert.equal(meter.sessionCost.toFixed(2), '0.60');
    assert.equal(meter.dayCost.toFixed(2), '0.60');
    assert.equal(meter.snapshot().unpriced_calls, 0);
});

test('a request cancelled before any has finished is charged once one has', async () => {
    const meter = new UsageMeter({ usd_per_session: 1 });
    const provider = model(meter, [cancelled(), reply(0.25)]);
    await failing(provider.sendRequest());
    assert.equal(meter.sessionCost, 0);
    await provider.sendRequest();
    assert.equal(meter.sessionCost, 0.5);
});

test('configured rates price it the same way', async () => {
    const meter = new UsageMeter({ usd_per_session: 100 });
    const provider = model(meter, [reply(null, 1000000, 500000), cancelled()], { input_per_million: 1, output_per_million: 2 });
    await provider.sendRequest();
    await failing(provider.sendRequest());
    assert.equal(meter.sessionCost, 4);
});

test('requests given up on count against a budget: they can use it up', async () => {
    const meter = new UsageMeter({ usd_per_session: 0.3 });
    const provider = model(meter, [reply(0.15), cancelled(), reply(0.1)]);
    await provider.sendRequest();
    await failing(provider.sendRequest());
    await assert.rejects(provider.sendRequest(), { code: 'budget_exhausted' });
});

test('a request the provider turned away ran no model, so it costs nothing', async () => {
    const meter = new UsageMeter({ usd_per_session: 1, tokens_per_hour: 100 });
    const provider = model(meter, [reply(0.1), refused(429), refused(400), reply(0.1)]);
    await provider.sendRequest();
    await failing(provider.sendRequest());
    await failing(provider.sendRequest());
    await provider.sendRequest();
    assert.equal(meter.sessionCost, 0.2);
    assert.equal(meter.snapshot().tokens_last_hour, 30);
    assert.equal(meter.snapshot().calls, 4);
});

test('a request that never reached the provider costs nothing: with the network down a budget stays as it is', async () => {
    const meter = new UsageMeter({ usd_per_session: 1, tokens_per_hour: 1000 });
    const offline = code => Object.assign(new Error('Connection error.'), { cause: Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(`connect ${code}`), { code }) }) });
    const provider = model(meter, [reply(0.1), offline('ENOTFOUND'), offline('ECONNREFUSED'), offline('ECONNRESET'), reply(0.1)]);
    await provider.sendRequest();
    await failing(provider.sendRequest());
    await failing(provider.sendRequest());
    assert.equal(meter.sessionCost, 0.1);
    await failing(provider.sendRequest());
    assert.equal(meter.sessionCost, 0.2, 'a connection lost partway may have been paid for');
    await provider.sendRequest();
});

test('a tool call a host could not read was written by the model, so it is not free', async () => {
    const meter = new UsageMeter({ usd_per_session: 1 });
    const provider = model(meter, [reply(0.1), refused(400, { error: { error: { code: 'tool_use_failed' } } })]);
    await provider.sendRequest();
    await failing(provider.sendRequest());
    assert.equal(meter.sessionCost, 0.2);
});

test('an answer that is only an error counts as a failed request, not as a reply without a price', async () => {
    const meter = new UsageMeter({ usd_per_session: 1, tokens_per_hour: 100 });
    const provider = model(meter, [reply(0.1), { error: { code: 429, message: 'Rate limited upstream' } },
        { choices: [{ finish_reason: 'error', error: { code: 502, message: 'The host went away' }, message: { content: '' } }] }]);
    await provider.sendRequest();
    await provider.sendRequest();
    assert.equal(meter.sessionCost, 0.1);
    await provider.sendRequest();
    assert.equal(meter.sessionCost, 0.2);
    assert.doesNotThrow(() => meter.assertAvailable());
});

test('tokens are estimated the same way, for a cancelled request and for a reply that left them out', async () => {
    const meter = new UsageMeter({ tokens_per_hour: 100 });
    const provider = model(meter, [reply(null, 20, 10), cancelled(), { text: 'no counts' }, reply(null, 20, 10)]);
    await provider.sendRequest();
    await failing(provider.sendRequest());
    await provider.sendRequest();
    assert.equal(meter.snapshot().tokens_last_hour, 90);
    await provider.sendRequest();
    await assert.rejects(provider.sendRequest(), { code: 'budget_exhausted' });
});

test('one model\'s prices say nothing of another\'s: a finished reply with no price still stops a USD budget', async () => {
    const meter = new UsageMeter({ usd_per_session: 1 });
    await model(meter, [reply(0.1)]).sendRequest();
    const unpriced = model(meter, [cancelled(), reply(null), reply(null)]);
    await failing(unpriced.sendRequest());
    await unpriced.sendRequest();
    await assert.rejects(unpriced.sendRequest(), { code: 'budget_unpriced' });
});

test('a finished reply without a price is estimated once its model is known to give one', async () => {
    const meter = new UsageMeter({ usd_per_day: 1 });
    const provider = model(meter, [reply(0.2), reply(null), reply(0.1)]);
    await provider.sendRequest();
    await provider.sendRequest();
    await provider.sendRequest();
    assert.equal(meter.dayCost, 0.5);
});

test('with no limit set, nothing waits for a price that may never come', async () => {
    const meter = new UsageMeter();
    const provider = model(meter, [reply(null), reply(null), cancelled()]);
    await provider.sendRequest();
    await provider.sendRequest();
    await failing(provider.sendRequest());
    assert.deepEqual([...meter.rates.values()].map(rates => rates.open.length), [0]);
    assert.equal(meter.snapshot().unpriced_calls, 2);
});

test('a budget that a cancelled request could not lock is not locked after a restart either', async t => {
    const file = usageFile(t), limits = { usd_per_day: 1, tokens_per_hour: 100 };
    await failing(model(new UsageMeter(limits, { file }), [cancelled()]).sendRequest());
    assert.doesNotThrow(() => new UsageMeter(limits, { file }).assertAvailable());
});

test('a day\'s limit set at a restart is held up by a model that gave no price, not by one reply that left it out', async t => {
    const file = usageFile(t);
    await model(new UsageMeter({}, { file }), [reply(null)]).sendRequest();
    assert.throws(() => new UsageMeter({ usd_per_day: 5 }, { file }).assertAvailable(), { code: 'budget_unpriced' });
    const settled = usageFile(t), provider = model(new UsageMeter({}, { file: settled }), [reply(null), reply(0.1)]);
    await provider.sendRequest();
    await provider.sendRequest();
    assert.doesNotThrow(() => new UsageMeter({ usd_per_day: 5 }, { file: settled }).assertAvailable());
});

test('a day\'s replies without a price are forgotten with the day', async () => {
    let now = new Date(2026, 0, 1, 12).getTime();
    const meter = new UsageMeter({ usd_per_day: 5 }, { now: () => now });
    const provider = model(meter, [reply(null), reply(0.1)]);
    await provider.sendRequest();
    await assert.rejects(provider.sendRequest(), { code: 'budget_unpriced' });
    now += 86400000;
    await provider.sendRequest();
    assert.doesNotThrow(() => meter.assertAvailable());
});

test('OpenAI\'s and Mistral\'s text requests give their counts, so a limit does not stop after the first', async t => {
    t.mock.method(console, 'log', () => {});
    const meter = new UsageMeter({ usd_per_session: 1, tokens_per_hour: 1000 }), rates = { input_per_million: 1, output_per_million: 1 };
    const gpt = new GPT('gpt-test');
    gpt.openai = { responses: { create: () => Promise.resolve({ output_text: 'hi', usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 40 }, output_tokens: 7 } }) } };
    assert.equal(await meter.run('summary', () => meter.instrument(gpt, rates).sendRequest([{ role: 'user', content: 'hi' }], 'System.')), 'hi');
    const mistral = new Mistral('mistral-test');
    mistral.client.chat.complete = () => Promise.resolve({ choices: [{ message: { content: 'hello' } }], usage: { promptTokens: 30, completionTokens: 3, totalTokens: 33 } });
    assert.equal(await meter.run('conversation', () => meter.instrument(mistral, rates).sendRequest([{ role: 'user', content: 'hi' }], 'System.')), 'hello');
    const { roles, calls, unmetered_calls, unpriced_calls } = meter.snapshot();
    assert.deepEqual([roles.summary.input, roles.summary.cached, roles.summary.output, roles.conversation.input, roles.conversation.output], [100, 40, 7, 30, 3]);
    assert.deepEqual([calls, unmetered_calls, unpriced_calls], [2, 0, 0]);
    assert.doesNotThrow(() => meter.assertAvailable());
});
