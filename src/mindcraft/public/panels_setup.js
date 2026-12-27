// What still has to be set up for the bots to play, at the top of the MindServer page (src/mindcraft/setup_check.js), and
// a Test button beside the Model field of both forms, which tries the models as they stand there, saved or not
// (src/mindcraft/try_models.js).
/* global esc, byId, agentsEl, socket, readForm, readCreateProfile, readProfileForm, createBase, askSettings, openAgentSettings */

let setupHidden = '';  // the problems the user has put away, until there are others
let setupAskedFor = ''; // the bots and how they stood when the check was last asked for
let setupTimer = null;
// Longer than the models of a form can take together. A question with a limit is also given up as soon as the connection is lost.
const TEST_MS = 15 * 60000;

function setupHTML(problems) {
    return `<div class="setup-head"><strong>${problems.length === 1 ? 'One thing' : `${problems.length} things`} still to set up</strong>
            <button class="quiet" onclick="askSetup(this)">Check again</button><button class="quiet" onclick="hideSetup()">Hide</button></div>
        <ul>${problems.map(({ agent, what, fix }) => `<li><button class="quiet setup-bot" title="Open ${esc(agent)}'s settings" onclick='openAgentSettings(${esc(JSON.stringify(agent))})'>${esc(agent)}</button>
            <span>${esc(what)} <span class="setup-fix">${esc(fix)}</span></span></li>`).join('')}</ul>`;
}

let setupProblems = [];
function drawSetup() {
    const box = byId('setup');
    const key = JSON.stringify(setupProblems);
    box.hidden = !setupProblems.length || key === setupHidden;
    if (!box.hidden) box.innerHTML = setupHTML(setupProblems);
}
function hideSetup() { setupHidden = JSON.stringify(setupProblems); drawSetup(); }
function askSetup(button = null) {
    if (button) { button.disabled = true; button.textContent = 'Checking…'; }
    socket.emit('get-setup', res => { if (res?.problems) setupProblems = res.problems; drawSetup(); });
}
/** Looks again when a bot has come, gone, joined or left, a moment later: they mostly do it one after another. */
function onSetupStatus(agents) {
    const now = JSON.stringify(agents.map(({ name, in_game, host, port }) => [name, in_game, host, port]));
    if (now === setupAskedFor) return;
    setupAskedFor = now;
    clearTimeout(setupTimer);
    setupTimer = setTimeout(askSetup, 1000);
}

// ---- trying a model ----

/** One model's result in words, and whether it is fit to play with. */
function testedHTML({ settings, name, answered, tool, text, ms, cost, tokens, error }) {
    const took = `${(ms / 1000).toFixed(1)} s`;
    const spent = cost === null ? (tokens ? `${tokens.toLocaleString()} tokens, price not known` : '') : cost > 0 ? `$${cost.toFixed(cost < 0.01 ? 5 : 4)}` : 'free';
    const [mark, words] = error ? ['bad', error]
        : tool === null ? ['so-so', 'It answered. Its provider has no native tools here: set use_function_calling to false for it.']
            : tool ? ['good', 'It answered and called the tool.']
                : ['so-so', `It answered, but did not call the tool it was given: "${text}"`];
    return `<div class="tested ${mark}"><b>${esc(name)}</b> <span class="tested-for">${esc(settings.join(', '))}</span><br>${esc(words)} <span class="tested-for">${esc(answered ? [took, spent].filter(Boolean).join(' · ') : '')}</span></div>`;
}

function testModels(kind, button) {
    const box = byId(`${kind}-tested`), problems = [];
    const settings = kind === 'create' ? { ...readForm('create-', problems), profile: readCreateProfile(), base_profile: createBase() }
        : { ...readForm('agent-', problems), profile: readProfileForm() };
    if (problems.length) { box.textContent = problems.join('. '); return; }
    button.disabled = true;
    box.textContent = 'Asking…';
    socket.timeout(TEST_MS).emit('test-models', settings, (_lost, res) => {
        button.disabled = false;
        box.innerHTML = res?.results ? res.results.map(testedHTML).join('') : `<div class="tested bad">${esc(res?.error || 'No answer.')}</div>`;
    });
}

/** Called by startPanels: puts the list on the page, and the button in both forms. */
function startSetup() {
    agentsEl.insertAdjacentHTML('beforebegin', '<section class="setup" id="setup" hidden></section>');
    for (const [kind, field] of [['create', 'new-model'], ['agent', 'profile-model']]) {
        const row = byId(field).closest('.model-field');
        row.insertAdjacentHTML('beforeend', `<button type="button" class="test-model" title="Sends one small request to each model set in this form, which costs what a request costs" onclick="testModels('${kind}', this)">Test</button>`);
        row.insertAdjacentHTML('afterend', `<div class="meta tested-box" id="${kind}-tested"></div>`);
        row.closest('dialog').addEventListener('close', () => { byId(`${kind}-tested`).textContent = ''; });
    }
    socket.on('agents-status', onSetupStatus);
}
