// A model's request made while another request is running is metered on its own: only a model calling one of
// its own instrumented methods (sendVisionRequest -> sendRequest) counts once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { UsageMeter } from '../src/models/usage.js';

const usage = {usage: {input_tokens: 10, output_tokens: 5}};

test('another model asked during a request is metered and budget-checked', async () => {
    const meter = new UsageMeter({tokens_per_hour: 1000});
    const inner = {sendRequest: () => Promise.resolve(usage)};
    const outer = {sendRequest: async () => { await inner.sendRequest(); return usage; }};
    meter.instrument(inner);
    meter.instrument(outer);
    let checks = 0;
    const check = meter.assertAvailable.bind(meter);
    meter.assertAvailable = () => { checks++; check(); };
    await meter.run('conversation', () => outer.sendRequest());
    assert.equal(meter.calls, 2);
    assert.equal(checks, 2, 'the inner request checks the budget too');
});

test('a timer set during a request meters its own request later', async () => {
    const meter = new UsageMeter();
    const later = {sendRequest: () => Promise.resolve(usage)};
    let done;
    const fired = new Promise(resolve => { done = resolve; });
    const model = {sendRequest: () => {
        setTimeout(() => later.sendRequest().then(done), 5);
        return Promise.resolve(usage);
    }};
    meter.instrument(later);
    meter.instrument(model);
    await model.sendRequest();
    await fired;
    assert.equal(meter.calls, 2);
});

test('the same model asked again from a timer after its request ended is metered again', async () => {
    const meter = new UsageMeter();
    let done;
    const fired = new Promise(resolve => { done = resolve; });
    let first = true;
    const model = {sendRequest() {
        if (first) {
            first = false;
            setTimeout(() => this.sendRequest().then(done), 5);
        }
        return Promise.resolve(usage);
    }};
    meter.instrument(model);
    await model.sendRequest();
    await fired;
    assert.equal(meter.calls, 2);
});

test('another model metered at its client does not mark the outer request as metered', async () => {
    const meter = new UsageMeter();
    const inner = {send: () => Promise.resolve(usage)};
    const outer = {sendRequest: async () => { await inner.send(); return usage; }};
    meter.instrument(inner);
    meter.instrument(outer);
    await outer.sendRequest();
    assert.equal(meter.calls, 2);
});

test('a model whose client records the call is still metered once', async () => {
    const meter = new UsageMeter();
    const model = {
        send: () => Promise.resolve(usage),
        async sendRequest() { await this.send(); return 'text'; },
        async sendVisionRequest() { return await this.sendRequest(); },
    };
    meter.instrument(model);
    await meter.run('vision', () => model.sendVisionRequest());
    assert.equal(meter.calls, 1);
    assert.equal(meter.snapshot().roles.vision.input, 10);
});
