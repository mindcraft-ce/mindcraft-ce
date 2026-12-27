// Takes up settings that change while the agent plays.
//
// Which settings those are, settings_spec.json says (`"applies": "live"`). Most are read each time they are needed,
// so having the new value there is all it takes. This file does the rest:
// - what the agent worked out from a setting as it started is worked out again (UPDATES);
// - its models, prompts and examples come from a prompter made for the new settings (src/models/renew_prompter.js);
// - the modules that go by a changed setting are set up afresh (the kernel's `renew`, docs/framework.md).
//
// A change is taken up whole or not at all. The new settings are tried on first: whoever checks one does so then, and
// what is wrong is thrown before anything has changed. What the bot is doing goes on. Only a change of its modules
// waits, for the action under way to end, and it can be called off until then. One of modules that only watch (the
// browser view) does not wait.
import { isDeepStrictEqual } from 'node:util';
import rootSettings from '../../settings.js';
import settings, { setSettings } from './settings.js';
import { DecisionService } from './decisions.js';
import { kernelOf } from './framework/index.js';
import { limitToInventory } from './modes.js';
import { narrationConfig } from './narration.js';
import { checkedBudget } from '../models/usage.js';
import { prompterFor, takeOver } from '../models/renew_prompter.js';
import { Facts } from '../utils/facts.js';

/** A setting's value for this agent: its profile's own, or the settings'. */
const valueOf = key => settings.profile?.[key] ?? settings[key];

// What the agent keeps of a setting. `check` is asked with the new settings tried on and throws when they are wrong;
// `update` takes them up, and does not fail.
const UPDATES = [
    { keys: ['blocked_actions'], update: agent => agent.takeBlockedActions() },
    { keys: ['restrict_to_inventory'], update: limitToInventory },
    { keys: ['max_messages', 'max_memory_chars'], update: agent => agent.history.takeSettings() },
    { keys: ['tool_narration', 'tool_narration_every', 'tool_narration_max_silence_seconds'], check: () => narrationConfig(settings.profile) },
    {
        keys: ['usage_budget'], check: () => checkedBudget(valueOf('usage_budget')),
        update: agent => agent.prompter.usage.setBudget(valueOf('usage_budget')),
    },
    {
        keys: ['decisions'], check: agent => new DecisionService(agent, valueOf('decisions')),
        update: agent => { agent.decisions = new DecisionService(agent, valueOf('decisions')); },
    },
    {
        // Asked of the server as the bot logs in (src/utils/mcdata.js), 0 being mineflayer's own.
        keys: ['bot_view_distance'],
        update: agent => {
            const viewDistance = (settings.bot_view_distance ?? 8) || 'far';
            if (agent.joined) agent.bot.setSettings({ viewDistance });
            else if (agent.bot.settings) agent.bot.settings.viewDistance = viewDistance;
        },
    },
    { keys: ['cartography_enabled', 'topography_feed', 'topography_seen_only'], update: agent => agent.startFeed() },
];

// What a prompter works out as it is made, besides what is in the profile.
const PROMPTER_KEYS = ['base_profile', 'prompt_format', 'use_rp_agent', 'brain_model', 'task_model', 'rp_model',
    'model_selection', 'model_pricing', 'num_examples'];

// What says which models are asked, and what they cost.
const MODEL_KEYS = ['model', 'brain_model', 'task_model', 'rp_model', 'code_model', 'vision_model', 'embedding', 'model_selection', 'model_pricing'];

/** The settings an agent keeps something of, which this file takes up again. */
export const HANDLED = new Set([...UPDATES.flatMap(({ keys }) => keys), ...PROMPTER_KEYS]);

/** The profile but for its modes, which the bot itself and the page's switches change as it plays. */
const withoutModes = ({ modes, ...profile } = {}) => profile;

/**
 * Puts settings in force. The two settings objects and the profile stay the objects they are, since the prompter, the
 * modules and the skills hold them: only what is in them changes.
 */
function putOn(values, profile) {
    const held = settings.profile;
    const contents = { ...profile };
    for (const key of Object.keys(held)) delete held[key];
    Object.assign(held, contents);
    setSettings({ ...values, profile: held });
    Object.assign(rootSettings, values, { profile: held });
}

export class LiveSettings {
    /** @param {object} agent - before its prompter is made, which fills the profile in with its defaults */
    constructor(agent) {
        this.agent = agent;
        // `changed` ({ changed }), the names of the settings that did, once a change has been taken up.
        this.events = new Facts();
        this.given = structuredClone(settings.profile ?? {});
        this.last = Promise.resolve();
        this.calledOff = new AbortController(); // for the changes asked for and not taken up yet
    }

    /** Whether the agent is far enough in its start to take a change up. */
    get ready() { return !!kernelOf(this.agent) && !this.agent._exiting; }

    /**
     * Takes up a change of settings, after any asked for before it.
     * @param {object} next - all of the settings as they are to be, `profile` as it was given
     * @param {string[]} changed - the names of those that differ, of settings and of keys in the profile
     * @returns {Promise<void>} once it is taken up. Rejects, with everything as it was, when it can't be
     */
    apply(next, changed) {
        const { signal } = this.calledOff;
        const turn = this.last.then(() => this._apply(next, changed, signal));
        this.last = turn.catch(() => {});
        return turn;
    }

    /** Calls off every change that has not been taken up yet: each rejects, with everything as it was. */
    callOff() {
        this.calledOff.abort(new Error('Called off.'));
        this.calledOff = new AbortController();
    }

    async _apply(next, changed, signal) {
        const { agent } = this;
        const touches = keys => keys.some(key => changed.includes(key));
        const updates = UPDATES.filter(({ keys }) => touches(keys));
        const { fresh, modules } = this._tryOn(next, () => {
            for (const { check } of updates) check?.(agent);
            const remade = touches(PROMPTER_KEYS) || !isDeepStrictEqual(withoutModes(next.profile), withoutModes(this.given));
            return {
                fresh: remade ? prompterFor(agent.prompter, structuredClone(next.profile)) : null,
                modules: kernelOf(agent).affectedBy(changed),
            };
        });
        await fresh?.initExamples();

        const takeUp = () => {
            // the action it waited for may have been stopped because the agent is leaving, its modules with it
            if (agent._exiting) throw new Error(`${agent.name} is leaving`);
            signal.throwIfAborted();
            const models = MODEL_KEYS.map(valueOf);
            const takeBack = this._change(next, fresh, touches(['modes']));
            this._renewModules(modules, takeBack, touches(['base_profile', 'modes']));
            for (const { update } of updates) update?.(agent);
            if (!isDeepStrictEqual(models, MODEL_KEYS.map(valueOf))) agent.prompter.usage.leaveUnpriced();
            if (fresh) agent.prompter.keepProfile();
            this.given = structuredClone(next.profile);
        };
        if (kernelOf(agent).onlyWatch(modules)) takeUp();
        else await agent.actions.betweenActions(takeUp, { signal });
        console.log(`Settings changed: ${changed.join(', ')}.`);
        this.events.tell('changed', { changed });
    }

    /** What `fn` answers with the new settings in force. They are only while it runs, and nobody else does then. */
    _tryOn(next, fn) {
        const before = { ...settings }, profile = { ...settings.profile };
        putOn(next, structuredClone(next.profile));
        try { return fn(); } finally { putOn(before, profile); }
    }

    /** Puts the new settings in force, with what a fresh prompter came to. Returns what puts the old ones back. */
    _change(next, fresh, newModes) {
        const { prompter } = this.agent;
        const before = { ...settings }, profile = { ...settings.profile };
        const now = { ...(fresh?.profile ?? profile) };
        if (newModes && next.profile.modes) now.modes = next.profile.modes;
        const giveBack = fresh ? takeOver(prompter, fresh) : () => {};
        putOn(next, now);
        return () => { giveBack(); putOn(before, profile); };
    }

    /**
     * Sets modules up afresh, and has every mode on or off as it was, or as the profile has it when that is what
     * changed. When one can't be set up, `takeBack` puts the old settings back and the modules are set up under those.
     */
    _renewModules(names, takeBack, fromProfile) {
        if (!names.length && !fromProfile) return;
        const { agent } = this;
        const kernel = kernelOf(agent), { modes } = agent.bot;
        const switches = modes.getJson();
        try {
            kernel.renew(names);
        } catch (error) {
            takeBack();
            // An agent without the modules it had, its fair play say, does not go on.
            try { kernel.renew(names); }
            catch (again) { agent.cleanKill(`Settings could not be put back: ${again.message}`, 1); throw error; }
            modes.loadJson(switches);
            throw error;
        }
        modes.loadJson(fromProfile ? { ...switches, ...agent.prompter.getInitModes() } : switches);
    }
}
