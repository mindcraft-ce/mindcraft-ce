// Keeps fair play from quietly springing a leak.
//
// Fair play works because everything that looks for a block or an entity asks world.js, which answers
// from what the bot can perceive. One skill that calls `bot.findBlocks` or reads `bot.entities` itself
// goes straight around that. This test reads the source and fails when such a call appears, so a new
// or ported skill has to use world.* (or explain itself in the list below) before it can land.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { localImportsOf } from '../helpers/local_imports.js';

const ROOT = 'src';
// Perception and fair play are the boundary itself: perception is the one place that may read raw data.
const SKIP = ['src/agent/perception/', 'src/agent/fairplay/', 'src/agent/library/world_queries.js'];
// The browser view draws the world the server sent for the person at the page. It may read all of it because nothing it
// reads comes back to the bot, which a test here holds it to.
const FOR_THE_PERSON = 'src/agent/browser_view/';

// Raw ways of asking mineflayer what is out there.
const RAW_SEARCH = [
    [/\.findBlocks?\(/, 'findBlocks / findBlock'],
    [/\.nearestEntity\(/, 'nearestEntity'],
    [/\.entities\b/, 'the entity table'],
    [/\.players\[[^\]]+\]\??\.entity/, "a player's entity from the player list"],
    [/\.getColumn(?:s|At)?\??\.?\(/, 'a raw chunk column'],
];

// The native tools take any coordinate the model names, so there a raw read of one block is an inspection
// of a spot the bot may never have seen. Elsewhere blockAt mostly reads a block the bot was handed, to dig or
// place there, which docs/fair-play.md lists under the limits.
const TOOLS = 'src/agent/commands/tools/';
const RAW_IN_TOOLS = [[/\.blockAt\(/, 'a raw block read']];

// The few raw reads that are allowed, each with its reason. Matched by file and by the exact line.
const ALLOWED = [
    {
        file: 'src/agent/edition/java.js',
        line: 'const ofEntity = packet => hear(soundNameOf(bot.registry, packet), bot.entities?.[packet.entityId]?.position);',
        why: 'Places a sound the server sent at the mob that made it, for hearing, which says only a direction and a rough distance. It searches for nothing.',
    },
    {
        file: 'src/agent/library/skills.js',
        line: 'if (bot.entities[nearest.id]) {',
        why: 'The same check before the last half step to an item the bot found through world.*: is it still there.',
    },
    {
        file: 'src/agent/library/skills.js',
        line: 'return !bot.entities[item.id] || dx * dx + dz * dz < 0.25; // on top of it: nowhere further to go',
        why: 'Stops that half step as soon as the item is picked up. Again only "is it gone", for an item already found fairly.',
    },
    {
        file: 'src/agent/library/skills.js',
        line: 'if (!bot.interrupt_code) rememberUnreached(bot, [...attempts].filter(([id, tries]) => tries >= TRIES && bot.entities[id]).map(([id]) => id));',
        why: 'Notes which of the items the pickup had all its tries at, all found through world.*, are still lying there, so they are not tried again at once. Only "is it gone" again.',
    },
    {
        file: 'src/agent/library/skills.js',
        line: 'return known === undefined ? null : known === bot.entities[entity.id];',
        why: 'Tells a mob attackEntity sees from a stand-in for one that just slipped out of view, both found through world.*, so a kill is claimed only for a death the bot watched. It learns nothing about where anything is.',
    },
    {
        file: 'src/agent/library/skills.js',
        line: "for (const entity of Object.values(bot.entities ?? {})) {",
        why: 'Notes the ids of the item stacks already lying about before a stack is tossed to a player, so that only the new one is counted as the gift. It learns nothing about where anything is.',
    },
    {
        file: 'src/agent/library/world.js',
        line: 'return Boolean(bot.world?.getColumn?.(Math.floor(x) >> 4, Math.floor(z) >> 4));',
        why: "world.isChunkLoaded, which Cartography routing asks before it plans a far go-to's next leg. It answers only whether a chunk column is loaded, never what is in it, and chunks load by distance from the bot, not by what it has seen.",
    },
    {
        file: 'src/agent/commands/tools/native_vision.js',
        line: "if (!bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)))) throw new Error('Destination chunk is not loaded.');",
        why: 'observeFrom refuses a viewpoint in a chunk that is not loaded. It reads only whether a block is there at all, like the go-to commands given a place.',
    },
    {
        file: 'src/agent/commands/tools/walk_to_coordinates.js',
        line: "if (!bot.blockAt(goalPos)) return toolResult('failed',`Destination is not loaded: ${JSON.stringify(point(goalPos))}.`,'unloaded');",
        why: 'walkToCoordinates refuses a destination in a chunk that is not loaded, as observeFrom does. What it reports about the blocks round the bot goes through world.js.',
    },
    {
        file: 'src/agent/topography/loaded_columns.js',
        line: 'const columns = bot?.world?.getColumns?.();',
        why: "Cartography's map feed's chunk source (off unless cartography_enabled). It is sent every loaded chunk whether fair play is on or not; docs/fair-play.md lists it under the limits.",
    },
    {
        file: 'src/agent/topography/loaded_columns.js',
        line: 'const column = bot?.world?.getColumn?.(cx, cz);',
        why: "The same source's chunk read.",
    },
    {
        file: 'src/agent/memory/recorder.js',
        line: 'for (const entity of perception.entities()) {',
        why: 'Asks perception, which gives only the animals the bot can perceive. It is the fair list, not the raw entity table.',
    },
];

function* sourceFiles(dir) {
    for (const name of readdirSync(dir)) {
        const file = path.posix.join(dir, name);
        if (statSync(file).isDirectory()) yield* sourceFiles(file);
        else if (file.endsWith('.js')) yield file;
    }
}

test('nothing outside the fair-play boundary searches the raw world', () => {
    const found = [];
    const used = new Set();
    for (const file of sourceFiles(ROOT)) {
        if ([...SKIP, FOR_THE_PERSON].some(prefix => file.startsWith(prefix))) continue;
        readFileSync(file, 'utf8').split('\n').forEach((text, index) => {
            const line = text.trim();
            if (line.startsWith('//') || line.startsWith('*')) return; // comments and doc examples
            if (line.includes('worldQueries(bot)')) return; // world.js asking the bot's world queries: the fair route
            for (const [pattern, what] of file.startsWith(TOOLS) ? [...RAW_SEARCH, ...RAW_IN_TOOLS] : RAW_SEARCH) {
                if (!pattern.test(line)) continue;
                const allowed = ALLOWED.find(a => a.file === file && a.line === line);
                if (allowed) used.add(allowed);
                else found.push(`${file}:${index + 1} uses ${what}: ${line}`);
            }
        });
    }
    assert.deepEqual(found, [], 'Use world.* instead (see docs/fair-play.md), or add the line to ALLOWED with a reason:\n' + found.join('\n'));
    assert.deepEqual(ALLOWED.filter(a => !used.has(a)).map(a => a.line), [], 'these ALLOWED entries no longer match anything; remove them');
});

test('what the browser view reads of the world never comes back to the bot', () => {
    const ways = [];
    for (const file of sourceFiles(ROOT)) {
        const inside = file.startsWith(FOR_THE_PERSON);
        // A module reaches the bot and its model by a slot it answers, an entry it adds or a pipeline it stands in.
        for (const [, call] of inside ? readFileSync(file, 'utf8').matchAll(/\b(?:ctx|life)\.(provide|register|intercept|observe)\(/g) : []) ways.push(`${file} uses ${call}`);
        if (!inside && file !== 'src/agent/modules.js') ways.push(...localImportsOf(file).filter(target => target.startsWith(FOR_THE_PERSON)).map(target => `${file} imports ${target}`));
    }
    assert.deepEqual(ways, []);
});

test('the world queries are always asked for a bot', () => {
    // Each bot has its own. Asked for no bot they are the raw ones, whatever fair play answers for the bot.
    const found = [];
    for (const file of sourceFiles(ROOT)) {
        readFileSync(file, 'utf8').split('\n').forEach((text, index) => {
            const line = text.trim();
            if (line.startsWith('//') || line.startsWith('*')) return;
            if (/\bworldQueries\(\s*\)/.test(line) && !line.startsWith('export function')) found.push(`${file}:${index + 1}: ${line}`);
        });
    }
    assert.deepEqual(found, [], 'Pass the bot: worldQueries(bot)\n' + found.join('\n'));
});

test('every allowed raw read says why', () => {
    for (const entry of ALLOWED) assert.ok(entry.why.length > 20, entry.line);
});
