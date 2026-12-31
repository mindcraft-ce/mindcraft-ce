// One bot's page: the MindServer page (index.html) with a single bot on it, laid out over the whole window
// (bot_page.css). It is the bot's own card with its sections open, so whatever a card shows and does is here too.
//
// It has a link of its own, `#bot=<name>`, so it can be kept, opened in a second window, and left with the browser's
// Back. Like panels.js this is a plain script loaded before the page's own, whose helpers it uses. The page shows only
// the card of `pageBot` while there is one, and calls `startBotPage` once, when its own script has run.
/* global esc, byId, agentsEl, currentAgents, layoutColumns, socket, PANELS, isPanelOpen, togglePanel, inventoryOpen, toggleInventory,
   historyOpen, toggleHistory, minimized */

let pageBot = null;    // the bot whose page this is, or null on the page of all of them
let openedHere = null; // the sections its page opened, to be folded again when it is left
let areOpen = false;   // whether they were opened on the card that is there

const cardOf = name => agentsEl.querySelector(`[data-agent="${CSS.escape(name)}"]`);

/** What is open on a bot's page. A card that is minimized counts as one more section, opened here alone and not in what the browser keeps. */
const SECTIONS = [
    { isOpen: n => !minimized[n], toggle: n => { if (minimized[n]) delete minimized[n]; else minimized[n] = true; cardOf(n)?.classList.toggle('min', !!minimized[n]); } },
    { isOpen: n => !!inventoryOpen[n], toggle: n => toggleInventory(n) },
    { isOpen: n => !!historyOpen[n], toggle: n => toggleHistory(n) },
    ...Object.keys(PANELS).map(key => ({ isOpen: n => isPanelOpen(n, key), toggle: n => togglePanel(n, key) })),
];

/** The link to a bot's page. */
function botLink(name) { return `#bot=${encodeURIComponent(name)}`; }

/** The bot a link is to, or null. */
function botInLink(hash) {
    const name = hash.match(/^#bot=(.+)$/)?.[1];
    if (!name) return null;
    try { return decodeURIComponent(name); } catch { return null; }
}

/** Opens the sections of the page's bot that are folded, once for its card: that may come later than its page, or go and come back. */
function openSections() {
    if (pageBot === null) return;
    if (!cardOf(pageBot)) { areOpen = false; return; }
    if (areOpen) return;
    areOpen = true;
    const folded = SECTIONS.filter(section => !section.isOpen(pageBot));
    openedHere = [...new Set([...(openedHere ?? []), ...folded])];
    for (const section of folded) section.toggle(pageBot);
}

function closeSections() {
    for (const section of openedHere ?? []) if (section.isOpen(pageBot)) section.toggle(pageBot);
    openedHere = null;
    areOpen = false;
}

function showBot(name) {
    if (name === pageBot) return;
    if (pageBot !== null) closeSections();
    pageBot = name;
    openSections();
    drawBotBar();
    layoutColumns();
    window.scrollTo(0, 0);
}

function followLink() { showBot(botInLink(location.hash)); }

/** The row over a bot's page: the way back, and the other bots. */
function drawBotBar() {
    document.body.classList.toggle('one-bot', pageBot !== null);
    document.title = pageBot === null ? 'Mindcraft CE' : `${pageBot} · Mindcraft CE`;
    const known = currentAgents.some(agent => agent.name === pageBot);
    const html = pageBot === null ? '' : `<a class="nav-link" href="#">← All bots</a>
        ${currentAgents.map(({ name }) => `<a class="nav-link ${name === pageBot ? 'here' : ''}" href="${esc(botLink(name))}">${esc(name)}</a>`).join('')}
        ${known ? '' : `<span class="warn">There is no bot named ${esc(pageBot)} here.</span>`}`;
    const bar = byId('botBar');
    if (bar.dataset.html !== html) { bar.dataset.html = html; bar.innerHTML = html; }
}

/** Called by the page once its own script has run. */
function startBotPage() {
    window.addEventListener('hashchange', followLink);
    // bots come and go, and the link may have been opened before any was known
    socket.on('agents-status', () => { openSections(); drawBotBar(); });
    followLink();
}
