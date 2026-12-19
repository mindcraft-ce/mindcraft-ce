// The Firehose page asks the MindServer for a page of the log at a time. A saved session's log is read whole the
// first time it is asked for, which for a big log takes a while; and a filtered search reads only so far back per
// request, saying `partial` when it stopped short, so the page carries on from `next` by itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageText, pageFunctions } from './helpers/page_script.js';

const html = pageText('firehose.html');
// a number the page's script sets as a constant
const pageConstant = (name) => Number(html.match(new RegExp(`const ${name} = (\\d+);`))[1]);

const event = (n, from = 'andy', text = `line ${n}`) => ({ n, from, text, time: 0 });

// the page's load, with a MindServer stand-in that answers each request from `answer(options)`, later if asked
function firehosePage({ viewing = '', answer, hold = false } = {}) {
    const asked = [];
    const waiting = [];
    const reply = (callback, options, error = null) => {
        const res = answer(options);
        if (hold) waiting.push(() => callback(error, res)); else callback(error, res);
    };
    const scope = {
        viewing, events: [], next: 0, total: 0, senders: [], chosen: new Set(), text: '',
        loading: false, generation: 0, searching: false, stopped: false,
        PAGE: 200, SAVED_LOG_WAIT_MS: pageConstant('SAVED_LOG_WAIT_MS'),
        log: { innerHTML: '' },
        drawBar() {}, draw() {},
        socket: {
            emit(event, ...args) {
                const callback = args.at(-1);
                asked.push({ event, options: args.at(-2), timeout: null });
                reply((_err, res) => callback(res), args.at(-2));
            },
            timeout(ms) {
                return {
                    emit(event, ...args) {
                        const callback = args.at(-1);
                        asked.push({ event, options: args.at(-2), timeout: ms });
                        reply(callback, args.at(-2));
                    },
                };
            },
        },
    };
    const fns = pageFunctions(html, ['load', 'topNote'], scope);
    return { scope, asked, waiting, ...fns };
}

test('a saved log is given long enough to be read the first time, and the page says it is reading it', () => {
    const page = firehosePage({ viewing: 'old_run', hold: true, answer: () => ({ events: [event(0)], next: 0, total: 1, senders: ['andy'], partial: false }) });
    page.load(false);
    assert.equal(page.asked[0].event, 'get-saved-firehose');
    assert.ok(page.asked[0].timeout >= 60000, `waits ${page.asked[0].timeout} ms`);
    assert.match(page.topNote(), /reading the saved log/i);
    page.waiting.shift()();
    assert.equal(page.scope.events.length, 1);
});

// a log of `count` events where every `every`th one matches, answered as the MindServer answers a filtered
// search: back from `before`, at most `scan` events read per request, `partial` when it stopped short
function filteredLog(count, every, scan = 1000) {
    return (options) => {
        let end = options.before ?? count;
        const found = [];
        let read = 0;
        while (end > 0 && found.length < options.limit && read < scan) {
            end--; read++;
            if (end % every === 0) found.push(event(end, 'andy', `match ${end}`));
        }
        return { events: found.reverse(), next: end, total: count, senders: ['andy'], partial: found.length < options.limit && end > 0 };
    };
}

test('a filtered search that stopped short carries on by itself until the page is full', () => {
    const page = firehosePage({ answer: filteredLog(10000, 25) });
    page.scope.text = 'match';
    page.load(false);
    assert.equal(page.scope.events.length, 200, 'a full page, not the first short answer');
    assert.ok(page.asked.length > 1);
    // each request goes on from where the last stopped, and asks only for what the page still needs
    for (let i = 1; i < page.asked.length; i++) assert.ok(page.asked[i].options.before < (page.asked[i - 1].options.before ?? Infinity));
    assert.equal(page.scope.loading, false);
    assert.equal(page.scope.searching, false);
});

test('a search with few matches carries on to the start of the log, and then says so', () => {
    const page = firehosePage({ answer: filteredLog(5000, 2500) });
    page.scope.text = 'match';
    page.load(false);
    assert.deepEqual(page.scope.events.map(e => e.n), [0, 2500]);
    assert.equal(page.scope.next, 0);
    assert.match(page.topNote(), /start of the log/);
});

test('while it searches the page says so and can be stopped, and a stopped search can be taken up again', () => {
    const page = firehosePage({ answer: filteredLog(10000, 5000), hold: true });
    page.scope.text = 'match';
    page.load(false);
    page.waiting.shift()();
    assert.equal(page.scope.searching, true);
    assert.match(page.topNote(), /Searching/);
    assert.match(page.topNote(), /id="stopSearch"/);

    page.scope.stopped = true; // the Stop button
    page.waiting.shift()();
    assert.equal(page.waiting.length, 0, 'no request after the stop');
    assert.equal(page.scope.loading, false);
    assert.ok(page.scope.next > 0);
    assert.match(page.topNote(), /stopped/i);
    assert.match(page.topNote(), /id="older"/);

    page.scope.stopped = false; // Search further
    page.load(true);
    assert.equal(page.asked.at(-1).options.before, page.scope.next);
});
