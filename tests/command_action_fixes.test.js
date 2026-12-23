// Query and action behavior fixes: stats clock, inventory hands, entity details, optional params,
// strict stay, mode reporting/validation, attack count, follow seconds, fillBlocks/scanBlocks/blockAt,
// and saved-place persistence on rememberHere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import registryFactory from 'prismarine-registry';
import rootSettings from '../settings.js';
import { setSettings } from '../src/agent/settings.js';
import { initBot } from '../src/utils/mcdata.js';
import { getCommand, executeCommand, parseCommandMessage, truncCommandMessage } from '../src/agent/commands/index.js';
import { executeTool } from '../src/agent/commands/tool_registry.js';
import { initModes } from '../src/agent/modes.js';
import { serverProxy } from '../src/agent/mindserver_proxy.js';
import { MemoryBank } from '../src/agent/memory_bank.js';
import { COMMANDS } from '../src/agent/commands/points.js';
import { memoryList } from '../src/agent/memory/index.js';
import { goalCommands } from '../src/agent/self_prompting/commands.js';
import { attach } from './helpers/attach.js';

async function loadGameData() {
    setSettings({ ...rootSettings, host: '127.0.0.1', port: 1, auth: 'offline' });
    const bot = initBot('GameData');
    bot.on('error', () => {});
    bot.emit('login');
    bot.end();
}

test('legacy parser fills optional params for stay strict, entities range, attack num and follow seconds', () => {
    assert.deepEqual(parseCommandMessage('!stay(30, true)').args, [30, true]);
    assert.deepEqual(parseCommandMessage('!stay(30)').args, [30, false]);
    assert.deepEqual(parseCommandMessage('!entities').args, [32]);
    assert.deepEqual(parseCommandMessage('!entities(16)').args, [16]);
    assert.deepEqual(parseCommandMessage('!attack("zombie", 3)').args, ['zombie', 3]);
    assert.deepEqual(parseCommandMessage('!attack("zombie")').args, ['zombie', 1]);
    assert.deepEqual(parseCommandMessage('!followPlayer("Steve", 3, 60)').args, ['Steve', 3, 60]);
    assert.deepEqual(parseCommandMessage('!followPlayer("Steve", 3)').args, ['Steve', 3, -1]);
    assert.deepEqual(parseCommandMessage('!followPlayer("Steve")').args, ['Steve', 4, -1]);
    assert.match(parseCommandMessage('!attack("zombie", 0)'), /must be an element/);
});

test('!stats reports the clock time alongside the part of day', async () => {
    await loadGameData();
    const makeAgent = ticks => ({
        name: 'Bot',
        actions: { currentActionLabel: '' },
        isIdle: () => true,
        bot: {
            username: 'Bot', entity: { position: new Vec3(0, 64, 0) }, game: { gameMode: 'survival' },
            health: 20, food: 20, rainState: 0, thunderState: 0, time: { timeOfDay: ticks },
            world: { getBiome: () => 0 }, modes: { getMiniDocs: () => 'Agent Modes:' }, entities: {},
        },
    });
    const cases = [
        [0, '6:00 am', 'Morning'],
        [1000, '7:00 am', 'Morning'],
        [6000, '12:00 pm', 'Afternoon'],
        [12000, '6:00 pm', 'Night'],
        [18000, '12:00 am', 'Night'],
    ];
    for (const [ticks, clock, part] of cases) {
        const text = getCommand('!stats').perform(makeAgent(ticks));
        assert.ok(text.includes(`- Time: ${clock} (${part})`), `${ticks}: ${text}`);
    }
});

test('!inventory names the items held in the main and off hand', () => {
    const slots = Array(46).fill(null);
    slots[5] = { name: 'iron_helmet', count: 1 };
    slots[36] = { name: 'diamond_pickaxe', count: 1 };
    slots[45] = { name: 'shield', count: 1 };
    const bot = {
        inventory: { slots, items: () => slots.filter(Boolean) },
        heldItem: slots[36],
        getEquipmentDestSlot: slot => (slot === 'off-hand' ? 45 : 0),
        game: { gameMode: 'survival' },
    };
    const text = getCommand('!inventory').perform({ bot });
    assert.match(text, /Head: iron_helmet/);
    assert.match(text, /HOLDING: \nMain hand: diamond_pickaxe\nOff hand: shield/);
});

test('!entities lists entity ids, positions, distances, dropped items and respects range', () => {
    const me = { id: 0, type: 'player', username: 'Bot', position: new Vec3(0, 64, 0) };
    const zombie = { id: 7, type: 'hostile', name: 'zombie', position: new Vec3(2, 64, 1), height: 1.9 };
    const item = { id: 8, type: 'object', name: 'item', position: new Vec3(1, 64, 0) };
    const steve = { id: 9, type: 'player', username: 'Steve', name: 'player', position: new Vec3(0, 64, 2) };
    const bot = { username: 'Bot', entity: me, entities: { 0: me, 7: zombie, 8: item, 9: steve }, players: {} };
    const agent = { name: 'Bot', bot };
    const text = getCommand('!entities').perform(agent);
    assert.match(text, /- Human player: Steve/);
    assert.match(text, /- entities: 1 zombie\(s\): id 7 at \(2, 64, 1\), 2 away/);
    assert.match(text, /- dropped items: 1, nearest at \(1, 64, 0\)/);
    const near = getCommand('!entities').perform(agent, 1);
    assert.doesNotMatch(near, /zombie/);
    assert.match(near, /- dropped items: 1/);
});

test('!blockAt and !scanBlocks read blocks through the query provider', async t => {
    const block = { name: 'oak_stairs', getProperties: () => ({ facing: 'north', half: 'bottom' }) };
    const bot = { blockAt: position => (position.x === 2 && position.y === 64 && position.z === -3 ? block : null) };
    const agent = { bot };
    assert.match(getCommand('!blockAt').perform(agent, 2, 64, -3), /Block at \(2, 64, -3\): oak_stairs\[facing=north,half=bottom\]/);
    assert.match(getCommand('!blockAt').perform(agent, 0, 0, 0), /too far away to read/);

    const { WORLD_QUERIES } = await import('../src/agent/library/world_queries.js');
    const { answer } = await import('./helpers/slots.js');
    answer(agent, WORLD_QUERIES, { blockAt: () => null, whyNoBlock: () => 'unseen' });
    assert.match(getCommand('!blockAt').perform(agent, 2, 64, -3), /has not been seen/);
    const scan = getCommand('!scanBlocks').perform(agent, 0, 64, 0, 1, 64, 0);
    assert.match(scan, /unseen \(not in view\): 2/);
    assert.doesNotMatch(scan, /oak_stairs/);
});

test('world.scanBlocks counts blocks and draws layers', async () => {
    const { scanBlocks } = await import('../src/agent/library/world.js');
    const bot = {
        blockAt: pos => {
            const name = pos.y === 0 ? 'stone' : (pos.y === 1 && pos.x === 1 && pos.z === 1 ? 'oak_log' : 'air');
            return { name, getProperties: () => ({}) };
        },
    };
    const scan = scanBlocks(bot, 0, 0, 0, 2, 2, 2);
    assert.match(scan, /- stone: 9/);
    assert.match(scan, /- oak_log: 1/);
    assert.match(scan, /y=0:\nAAA\nAAA\nAAA/);
    assert.match(scan, /y=2: all air/);
});

test('!fillBlocks in cheat mode runs /fill and verifies the corners', async () => {
    await loadGameData();
    const bot = Object.assign(new EventEmitter(), {
        output: '', interrupt_code: false,
        entity: { position: new Vec3(0, 64, 0) },
        modes: { isOn: mode => mode === 'cheat' },
        blockAt: position => ({ name: 'stone', position }),
        chat(command) {
            this.chatting.push(command);
            if (command.startsWith('/fill')) this.emit('messagestr', 'Successfully filled 4 block(s)', 'system');
        },
        chatting: [],
    });
    const agent = {
        bot,
        actions: { runAction: async (_label, fn) => { const value = await fn(); return { value, message: value?.message ?? bot.output, interrupted: false, timedout: false }; } },
    };
    const result = await getCommand('!fillBlocks').perform(agent, 'stone', 0, 64, 0, 1, 64, 1);
    assert.deepEqual(bot.chatting, ['/fill 0 64 0 1 64 1 stone']);
    assert.match(result, /Filled \(0, 64, 0\) to \(1, 64, 1\) with stone/);

    const failed = await getCommand('!fillBlocks').perform.structured(agent, 'not_a_block', 0, 64, 0, 1, 64, 1);
    assert.equal(failed.value, false, 'a failed fill must report failure, not success');
    assert.match(failed.message, /not a block type/);
});

test('!fillBlocks cheat mode verifies the whole box when the reply does not confirm a fill', async () => {
    await loadGameData();
    const blocks = new Map([['0,64,0', 'air'], ['1,64,0', 'stone'], ['2,64,0', 'air']]);
    const bot = Object.assign(new EventEmitter(), {
        output: '', interrupt_code: false,
        entity: { position: new Vec3(0, 64, 0) },
        modes: { isOn: mode => mode === 'cheat' },
        blockAt: position => ({ name: blocks.get(`${position.x},${position.y},${position.z}`) ?? 'air', position }),
        reply: 'No blocks were filled',
        chat(command) {
            this.chatting.push(command);
            if (this.reply) this.emit('messagestr', this.reply, 'system');
        },
        chatting: [],
    });
    const agent = {
        bot,
        actions: { runAction: async (_label, fn) => { const value = await fn(); return { value, message: bot.output, interrupted: false, timedout: false }; } },
    };
    const rejected = await getCommand('!fillBlocks').perform.structured(agent, 'air', 0, 64, 0, 2, 64, 0);
    assert.equal(rejected.value, false);
    assert.match(rejected.message, /Fill failed/);
    assert.doesNotMatch(rejected.message, /Filled \(0/);
    blocks.set('1,64,0', 'air');
    const already = await getCommand('!fillBlocks').perform.structured(agent, 'air', 0, 64, 0, 2, 64, 0);
    assert.equal(already.value, true);
    assert.match(already.message, /box was already air/);
});

test('!rememberHere persists saved places through history.save', async () => {
    const memory = new MemoryBank();
    let saves = 0;
    const agent = {
        bot: { entity: { position: new Vec3(3, 64, 4) } },
        memory_bank: memory,
        history: { save: async () => { saves++; } },
    };
    assert.match(await getCommand('!rememberHere').perform(agent, 'home'), /Location saved as "home"/);
    assert.deepEqual(memory.recallPlace('home'), [3, 64, 4]);
    assert.equal(saves, 1);
});

function staySetup() {
    const paused = [];
    const bot = {
        output: '', interrupt_code: false, entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => [], emptySlotCount: () => 36 },
        modes: { exists: () => true, isOn: () => false, pause: name => paused.push(name) },
        setControlState() {},
    };
    const agent = {
        bot,
        actions: { runAction: async (_label, fn) => { const value = await fn(); return { message: value?.message ?? bot.output, interrupted: false, timedout: false }; } },
    };
    return { agent, bot, paused };
}

test('!stay strict pauses every mode while default stay only pauses wandering modes', async () => {
    const strict = staySetup();
    await getCommand('!stay').perform(strict.agent, 0, true);
    for (const mode of ['self_preservation', 'self_defense', 'cowardice', 'aggression', 'unstuck'])
        assert.ok(strict.paused.includes(mode), mode);
    const normal = staySetup();
    await getCommand('!stay').perform(normal.agent, 0);
    assert.deepEqual(normal.paused, ['unstuck', 'hunting', 'torch_placing', 'item_collecting', 'elbow_room']);

    // The native tool path sends strict as an optional boolean.
    const native = staySetup();
    await executeTool(native.agent, 'stay', { type: 0, strict: true });
    assert.ok(native.paused.includes('self_preservation'));
    assert.ok(native.paused.includes('aggression'));
});

test('!setMode reports changes to MindServer and validates names; modes reject prototype keys', async t => {
    const agent = {
        name: 'Bot',
        blocked_actions: [],
        prompter: { profile: {}, getInitModes: () => null },
        bot: { modes: null },
    };
    initModes(agent);
    const modes = agent.bot.modes;
    assert.equal(modes.exists('constructor'), false);
    assert.equal(modes.exists('__proto__'), false);
    assert.throws(() => modes.setOn('__proto__', true), /Unknown mode/);
    assert.throws(() => modes.setOn('not_a_real_mode', true), /Unknown mode/);
    modes.loadJson(JSON.parse('{"__proto__": {"polluted": true}}'));
    assert.equal({}.polluted, undefined);

    const reported = [];
    t.mock.method(serverProxy, 'reportModes', list => reported.push(list));
    assert.match(await getCommand('!setMode').perform(agent, 'aggression', true), /now on/);
    assert.equal(reported.length, 1);
    assert.ok(reported[0].some(mode => mode.name === 'aggression' && mode.on === true));
    assert.match(await getCommand('!setMode').perform(agent, 'aggression', true), /already on/);
    assert.equal(reported.length, 1);
    assert.match(await getCommand('!setMode').perform(agent, 'does_not_exist', true), /does not exist/);
    assert.equal(reported.length, 1);
    await executeTool(agent, 'setMode', { mode_name: 'aggression', on: false });
    assert.equal(reported.length, 2);
    assert.ok(reported[1].some(mode => mode.name === 'aggression' && mode.on === false));
    // Restore the shared mode list for other tests in this file.
    modes.setOn('aggression', false);
});

test('!attack with num loops and reports how many it killed', async () => {
    const bot = {
        output: '', interrupt_code: false,
        entity: { position: new Vec3(0, 64, 0) },
        entities: {},
        inventory: { items: () => [], slots: [] },
        modes: { exists: () => true, isOn: () => false, pause() {} },
    };
    const agent = {
        bot,
        actions: { runAction: async (_label, fn) => { const value = await fn(); return { message: value?.message ?? bot.output, interrupted: false, timedout: false }; } },
    };
    const result = await getCommand('!attack').perform(agent, 'zombie', 3);
    assert.match(result, /Killed 0 of the 3 zombie asked for/);
    assert.match(result, /Could not find any zombie to attack/);
});

test('!followPlayer accepts seconds and cleans up its goal and paused modes', async () => {
    const steve = { id: 1, type: 'player', username: 'Steve', position: new Vec3(3, 64, 0) };
    const me = { id: 0, type: 'player', username: 'Bot', position: new Vec3(0, 64, 0) };
    const goals = [], unpaused = [];
    const bot = {
        output: '', interrupt_code: false, entity: me,
        registry: registryFactory(rootSettings.minecraft_version),
        entities: { 0: me, 1: steve }, players: { Steve: { username: 'Steve' } },
        modes: { exists: () => true, isOn: () => false, pause() {}, unpause: name => unpaused.push(name) },
        pathfinder: { setMovements() {}, setGoal: goal => goals.push(goal) },
    };
    const agent = {
        bot,
        actions: { runAction: async (_label, fn) => { const value = await fn(); return { message: bot.output, interrupted: false, timedout: false }; }, cancelResume() {} },
    };
    const result = await getCommand('!followPlayer').perform(agent, 'Steve', 3, 0);
    assert.match(result, /actively following player Steve/);
    assert.equal(goals[0].entity, steve);
    assert.equal(goals.at(-1), null);
    for (const mode of ['unstuck', 'elbow_room'])
        assert.ok(unpaused.includes(mode), mode);
});

// An agent with world memory's commands (!recall among them), which are the agent's own: the parser finds them only
// when it is asked for this agent.
const rememberer = { bot: {}, blocked_actions: [] };
attach(rememberer, ctx => { for (const command of [...memoryList, ...goalCommands]) ctx.register(COMMANDS, command); });

// A bare-word argument for a command whose only parameter is a string is what people (and
// models drifting from the docs) actually type: !recall home, !findItem log. The parser used
// to drop the word and report "given 0 args", which reads as a missing command, not a syntax
// hint. The documented quoted form still works, and numeric/boolean commands are unchanged.
test('a single string parameter accepts a bare-word argument', () => {
    assert.deepEqual(parseCommandMessage('!recall home', rememberer).args, ['home']);
    assert.deepEqual(parseCommandMessage('!newAction go and collect oak logs').args, ['go and collect oak logs']);
});

test('the documented quoted form still works for single string parameters', () => {
    assert.deepEqual(parseCommandMessage('!recall("home")', rememberer).args, ['home']);
});

test('a bare word fills a leading string parameter of a multi-argument command', () => {
    // !attack takes (string, int): the bare word goes to the string parameter and the
    // optional int falls back to its default, rather than reporting a missing argument.
    assert.deepEqual(parseCommandMessage('!attack zombie').args, ['zombie', 1]);
});

test('a command whose first parameter is not a string still requires the documented form', () => {
    // !stay takes (int, bool): a bare word is ambiguous with a number, so it is not swallowed.
    const r = parseCommandMessage('!stay thirty');
    assert.equal(typeof r, 'string', 'reports the arg count rather than guessing');
});

test('a bare word is not swallowed when a required parameter follows the string', () => {
    // !goToPlayer takes (string, float): "Steve 10" is two arguments, not one name. Swallowing the
    // whole rest as a single string would misread it, so the documented form is required here.
    const r = parseCommandMessage('!goToPlayer Steve 10');
    assert.equal(typeof r, 'string', 'reports the arg count rather than guessing');
});

test('a bare word fills a string parameter whose later parameters are all optional', () => {
    // !followPlayer takes (string, float?, int?): "Bob" fills the name and the rest default.
    assert.deepEqual(parseCommandMessage('!followPlayer Bob').args, ['Bob', 4, -1]);
});

test('the argument-count message reads a range as "1 to 2 args"', () => {
    // !stay requires between 1 and 2 args; the message reads "requires 1 to 2 args".
    const r = parseCommandMessage('!stay');
    assert.equal(typeof r, 'string');
    assert.match(r, /requires 1 to 2 args\./, 'the range does not repeat the unit');
});

// agent.js cuts a model's reply with truncCommandMessage before it parses it, both for its own agent, so the test
// does the same.
const fromModel = reply => parseCommandMessage(truncCommandMessage(reply, rememberer), rememberer);

test("a model's bare argument survives the cut agent.js makes", () => {
    assert.deepEqual(fromModel('Let me check. !recall home').args, ['home']);
});

test('a bare argument ends at the end of its line', () => {
    assert.deepEqual(parseCommandMessage('!recall home\nThen I will head back.', rememberer).args, ['home']);
    assert.equal(truncCommandMessage('!recall home\nThen I will head back.', rememberer), '!recall home');
});

test('single quotes in brackets read like the bare form', () => {
    assert.deepEqual(parseCommandMessage("!recall('home')", rememberer).args, ['home']);
});

test('a command with no bare form is still cut right after its name', () => {
    assert.equal(truncCommandMessage('!stats please'), '!stats');
    assert.equal(truncCommandMessage('!goToPlayer Steve 10'), '!goToPlayer');
});

test('the count message reads as a range', () => {
    assert.match(parseCommandMessage('!stay'), /requires 1 to 2 args\./);
});

test('a bare call gives its trailing values to the optional parameters', () => {
    const args = message => parseCommandMessage(message).args;
    assert.deepEqual(args('!attack zombie 3'), ['zombie', 3]);
    assert.deepEqual(args('!followPlayer Bob 2'), ['Bob', 2, -1]);
    assert.deepEqual(args('!followPlayer Bob 2.5 60'), ['Bob', 2.5, 60]);
    assert.deepEqual(args('!getCraftingPlan iron_pickaxe 2'), ['iron_pickaxe', 2]);
    assert.deepEqual(args("!followPlayer('Bob', 4)"), ['Bob', 4, -1]);
    assert.deepEqual(args('!attack "cave spider" 2'), ['cave spider', 2]);
    assert.deepEqual(fromModel('On it. !attack zombie 3').args, ['zombie', 3]);
});

test('a bare call with more values than the command takes is told so', () => {
    assert.match(parseCommandMessage('!attack zombie 3 4'), /was given 3 args, but requires 1 to 2 args\./);
});

test('a number stays part of the text when the text is all there is', () => {
    assert.deepEqual(parseCommandMessage('!goal collect logs until you have 20', rememberer).args, ['collect logs until you have 20']);
    assert.deepEqual(parseCommandMessage('!goToRememberedPlace base 2').args, ['base 2']);
    assert.deepEqual(parseCommandMessage('!attack 3').args, ['3', 1], 'the first argument is never taken for a later one');
});

test('a command named inside a sentence does not take the rest of it as its argument', () => {
    for (const message of ['what does !goal do?', 'I could set a !goal or keep mining.', 'You can use !rememberHere to save this spot.']) {
        assert.match(parseCommandMessage(message, rememberer), /was given 0 args, but requires 1 arg\./, message);
        assert.equal(truncCommandMessage(message), message.match(/^.*?!\w+/)[0], 'and a reply is cut right after the name');
    }
    assert.deepEqual(parseCommandMessage('I will set a !goal("mine iron") now', rememberer).args, ['mine iron'], 'the documented form works anywhere');
});

test('a bare call is read where a sentence or a line starts', () => {
    for (const before of ['', '  ', 'Let me check. ', 'Sure! ', 'Where was it? ', 'One moment: ', 'On my way.\n', '好的。'])
        assert.deepEqual(fromModel(`${before}!recall home`).args, ['home'], JSON.stringify(before));
});

test('the punctuation that ends a bare call is not part of its argument', () => {
    assert.deepEqual(parseCommandMessage('!rememberHere home.').args, ['home']);
    assert.deepEqual(parseCommandMessage("!rememberHere('home').").args, ['home']);
    assert.deepEqual(parseCommandMessage('!attack zombie 3!').args, ['zombie', 3]);
    assert.deepEqual(parseCommandMessage('!goal mine iron. Then smelt it.', rememberer).args, ['mine iron. Then smelt it']);
});
