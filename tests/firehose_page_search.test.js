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
