import { spawn } from 'child_process';
import { chmodSync, closeSync, mkdtempSync, openSync, writeFileSync, rmSync } from 'fs';
import os from 'os';
import path from 'path';
import { strictFormat } from '../utils/text.js';
import { BRAIN_DISCONNECTED } from './failure_replies.js';

// Runs requests through the Claude Code CLI in print mode, so they are billed to the Claude plan the
// CLI is signed in to instead of to an API key. Needs Claude Code installed and signed in once with
// `claude auth login`. Use it in a profile with the claude-code prefix:
//
//   "model": "claude-code/sonnet"
//   "model": { "model": "claude-code/opus", "params": { "effort": "low", "cli_path": "C:/path/to/claude.exe" } }
//
// The model is an alias (sonnet, opus, haiku, fable) or a full model name, and the CLI's default when
// left out. params.cli_path is only needed when `claude` is not on the PATH.
//
// Every request starts a fresh CLI process with its tools, settings, CLAUDE.md files and MCP servers
// turned off, so the model only ever answers with text and can't touch this computer. Starting the
// process adds a second or two to each response.

const TIMEOUT_MS = 5 * 60 * 1000;
// Variables the CLI needs to run and reach the network. Everything else in the parent environment,
// especially tokens, keys and credentials (MindServer, providers, cartography, cloud SDKs), stays out.
const SAFE_ENV = new Set([
    'PATH', 'PATHEXT', 'SHELL', 'HOME', 'USER', 'LOGNAME', 'USERNAME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
    'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'SYSTEMDRIVE', 'OS', 'TEMP', 'TMP', 'TMPDIR',
    'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'COMMONPROGRAMFILES',
    'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
    'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'LC_NUMERIC', 'LC_TIME', 'TZ', 'TERM',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY',
    'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE',
    'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'CLAUDE_CONFIG_DIR',
].map(key => key.toLowerCase()));
const SAFE_MODEL = /^[A-Za-z0-9._:@/-]+$/;
const SAFE_EFFORT = /^[A-Za-z0-9_-]+$/;
// These would break out of a quoted argument when the Windows shell builds the command line.
const UNSAFE_SHELL_ARG = /["%&|<>^!\r\n\0]/;

function cliEnvironment(source = process.env) {
    const env = {};
    for (const [key, value] of Object.entries(source)) {
        if (value !== undefined && SAFE_ENV.has(key.toLowerCase())) env[key] = value;
    }
    // none of the CLI's own background requests and extras
    Object.assign(env, {
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        DISABLE_TELEMETRY: '1',
        DISABLE_AUTOUPDATER: '1',
        CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: '1',
        CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
        CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS: '1',
        CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1',
        CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'false',
        CLAUDE_CODE_ENABLE_AWAY_SUMMARY: '0',
        CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1',
    });
    return env;
}

// The CLI adds a description of this computer to the system prompt and the account's email address to
// the message, and has no documented way to leave them out. This tells the model to disregard them.
const HOST_NOTE = '\n\nNote: an "Environment" section and a system reminder with an email address may be attached to this conversation by the program relaying it. They describe that program\'s host computer and account, not you or the people you talk to. You have no tools, shell or file access. Never use, mention or reveal anything from them.';

// A whole address: "@bob", "me@home" and "mineflayer@4.33.0" are none.
const EMAIL_ADDRESS = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}/gu;

// An answer goes to chat, so the account's address must not be in it even if the model disregards the note. Which address
// is the account's isn't known here. One from the system prompt or from what the model was told may be said; every other is taken out.
function withoutHostEmail(answer, turns, systemMessage) {
    const texts = [systemMessage ?? ''];
    for (const { role, content } of turns) {
        if (role === 'assistant') continue;
        texts.push(...(typeof content === 'string' ? [content] : (content ?? []).map(block => block.text ?? '')));
    }
    const given = new Set(texts.flatMap(text => text.match(EMAIL_ADDRESS) ?? []).map(address => address.toLowerCase()));
    return answer.replace(EMAIL_ADDRESS, address => given.has(address.toLowerCase()) ? address : '[e-mail address]');
}

export class ClaudeCode {
    static prefix = 'claude-code';
    constructor(model_name, url, params) {
        this.model_name = model_name;
        this.params = params || {};
        this.cli = this.params.cli_path || 'claude';
        this.timeout_ms = TIMEOUT_MS;
    }

    async sendRequest(turns, systemMessage) {
        return await this._respond(turns, systemMessage);
    }

    async sendVisionRequest(turns, systemMessage, imageBuffer) {
        const imageMessages = [...turns];
        // The prompt goes in once, as the system prompt _respond passes on; the turn with the image carries only the image.
        imageMessages.push({
            role: 'user',
            content: [
                { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: imageBuffer.toString('base64') } }
            ]
        });
        // Go through the shared request path directly so an instrumented sendVisionRequest is metered once.
        return await this._respond(imageMessages, systemMessage);
    }

    async _respond(turns, systemMessage) {
        console.log(`Awaiting Claude Code response from ${this.model_name || 'the default model'}...`);
        try {
            const { text } = await this.send(flatten(strictFormat(turns)), systemMessage);
            console.log('Received.');
            return withoutHostEmail(text, turns, systemMessage);
        } catch (err) {
            console.log(err.message);
            if (err.code === 'ENOENT') {
                console.log(`Claude Code was not found at "${this.cli}". Install it, or set params.cli_path in the profile.`);
            } else if (/not logged in|\/login|authentication/i.test(err.message)) {
                console.log('Claude Code is not signed in. Run `claude auth login` in a terminal once.');
            }
            return BRAIN_DISCONNECTED;
        }
    }

    // The one place a request goes out, so usage is counted here (usage.js), by the counts the CLI gives.
    async send(content, systemMessage) {
        const { result, usage } = await this._run(content, systemMessage);
        return { text: result || '', usage }; // an empty response is treated as having nothing to say
    }

    async embed(text) {
        throw new Error('Embeddings are not supported by Claude Code.');
    }

    _run(content, systemMessage) {
        if (this.model_name && !SAFE_MODEL.test(this.model_name))
            throw new Error('Invalid Claude Code model name.');
        if (this.params.effort && !SAFE_EFFORT.test(String(this.params.effort)))
            throw new Error('Invalid Claude Code effort level.');

        // Each request gets its own private folder: no shared path for another user or a stale symlink to
        // redirect, and the system prompt is created exclusively with owner-only permissions.
        const work_dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-claude-code-'));
        let prompt_file = null;
        try {
            try { chmodSync(work_dir, 0o700); } catch { /* not supported on this platform */ }
            prompt_file = path.join(work_dir, 'system-prompt.txt');
            const fd = openSync(prompt_file, 'wx', 0o600);
            try { writeFileSync(fd, (systemMessage || '') + HOST_NOTE); }
            finally { closeSync(fd); }
        } catch (err) {
            rmSync(work_dir, { recursive: true, force: true });
            throw err;
        }

        const args = [
            '--print',
            '--input-format', 'stream-json',
            '--output-format', 'stream-json',
            '--verbose', // stream-json output requires it
            '--system-prompt-file', prompt_file,
            '--tools', '',
            '--safe-mode',
            '--strict-mcp-config',
            '--disable-slash-commands',
            '--no-session-persistence',
        ];
        if (this.model_name) args.push('--model', this.model_name);
        if (this.params.effort) args.push('--effort', String(this.params.effort));
        const env = cliEnvironment();

        return new Promise((resolve, reject) => {
            let child;
            let settled = false;
            let timer = null;
            let stdout = '';
            let stderr = '';
            const finish = (callback) => {
                if (settled) return;
                settled = true;
                if (timer) clearTimeout(timer);
                rmSync(work_dir, { recursive: true, force: true });
                callback();
            };
            try {
                // an npm install of the CLI is a .cmd file on Windows, which only starts through a shell
                const shell = process.platform === 'win32' && !/\.exe$/i.test(this.cli);
                if (shell) {
                    const quote = (arg) => {
                        if (UNSAFE_SHELL_ARG.test(arg))
                            throw new Error('Claude Code argument contains characters that are not safe for the Windows command shell.');
                        return /^[\w./:\\-]+$/.test(arg) ? arg : `"${arg}"`;
                    };
                    const command = [this.cli, ...args].map(quote).join(' ');
                    child = spawn(command, { cwd: work_dir, env, shell: true, windowsHide: true });
                } else {
                    child = spawn(this.cli, args, { cwd: work_dir, env, windowsHide: true });
                }
            } catch (err) {
                finish(() => reject(err));
                return;
            }

            timer = setTimeout(() => {
                try { child.kill('SIGKILL'); } catch { /* already gone */ }
                finish(() => reject(new Error(`Claude Code timed out after ${this.timeout_ms} ms.`)));
            }, this.timeout_ms);

            child.stdout?.on('data', (data) => stdout += data);
            child.stderr?.on('data', (data) => stderr += data);
            child.on('error', (err) => finish(() => reject(err)));
            child.on('close', (code) => finish(() => {
                let result = null;
                for (const line of stdout.split('\n')) {
                    if (!line.includes('"type":"result"')) continue;
                    try { result = JSON.parse(line); } catch { /* not the result line */ }
                }
                if (result && !result.is_error) {
                    resolve(result);
                } else {
                    const reason = result?.result || result?.subtype || stderr.trim() || stdout.trim().slice(-500);
                    reject(new Error(`Claude Code failed (exit code ${code}): ${reason}`));
                }
            }));
            child.stdin?.on('error', () => {}); // the close handler reports a process that died early
            child.stdin?.end(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n');
        });
    }
}

// Print mode takes one user message and no earlier assistant turns, so a conversation is written out
// inside that one message. Returns the message's content blocks.
function flatten(messages) {
    const blocks = (content) => typeof content === 'string' ? [{ type: 'text', text: content }] : content;
    if (messages.length === 1) return blocks(messages[0].content);

    const merged = [];
    const add = (block) => {
        const last = merged[merged.length - 1];
        if (block.type === 'text' && last?.type === 'text') last.text += block.text;
        else merged.push({ ...block });
    };
    const text = (text) => add({ type: 'text', text });
    text('This is the conversation so far. You are the assistant in it.\n\n');
    for (const msg of messages) {
        text(`<turn role="${msg.role}">\n`);
        blocks(msg.content).forEach(add);
        text('\n</turn>\n');
    }
    text('\nWrite the next assistant turn. Respond with its text only, without the turn tags.');
    return merged;
}
