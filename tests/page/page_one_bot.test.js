// One bot's page (src/mindcraft/public/bot_page.js): the MindServer page with a single bot on it, at a link of its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageFunctions, pageText } from '../helpers/page_script.js';

const script = pageText('bot_page.js');

test('a bot\'s link says which bot, whatever its name, and any other link says none', () => {
    const { botLink, botInLink } = pageFunctions(script, ['botLink', 'botInLink'], {});
    for (const name of ['Andy', 'a b', 'x&bot=y', '"><i>', 'Zoë', '100%']) assert.equal(botInLink(botLink(name)), name);
    for (const hash of ['', '#', '#top', '#bot=', '#bot=%']) assert.equal(botInLink(hash), null, hash);
    assert.doesNotMatch(botLink('"><i>'), /["<>]/, 'it can stand in an attribute');
});

/** The page's script with stand-ins for its sections: what is open, by `<section>` of the one bot, Andy. */
function onPage(open, { agents = ['Andy', 'Bea'], card = {}, filter = '' } = {}) {
    const scope = {
        pageBot: null, openedHere: null, areOpen: false, currentAgents: agents.map(name => ({ name })), byId: () => ({ value: filter }),
        SECTIONS: Object.keys(open).map(key => ({ isOpen: () => open[key], toggle: () => { open[key] = !open[key]; } })),
        cardOf: () => scope.card, card,
        drawBotBar() {}, layoutColumns() {}, window: { scrollTo() {} }, location: { hash: '' },
    };
    const made = pageFunctions(script, ['botLink', 'botInLink', 'openSections', 'closeSections', 'showBot', 'followLink'], scope);
    const { shownAgents } = pageFunctions(pageText('index.html'), ['shownAgents'], scope);
    return { ...made, scope, shown: () => shownAgents().map(agent => agent.name), go: name => { scope.location.hash = name ? made.botLink(name) : ''; made.followLink(); } };
}

test('on a bot\'s page only that bot is shown, and on the page of all of them each is', () => {
    const { go, shown } = onPage({});
    assert.deepEqual(shown(), ['Andy', 'Bea']);
    go('Andy');
    assert.deepEqual(shown(), ['Andy']);
    go(null);
    assert.deepEqual(shown(), ['Andy', 'Bea']);
});

test('a filter left on the page of all bots does not hide a bot from its own', () => {
    const { go, shown } = onPage({}, { filter: 'bea' });
    assert.deepEqual(shown(), ['Bea']);
    go('Andy');
    assert.deepEqual(shown(), ['Andy']);
});

test('its sections are open there, and on the way back are as they were', () => {
    const open = { goals: false, log: true, inventory: false };
    const { go } = onPage(open);
    go('Andy');
    assert.deepEqual(open, { goals: true, log: true, inventory: true });
    open.goals = false; // folded by hand
    go(null);
    assert.deepEqual(open, { goals: false, log: true, inventory: false });
});

test('a link opened before the bots are known shows the bot once they are', () => {
    const open = { goals: false };
    const { go, scope, openSections } = onPage(open, { agents: [], card: null });
    go('Andy');
    assert.equal(open.goals, false, 'there is no card to open yet');
    scope.card = {};
    openSections();
    openSections();
    assert.equal(open.goals, true, 'opened once, not closed by the second time');
});

test('a bot whose card went and came back has its sections open again, and they are folded when its page is left', () => {
    const open = { goals: false, inventory: false, log: true };
    const { go, scope, openSections } = onPage(open);
    go('Andy');
    scope.card = null; // a session is being loaded
    open.inventory = false; // what the page forgets with a card
    openSections();
    scope.card = {};
    openSections();
    assert.deepEqual(open, { goals: true, inventory: true, log: true });
    go(null);
    assert.deepEqual(open, { goals: false, inventory: false, log: true });
});

test('a section folded by hand stays folded as the bots\' states come in', () => {
    const open = { goals: true, log: true };
    const { go, openSections } = onPage(open);
    go('Andy');
    open.log = false;
    openSections();
    assert.equal(open.log, false);
});
