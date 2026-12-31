// The usage limits on the MindServer page: shown beside what was used (src/agent/page/limits.js), and changed as any
// setting is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runAlone } from '../../src/agent/framework/index.js';
import pageControls from '../../src/agent/page/index.js';
import { answerPage, pageStateOf } from '../../src/agent/page/points.js';
import { UsageMeter } from '../../src/models/usage.js';
import { pageServer } from '../helpers/page_server.js';
import { panels, text } from '../helpers/panels.js';

test('the card is told the limits in force, which are the meter\'s', async () => {
    const usage = new UsageMeter({ usd_per_day: 1, usd_per_session: null });
    const agent = { name: 'Andy', bot: {}, prompter: { usage, profile: {} } };
    runAlone(pageControls, agent, { config: {} });
    assert.deepEqual(pageStateOf(agent).usage_limits, { usd_per_session: null, usd_per_day: 1, tokens_per_hour: null });
    usage.setBudget({ usd_per_day: 5 });
    assert.deepEqual(await answerPage(agent, 'usage_limits', {}), { result: { usd_per_session: null, usd_per_day: 5, tokens_per_hour: null } });
});

test('a limit set on the card is a change of settings like any other: handed to the bot, and kept where it will read it', async t => {
    const server = await pageServer(t);
    const page = await server.page();
    for (const [name, profile] of [['Andy', {}], ['Bea', { usage_budget: { usd_per_day: 1 } }]]) {
        const bot = await server.bot(name, { profile });
        const handed = [];
        let answer = { success: false, error: 'Invalid usage_budget.usd_per_day' };
        bot.on('apply-settings', (settings, changed, callback) => { handed.push(changed); callback(answer); });
        const note = { classList: { toggle() {} } };
        const { setLimits } = panels(['setLimits'], { LIMIT_FIELDS: [{ key: 'usd_per_day' }, { key: 'tokens_per_hour' }], socket: page, agentEl: () => note, askSetup() {} });
        const set = async value => {
            note.textContent = null;
            setLimits(name, { elements: { namedItem: key => ({ value: key === 'usd_per_day' ? value : '' }) } });
            while (note.textContent === null) await new Promise(resolve => setTimeout(resolve, 5));
            const { settings } = await page.ask('get-settings', name);
            return (name === 'Bea' ? settings.profile : settings).usage_budget?.usd_per_day ?? null;
        };
        assert.equal(await set('-1'), name === 'Bea' ? 1 : null, 'one that is turned down is not kept');
        assert.match(note.textContent, /Invalid usage_budget/);
        answer = { success: true };
        assert.equal(await set('3'), 3);
        assert.deepEqual(handed, [['usage_budget'], ['usage_budget']]);
        assert.match(note.textContent, /^Set/);
    }
});

test('what was used is shown beside its limit, and requests with no price are told of', () => {
    const scope = { LIMIT_FIELDS: [{ key: 'usd_per_day', label: 'Today', unit: '$', used: u => u.day_cost_usd }, { key: 'tokens_per_hour', label: 'Tokens', unit: '', used: u => u.tokens_last_hour }],
        amount: (value, unit) => `${unit}${value}` };
    const { usageHTML } = panels(['usageHTML'], scope);
    const html = usageHTML({ day_cost_usd: 0.9, tokens_last_hour: 5000, unpriced_calls: 2, roles: { task: { calls: 1, cost: 0.2 }, brain: { calls: 3, cost: 0.7 } } }, { usd_per_day: 1, tokens_per_hour: null });
    assert.match(text(html), /^Today \$0\.9 of \$1 Tokens 5000 brain: 3 requests, \$0\.7 · task: 1 request, \$0\.2 2 requests came with no price/);
    assert.match(html, /bar near"><i style="width:90%"/);
    assert.match(usageHTML({ day_cost_usd: 3 }, { usd_per_day: 0, tokens_per_hour: null }), /bar full"><i style="width:100%"/);
});
