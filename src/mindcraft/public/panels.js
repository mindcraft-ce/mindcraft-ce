// More sections for an agent's card on the MindServer page (index.html): its goals, and what it does as it happens.
//
// This is a plain script, loaded before the page's own, and it uses the page's helpers (`esc`, `agentEl`,
// `toggleIcon`) and its socket. The page calls two functions of it: `panelSections`, for the sections' places on a
// card as it is drawn, and `startPanels`, once, when its own script has run. From then on each section fills itself
// in from what the MindServer sends.
/* global esc, pretty, agentEl, toggleIcon, socket, mapBox, loadMap, startMaps, startRoutes, startSetup, askSetup */

// Which sections are open, by section and agent. A card that is drawn again keeps them.
const panelOpen = Object.create(null);
const isPanelOpen = (n, key) => panelOpen[key]?.[n] === true;

/** The sections, in the order they are on a card: what each holds at first (`html`), and what opening it does (`open`). */
const PANELS = {
    goals: { title: 'Goals', icon: 'target' },
    map: { title: 'Map', icon: 'filled_map', html: n => mapBox(n), open: n => loadMap(n) },
    usage: { title: 'Usage', icon: 'gold_nugget', html: n => usageBox(n) },
    log: { title: 'Activity', icon: 'clock', html: n => logBox(n), open: n => loadLog(n) },
};

/** One section of a card, folded unless it was opened: its title, a few words beside it, and what is in it. */
function panelSection(n, key) {
    const { title, icon, html } = PANELS[key];
    const q = esc(JSON.stringify(n));
    const open = isPanelOpen(n, key);
    return `<div class="section">
        <button class="inv-toggle" aria-expanded="${open}" data-part="${key}Toggle" onclick='togglePanel(${q}, "${key}")'>
            <span class="chev">▸</span> ${toggleIcon(icon, n)} ${title} <span class="meta" data-part="${key}Meta"></span>
        </button>
        <div class="panel" data-part="${key}" ${open ? '' : 'hidden'}>${html?.(n) ?? '<span class="none">loading…</span>'}</div>
    </div>`;
}

/** This file's sections of an agent's card. */
function panelSections(agent) {
    return `<div class="held" data-part="held" hidden></div>` + Object.keys(PANELS).map(key => panelSection(agent.name, key)).join('');
}

function togglePanel(n, key) {
    const open = !isPanelOpen(n, key);
    (panelOpen[key] ??= Object.create(null))[n] = open;
    const box = agentEl(n, key);
    if (box) box.hidden = !open;
    agentEl(n, `${key}Toggle`)?.setAttribute('aria-expanded', String(open));
    if (open) PANELS[key].open?.(n);
}

/** Puts a section's contents in place, only when they changed, so that what is under the pointer stays there. */
function fillPanel(n, key, html, meta = null) {
    const box = agentEl(n, key);
    if (box && box.dataset.html !== html) { box.dataset.html = html; box.innerHTML = html; }
    const beside = agentEl(n, `${key}Meta`);
    if (beside && meta !== null) beside.textContent = beside.title = meta;
}

// ---- goals ----
// An agent's goals as its state has them. Every goal has a name and a status; the rest is shown when it is there.

/** A line of a goal's log: words, or words with the time they were written. */
function goalNote(entry) {
    if (typeof entry === 'string') return entry;
    const text = entry?.text ?? entry?.note ?? entry?.message ?? '';
    const at = entry?.at ?? entry?.ts ?? null;
    return `${Number.isFinite(at) ? `${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} ` : ''}${text}`;
}

/** One goal: what it is, how it stands, how far it has come, its steps, what it waits for and its last notes. */
function goalHTML(goal, counts) {
    const status = String(goal.status || 'active');
    const target = goal.target?.item && goal.target.count > 0 ? goal.target : null;
    const done = status === 'completed';
    const held = target ? (done ? target.count : Math.min(target.count, counts?.[target.item] ?? 0)) : 0;
    const steps = (Array.isArray(goal.check_list) ? goal.check_list : []).filter(step => step?.description);
    const waiting = !goal.waiting_for || done ? '' : typeof goal.waiting_for === 'object'
        ? goal.waiting_for.text ?? goal.waiting_for.what ?? goal.waiting_for.reason ?? JSON.stringify(goal.waiting_for) : String(goal.waiting_for);
    const log = (Array.isArray(goal.log) ? goal.log : []).slice(-3).map(goalNote).filter(Boolean);
    return `<div class="goal ${esc(status)}">
        <div class="goal-head"><span class="goal-name">${esc(goal.name)}</span><span class="goal-status ${esc(status)}">${esc(pretty(status))}</span>
            ${target ? `<span class="goal-count">${held} / ${target.count} ${esc(pretty(target.item))}</span>`
        : steps.length ? `<span class="goal-count">${steps.filter(step => step.completed).length} / ${steps.length} steps</span>` : ''}</div>
        ${target && !done ? `<div class="bar"><i style="width:${Math.round(100 * held / target.count)}%"></i></div>` : ''}
        ${goal.goal_description && !done ? `<div class="goal-about">${esc(goal.goal_description)}</div>` : ''}
        ${waiting ? `<div class="goal-waiting">waiting for ${esc(waiting)}</div>` : ''}
        ${steps.length && !done ? `<ul>${steps.map(step => `<li class="${step.completed ? 'done' : ''}">${esc(step.description)}</li>`).join('')}</ul>` : ''}
        ${log.length && !done ? `<div class="goal-log">${log.map(esc).join('<br>')}</div>` : ''}
    </div>`;
}

/** All of an agent's goals: the ones under way first, the most important on top, and the last few it finished. */
function goalsHTML(goals, counts) {
    const open = goals.filter(goal => goal.status !== 'completed').sort((a, b) => (b.priority ?? 1) - (a.priority ?? 1));
    const done = goals.filter(goal => goal.status === 'completed').slice(-5).reverse();
    return [...open, ...done].map(goal => goalHTML(goal, counts)).join('') || '<span class="none">no goals</span>';
}

function drawGoals(n, state) {
    const system = state.agentSystem || {};
    // the goal a player set with !goal is one more, with no name of its own
    const own = system.self_prompt ? [{ name: system.self_prompt.prompt, status: system.self_prompt.state, priority: Infinity }] : [];
    const goals = [...own, ...(system.goals || [])].filter(goal => goal?.name);
    const active = goals.filter(goal => goal.status !== 'completed').length;
    fillPanel(n, 'goals', goalsHTML(goals, state.inventory?.counts), goals.length ? `${active} active${goals.length > active ? ` · ${goals.length - active} done` : ''}` : 'none');
}

// ---- usage ----
// What the bot's models have cost, today and since it started, beside the limits there are, which can be changed here.

const LIMIT_FIELDS = [
    { key: 'usd_per_day', label: 'Today', limit: 'Per day', unit: '$', used: usage => usage.day_cost_usd },
    { key: 'usd_per_session', label: 'This run', limit: 'Per run', unit: '$', used: usage => usage.session_cost_usd },
    { key: 'tokens_per_hour', label: 'Tokens, last hour', limit: 'Tokens per hour', unit: '', used: usage => usage.tokens_last_hour },
];
const amount = (value, unit) => unit ? `${unit}${(value ?? 0).toFixed(value > 0 && value < 1 ? 4 : 2)}` : Math.round(value ?? 0).toLocaleString();

const usageBox = (n) => `<div data-part="usageNow"><span class="none">loading…</span></div>
    <form class="limits" onsubmit='event.preventDefault(); setLimits(${esc(JSON.stringify(n))}, this)'>
        ${LIMIT_FIELDS.map(f => `<label>${f.limit}, at most <input type="number" name="${f.key}" min="0" step="any" placeholder="no limit"></label>`).join('')}
        <button>Set limits</button><span class="limits-note" data-part="limitsNote"></span>
    </form>`;

function usageHTML(usage, limits) {
    const rows = LIMIT_FIELDS.map(({ key, label, unit, used }) => {
        const now = used(usage) ?? 0, limit = limits?.[key] ?? null;
        const part = limit === null ? null : limit > 0 ? Math.min(100, Math.round(100 * now / limit)) : 100;
        return `<div class="usage-row"><span>${label}</span><span class="usage-amount">${amount(now, unit)}${limit === null ? '' : ` of ${unit}${limit.toLocaleString()}`}</span></div>`
            + (part === null ? '' : `<div class="bar ${part >= 100 ? 'full' : part >= 80 ? 'near' : ''}"><i style="width:${part}%"></i></div>`);
    });
    const roles = Object.entries(usage.roles || {}).sort((a, b) => (b[1].cost ?? 0) - (a[1].cost ?? 0) || b[1].calls - a[1].calls)
        .map(([role, sums]) => `${esc(role)}: ${sums.calls} request${sums.calls === 1 ? '' : 's'}${sums.cost ? `, ${amount(sums.cost, '$')}` : ''}`);
    const unpriced = usage.unpriced_calls ? `<p class="warn">${usage.unpriced_calls} request${usage.unpriced_calls === 1 ? '' : 's'} came with no price, so the cost is too low, and a limit in USD stops the bot. Set model_pricing, or limit tokens instead.</p>` : '';
    return rows.join('') + (roles.length ? `<div class="usage-roles">${roles.join(' · ')}</div>` : '') + unpriced;
}

function drawUsage(n, state) {
    const usage = state.agentSystem?.usage, limits = state.answers?.usage_limits ?? null;
    const box = agentEl(n, 'usageNow'), beside = agentEl(n, 'usageMeta');
    if (!box || !usage) return;
    const html = usageHTML(usage, limits);
    if (box.dataset.html !== html) { box.dataset.html = html; box.innerHTML = html; }
    if (beside) beside.textContent = `${amount(usage.day_cost_usd, '$')} today · ${amount(usage.session_cost_usd, '$')} this run`;
    // a field holds the limit in force until it is edited, and again once it is set
    const form = box.nextElementSibling;
    form.hidden = !limits;
    for (const { key } of limits ? LIMIT_FIELDS : []) {
        const input = form.elements.namedItem(key), value = limits[key] === null ? '' : String(limits[key]);
        if (input.value === (input.dataset.set ?? '') && document.activeElement !== input) input.value = value;
        input.dataset.set = value;
    }
}

/** Sets the limits, which are the setting `usage_budget`: in the bot's profile when that has them, which comes first. */
function setLimits(n, form) {
    const usage_budget = Object.fromEntries(LIMIT_FIELDS.map(({ key }) => [key, form.elements.namedItem(key).value.trim() === '' ? null : Number(form.elements.namedItem(key).value)]));
    const told = res => {
        const note = agentEl(n, 'limitsNote');
        if (note) { note.textContent = res?.error || 'Set, from the next request on.'; note.classList.toggle('error', !!res?.error); }
        if (!res?.error) askSetup();
    };
    socket.emit('get-settings', n, res => {
        if (!res?.settings) return told({ error: res?.error || 'No answer.' });
        const settings = { ...res.settings, ...res.entered }; // sent back as they were set
        if (Object.hasOwn(settings.profile, 'usage_budget')) settings.profile = { ...settings.profile, usage_budget };
        else settings.usage_budget = usage_budget;
        socket.emit('set-agent-settings', n, settings, { restart: false }, told);
    });
}

// ---- activity ----
// The bot's live log, line by line as it comes (src/agent/live_log/), and the end of what its process printed. The
// lines are asked for when the section opens, and from then on each new or changed one arrives by itself.

const botLines = Object.create(null); // name -> its lines by id, once they were asked for
const MAX_BOT_LINES = 400;

const logBox = (n) => `<label class="pause-switch" data-part="pauseSwitch" title="Each tool call the bot's models make waits for you to run it, skip it or change it, while this page is open. Its reflexes go on." hidden>
        <span class="switch"><input type="checkbox" data-part="pauseBox" onchange='setPause(${esc(JSON.stringify(n))}, this)'><span></span></span>Ask me before each tool call</label>
    <div class="log" data-part="logLines"><span class="none">loading…</span></div>
    <details class="log-output"><summary>What its process printed last (output.log)</summary><pre data-part="logOutput"></pre></details>`;

/** A call's arguments in short: `distance: 3, name: "iron_ore"`. */
const argumentsText = args => Object.entries(args || {}).map(([name, value]) => `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`).join(', ');

/** What a line says, by its type: a word or two before it, and its text. */
function lineParts(line) {
    switch (line.type) {
        case 'tool': return { label: line.name, text: line.text ?? '' };
        case 'thought': return { label: line.by === 'brain' ? 'Brain' : line.by === 'task' ? 'Task' : 'model', text: line.text };
        case 'wake': return { label: 'Brain woken', text: line.text };
        case 'heard': return { label: line.from ?? 'system', text: line.text };
        case 'ran': return { label: `${line.from} ran`, text: line.text };
        case 'said': return { label: line.to ? `said to ${line.to}` : 'said', text: line.text };
        case 'mode': return { label: 'by itself', text: line.text };
        case 'job': return { label: `job ${line.status}`, text: line.text };
        case 'stop': return { label: 'stopped', text: line.text };
        case 'goal': case 'death': case 'start': case 'end': return { label: '', text: line.text };
        default: return { label: line.type, text: line.text };
    }
}

/** One line of the log. A long text is cut to a few rows until it is clicked. */
function lineHTML(n, line) {
    const { label, text } = lineParts(line);
    const at = new Date(line.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
    const state = line.type === 'tool' ? line.status : line.type === 'error' || line.status === 'error' || line.status === 'blocked' ? 'failed' : '';
    const args = line.type === 'tool' ? argumentsText(line.args) : '';
    const took = line.ms >= 100 ? `${(line.ms / 1000).toFixed(1)} s` : '';
    return `<div class="line line-${esc(line.type)} ${esc(state)}" data-line="${esc(line.id)}" onclick="this.classList.toggle('whole')">
        <span class="line-at">${esc(at)}</span>
        <span class="line-main"><span class="line-head">${label ? `<b>${esc(label)}</b> ` : ''}${args ? `<span class="line-args">${esc(args)}</span> ` : ''}${
    line.type === 'tool' ? `<span class="line-state">${esc(line.status === 'running' ? 'running…' : [line.status === 'ok' ? '' : line.status, took].filter(Boolean).join(' · '))}</span>` : ''}</span>${
    text ? `<span class="line-text">${esc(text)}</span>` : ''}</span>
    </div>`;
}

/** Puts one line in the open log: in the place of the one it changes, or at the end. */
function showLine(n, line) {
    const box = agentEl(n, 'logLines');
    if (!box) return;
    const old = box.querySelector(`[data-line="${CSS.escape(line.id)}"]`);
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    if (old) {
        const whole = old.classList.contains('whole');
        old.outerHTML = lineHTML(n, line);
        if (whole) box.querySelector(`[data-line="${CSS.escape(line.id)}"]`).classList.add('whole');
    } else {
        box.querySelector('.none')?.remove();
        box.insertAdjacentHTML('beforeend', lineHTML(n, line));
        while (box.children.length > MAX_BOT_LINES) box.firstElementChild.remove();
    }
    if (atEnd) box.scrollTop = box.scrollHeight; // stays on the newest, unless scrolled up to read
}

/** The few words beside the section's title: the last thing the bot did. */
function showLast(n, line) {
    const { label, text } = lineParts(line);
    const beside = agentEl(n, 'logMeta');
    if (beside) beside.textContent = beside.title = line.type === 'tool' ? `${label} ${argumentsText(line.args)}`.trim() : [label, text].filter(Boolean).join(': ').slice(0, 200);
}

function onBotLine(n, line) {
    showLast(n, line);
    const lines = botLines[n];
    if (!lines) return;
    lines.set(line.id, line);
    while (lines.size > MAX_BOT_LINES) lines.delete(lines.keys().next().value);
    if (isPanelOpen(n, 'log')) showLine(n, line);
}

function loadLog(n) {
    socket.emit('get-bot-log', n, res => {
        const box = agentEl(n, 'logLines'), output = agentEl(n, 'logOutput');
        if (!box) return;
        const lines = res?.lines ?? [];
        botLines[n] = new Map(lines.map(line => [line.id, line]));
        box.innerHTML = lines.map(line => lineHTML(n, line)).join('')
            || `<span class="none">${esc(res?.error || (res?.on === false ? 'The live log is off: turn on live_log in this bot\'s settings.' : 'nothing yet'))}</span>`;
        box.scrollTop = box.scrollHeight;
        if (output) { output.textContent = res?.output || 'nothing yet'; output.scrollTop = output.scrollHeight; }
        if (lines.length) showLast(n, lines.at(-1));
    });
}

// ---- the pause before a tool call ----
// With it on, a call of the bot's models waits (src/agent/page/pause.js), and what to do with it is asked at the top of
// the card's sections, whichever of them are open.

function setPause(n, box) {
    socket.emit('ask-bot', n, 'tool_pause', { on: box.checked }, res => {
        if (res?.error) box.checked = !box.checked;
        else drawPause(n, res.result);
    });
}

/** Asks about the oldest call that waits. It is drawn once for each call, so what is being typed stays. */
function drawPause(n, pause) {
    const box = agentEl(n, 'held'), label = agentEl(n, 'pauseSwitch'), input = agentEl(n, 'pauseBox');
    if (label) label.hidden = !pause;
    if (input && document.activeElement !== input) input.checked = !!pause?.on;
    if (!box) return;
    const call = pause?.waiting?.[0] ?? null;
    box.closest('.agent')?.classList.toggle('asks', !!call);
    if (box.dataset.call === (call?.id ?? '')) return;
    box.dataset.call = call?.id ?? '';
    box.hidden = !call;
    box.innerHTML = call ? heldHTML(n, call) : '';
}

function heldHTML(n, call) {
    const q = esc(JSON.stringify(n)), id = esc(JSON.stringify(call.id));
    const who = call.by === 'brain' ? `${n}'s Brain` : n;
    return `<div class="held-call">${esc(who)} wants to use <b>${esc(call.name)}</b> <span class="line-args">${esc(argumentsText(call.arguments))}</span></div>
        <div class="held-actions">
            <button class="primary" onclick='answerHeld(${q}, ${id}, "run")'>Run</button>
            <button onclick='answerHeld(${q}, ${id}, "skip")' title="It is not carried out, and the bot is told so">Skip</button>
            <button class="quiet" onclick='openHeld(${q}, "heldArguments")' title="Change what the call is given, then run it">Change…</button>
            <button class="quiet" onclick='openHeld(${q}, "heldWords")' title="It is not carried out: the bot reads your words instead">Tell it…</button>
        </div>
        <form data-part="heldArguments" hidden onsubmit='event.preventDefault(); answerHeld(${q}, ${id}, "run", true)'>
            <textarea spellcheck="false" aria-label="What the call is given, as JSON">${esc(JSON.stringify(call.arguments, null, 2))}</textarea><button class="primary">Run with this</button></form>
        <form data-part="heldWords" hidden onsubmit='event.preventDefault(); answerHeld(${q}, ${id}, "tell")'>
            <input type="text" placeholder="Do this instead…" autocomplete="off" aria-label="What to tell the bot"><button class="primary">Tell it</button></form>
        <p class="warn" data-part="heldError"></p>`;
}

/** Opens one of the two small forms under the buttons, and closes the other. */
function openHeld(n, part) {
    for (const other of ['heldArguments', 'heldWords']) {
        const form = agentEl(n, other);
        if (form) form.hidden = other !== part || !form.hidden;
    }
    agentEl(n, part)?.querySelector('textarea, input')?.focus();
}

function answerHeld(n, id, what, changed = false) {
    const failed = text => { const el = agentEl(n, 'heldError'); if (el) el.textContent = text; };
    const answer = { id, do: what };
    if (what === 'tell') answer.words = agentEl(n, 'heldWords').querySelector('input').value;
    if (changed) {
        try { answer.arguments = JSON.parse(agentEl(n, 'heldArguments').querySelector('textarea').value); }
        catch (error) { return failed(`Not valid JSON: ${error.message}`); }
    }
    socket.emit('ask-bot', n, 'tool_pause', answer, res => {
        if (res?.error) failed(res.error);
        else drawPause(n, res.result);
    });
}

// ---- start ----

function onPanelState(states) {
    for (const [n, state] of Object.entries(states || {})) {
        if (!state || state.error) continue;
        drawGoals(n, state);
        drawUsage(n, state);
        drawPause(n, state.answers?.tool_pause);
    }
}

/** The bots there are now. A card that was drawn again starts from what is known, not from "loading". */
function onPanelAgents(agents) {
    onPanelState(window.lastStates);
    // the last state of a bot that is out of the game may hold a call, and nothing waits any more
    for (const { name, in_game } of agents) if (!in_game) drawPause(name, null);
}

/** Called by the page once its own script has run. */
function startPanels() {
    socket.on('state-update', onPanelState);
    socket.on('agents-status', agents => {
        onPanelAgents(agents);
        for (const { name } of agents) if (isPanelOpen(name, 'map') && agentEl(name, 'mapFrame')?.hidden) loadMap(name);
        for (const { name } of agents) if (isPanelOpen(name, 'log') && !agentEl(name, 'logLines')?.children[1] && !agentEl(name, 'logLines')?.dataset.asked) {
            agentEl(name, 'logLines').dataset.asked = '1';
            loadLog(name);
        }
    });
    socket.on('bot-log', onBotLine);
    // what a bot did while the page was cut off went to nobody here
    socket.on('connect', () => { for (const n of Object.keys(botLines)) if (isPanelOpen(n, 'log')) loadLog(n); });
    startMaps();
    startRoutes();
    startSetup();
}
