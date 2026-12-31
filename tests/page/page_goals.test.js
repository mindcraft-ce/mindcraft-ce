// The Goals section of an agent's card (src/mindcraft/public/panels.js): each goal with how it stands and how far
// it has come. Steps, notes and what a goal waits for are shown when a goal has them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { panels, text } from '../helpers/panels.js';

test('a goal with a target shows what the bot has of it, and one with none its status', () => {
    const { goalsHTML } = panels(['goalsHTML', 'goalHTML', 'goalNote']);
    const html = goalsHTML([
        { name: 'Iron', status: 'active', priority: 1, target: { item: 'iron_ingot', count: 32 }, check_list: [] },
        { name: 'Find a village', status: 'active', priority: 3, goal_description: 'East of <base>', target: null, check_list: [] },
        { name: 'Wood', status: 'completed', target: { item: 'oak_log', count: 10 }, check_list: [] },
    ], { iron_ingot: 8, oak_log: 1 });
    assert.match(text(html), /^Find a village active East of <base> Iron active 8 \/ 32 iron ingot Wood completed 10 \/ 10 oak log$/, 'the most important first, the finished last');
    assert.match(html, /width:25%/);
    assert.doesNotMatch(html, /<base>/, 'a goal\'s words are never markup');
});

test('steps, what it waits for and notes are shown when a goal has them, in whatever shape', () => {
    const { goalHTML } = panels(['goalHTML', 'goalNote']);
    const html = goalHTML({
        name: 'House', status: 'waiting', check_list: [{ description: 'Walls', completed: true }, { description: 'Roof', completed: false }],
        waiting_for: 'daylight', log: ['one', 'two', { at: 0, text: 'three' }, { note: 'four' }],
    }, {});
    assert.match(text(html), /^House waiting 1 \/ 2 steps waiting for daylight Walls Roof two .*three four$/);
    assert.match(html, /<li class="done">Walls/);
    assert.match(text(goalHTML({ name: 'Old', status: 'active' }, undefined)), /^Old active$/);
});

test('the goal a player set with !goal is listed with the Brain\'s', () => {
    const filled = {};
    const { drawGoals } = panels(['drawGoals', 'goalsHTML', 'goalHTML', 'goalNote'], { fillPanel: (n, key, html, meta) => { filled[key] = { html, meta }; } });
    drawGoals('bot', { agentSystem: { goals: [{ name: 'Iron', status: 'completed' }], self_prompt: { prompt: 'build a castle', state: 'paused' } } });
    assert.match(text(filled.goals.html), /^build a castle paused Iron completed$/);
    assert.equal(filled.goals.meta, '1 active · 1 done');
    drawGoals('bot', { agentSystem: { goals: [], self_prompt: null } });
    assert.equal(filled.goals.meta, 'none');
});
