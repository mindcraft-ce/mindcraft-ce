import './src/utils/project_dir.js'; // first: everything after it finds the project's folder as the working folder
import * as Mindcraft from './src/mindcraft/mindcraft.js';
import settings from './settings.js';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { readFileSync } from 'fs';
import { parseBooleanEnv, parseIntegerEnv, parseJsonEnv, parseJsonObjectEnv } from './src/utils/env.js';
import { andyKeyWarning } from './src/models/andy.js';
import { setupProblems } from './src/mindcraft/mindserver.js';
import { mindServerClientUrl, resolveControlToken } from './src/mindcraft/security.js';
import { COMMANDS, runCommand } from './src/mindcraft/terminal.js';

function parseArguments() {
    return yargs(hideBin(process.argv))
        .option('profiles', {
            type: 'array',
            describe: 'List of agent profile paths',
        })
        .command('status', 'The bots of the Mindcraft that is running, and what each is doing')
        .command('logs <bot>', 'What a bot did and what its process printed last', command => command
            .option('follow', { alias: 'f', type: 'boolean', describe: 'Go on as the bot does, until Ctrl-C' })
            .option('output', { type: 'boolean', describe: 'Only what its process printed (output.log)' }))
        .command('start <bot>', 'Start a bot that is stopped')
        .command('stop <bot>', 'Stop a bot')
        .help()
        .alias('help', 'h')
        .parse();
}
const args = parseArguments();
// MineCollab task runs were removed. Their options would otherwise be ignored: the normal profiles would start
// and the process would never exit, leaving a script that waits for the run to end hanging.
if (args.task_path !== undefined || args.task_id !== undefined) {
    console.error('--task_path and --task_id are no longer supported: MineCollab tasks were removed from Mindcraft CE. '
        + 'Start Mindcraft without them.');
    process.exit(1);
}
if (args.profiles) {
    settings.profiles = args.profiles;
}

// Parse the individual environment overrides with explicit types. Apply them
// before SETTINGS_JSON to preserve the repository's existing precedence: the
// bulk SETTINGS_JSON object remains the final environment-level override.
const explicitEnvOverrides = {};
if (process.env.MINECRAFT_PORT !== undefined) {
    explicitEnvOverrides.port = parseIntegerEnv(process.env.MINECRAFT_PORT, 'MINECRAFT_PORT', { min: -1, max: 65535 });
}
if (process.env.MINDSERVER_PORT !== undefined) {
    explicitEnvOverrides.mindserver_port = parseIntegerEnv(process.env.MINDSERVER_PORT, 'MINDSERVER_PORT', { min: 1, max: 65535 });
}
if (process.env.PROFILES !== undefined) {
    const profiles = parseJsonEnv(process.env.PROFILES, 'PROFILES');
    if (!Array.isArray(profiles)) {
        throw new Error('PROFILES must be a JSON array.');
    }
    if (profiles.length > 0) {
        explicitEnvOverrides.profiles = profiles;
    }
}
if (process.env.INSECURE_CODING !== undefined) {
    explicitEnvOverrides.allow_insecure_coding = parseBooleanEnv(process.env.INSECURE_CODING, 'INSECURE_CODING');
}
if (process.env.BLOCKED_ACTIONS !== undefined) {
    const blockedActions = parseJsonEnv(process.env.BLOCKED_ACTIONS, 'BLOCKED_ACTIONS');
    if (!Array.isArray(blockedActions)) {
        throw new Error('BLOCKED_ACTIONS must be a JSON array.');
    }
    explicitEnvOverrides.blocked_actions = blockedActions;
}
if (process.env.MAX_MESSAGES !== undefined) {
    explicitEnvOverrides.max_messages = parseIntegerEnv(process.env.MAX_MESSAGES, 'MAX_MESSAGES', { min: 1 });
}
if (process.env.NUM_EXAMPLES !== undefined) {
    explicitEnvOverrides.num_examples = parseIntegerEnv(process.env.NUM_EXAMPLES, 'NUM_EXAMPLES', { min: 0 });
}
if (process.env.LOG_ALL !== undefined) {
    explicitEnvOverrides.log_all_prompts = parseBooleanEnv(process.env.LOG_ALL, 'LOG_ALL');
}
Object.assign(settings, explicitEnvOverrides);

if (process.env.SETTINGS_JSON !== undefined) {
    try {
        Object.assign(settings, parseJsonObjectEnv(process.env.SETTINGS_JSON, 'SETTINGS_JSON'));
    } catch (err) {
        // Preserve the previous startup behavior for a malformed bulk override:
        // report it, then continue with the individually parsed environment values.
        console.error('Failed to parse environment variable for SETTINGS_JSON:', err);
    }
}

// `node main.js status` and the like ask the Mindcraft that is running, and start nothing.
if (COMMANDS.includes(args._[0])) {
    process.exit(await runCommand(args._[0], { url: mindServerClientUrl(settings.mindserver_port), token: resolveControlToken(false),
        bot: args.bot === undefined ? null : String(args.bot), follow: args.follow, output: args.output }));
}

const loadedProfiles = [];
for (const profile of Array.isArray(settings.profiles) ? settings.profiles : []) {
    try {
        loadedProfiles.push(JSON.parse(readFileSync(profile, 'utf8')));
    } catch {
        // createAgent below reports a profile that cannot be read.
    }
}
const andyWarning = andyKeyWarning(loadedProfiles);
if (andyWarning) console.warn(andyWarning);

await Mindcraft.init(false, settings.mindserver_port, settings.auto_open_ui);

for (let profile of settings.profiles) {
    const profile_json = JSON.parse(readFileSync(profile, 'utf8'));
    settings.profile = profile_json;
    const result = await Mindcraft.createAgent(settings);
    if (!result.success) {
        console.error(`Failed to create agent ${profile_json.name}: ${result.error}`);
    }
}

// what still keeps a bot from playing as its settings say, each with what to do. The page shows the same
for (const { agent, what, fix } of await setupProblems()) console.warn(`[setup] ${agent}: ${what} ${fix}`);
