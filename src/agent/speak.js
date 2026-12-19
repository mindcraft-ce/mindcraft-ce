import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

// The providers' speech settings, loaded with their libraries only when a bot speaks through one.
const ttsConfigs = {
    openai: async () => (await import('../models/gpt.js')).TTSConfig,
    google: async () => (await import('../models/gemini.js')).TTSConfig,
};

let speakingQueue = []; // each item: {text, model, audioData, ready}
let isSpeaking = false;

// Speech/audio players do not need MindServer credentials or provider API keys: strip them from the
// inherited environment. Windows system TTS adds its own MINDCRAFT_TTS_TEXT through `extra`.
export function speechEnvironment(extra = {}, source = process.env) {
    const env = {};
    for (const [key, value] of Object.entries(source)) {
        if (value === undefined) continue;
        if (/^MINDCRAFT_/i.test(key) || /^ANDY_/i.test(key) || /(?:_API_KEY|_API_TOKEN|_AUTH_TOKEN)$/i.test(key)) continue;
        env[key] = value;
    }
    return { ...env, ...extra };
}

export function speak(text, speak_model) {
    const model = speak_model || 'system';

    const item = { text, model, audioData: null, ready: null };

    if (model === 'system') {
        item.ready = Promise.resolve();
    } else {
        item.ready = Promise.resolve()
            .then(() => fetchRemoteAudio(text, model))
            .then(data => { item.audioData = data; })
            .catch(err => { item.error = err; });
    }

    speakingQueue.push(item);
    if (!isSpeaking) void processQueue();
}

async function fetchRemoteAudio(txt, model) {
    async function getModelUrl(prov) {
        if (ttsConfigs[prov]) return (await ttsConfigs[prov]()).baseUrl;
        return 'https://api.openai.com/v1';
    }

    let prov, mdl, voice, url;
    if (typeof model === 'string') {
        [prov, mdl, voice] = model.split('/');
        url = await getModelUrl(prov);
    } else {
        prov = model.api;
        mdl = model.model;
        voice = model.voice;
        url = model.url || await getModelUrl(prov);
    }

    if (!ttsConfigs[prov]) throw new Error(`TTS Provider ${prov} is not supported.`);
    return (await ttsConfigs[prov]()).sendAudioRequest(txt, mdl, voice, url);
}

function cleanSystemTtsText(txt) {
    return txt
        .replace(/\*\*/g, '')
        .replace(/\*/g, '')
        .replace(/`/g, '')
        .replace(/#{1,6}\s*/g, '')
        .replace(/[\r\n]+/g, ' ')
        .trim();
}

function finishQueueItem() {
    isSpeaking = false;
    void processQueue();
}

function spawnSystemTts(txt) {
    const isWin = process.platform === 'win32';
    const isMac = process.platform === 'darwin';
    const cleanText = cleanSystemTtsText(txt);

    if (isWin) {
        const script = [
            'Add-Type -AssemblyName System.Speech',
            '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
            '$s.Rate = 2',
            '$s.Speak($env:MINDCRAFT_TTS_TEXT)',
            '$s.Dispose()'
        ].join('; ');
        return spawn('powershell', ['-NoProfile', '-Command', script], {
            stdio: 'ignore',
            windowsHide: true,
            env: speechEnvironment({ MINDCRAFT_TTS_TEXT: cleanText })
        });
    }

    if (isMac) {
        return spawn('say', ['--', cleanText], { stdio: 'ignore', env: speechEnvironment() });
    }

    return spawn('espeak', ['--', cleanText], { stdio: 'ignore', env: speechEnvironment() });
}

async function processQueue() {
    isSpeaking = true;
    if (speakingQueue.length === 0) {
        isSpeaking = false;
        return;
    }

    const item = speakingQueue.shift();
    const { text: txt, model } = item;
    if (txt.trim() === '') {
        finishQueueItem();
        return;
    }

    const isWin = process.platform === 'win32';

    try {
        await item.ready;
        if (item.error) throw item.error;
    } catch (err) {
        console.error('[TTS] preprocess error', err);
        finishQueueItem();
        return;
    }

    if (model === 'system') {
        // Never interpolate model-controlled text into shell source or a command line.
        let player;
        try {
            player = spawnSystemTts(txt);
        } catch (error) {
            console.error('TTS error', error);
            finishQueueItem();
            return;
        }
        let finished = false;
        const finish = () => {
            if (finished) return;
            finished = true;
            finishQueueItem();
        };
        player.on('error', (err) => {
            console.error('TTS error', err);
            finish();
        });
        player.on('exit', finish);
        return;
    }

    const audioData = item.audioData;
    if (!audioData) {
        console.error('[TTS] No audio data ready');
        finishQueueItem();
        return;
    }

    try {
        if (isWin) {
            const tmpPath = path.join(os.tmpdir(), `tts_${Date.now()}.mp3`);
            await fs.writeFile(tmpPath, Buffer.from(audioData, 'base64'));

            const player = spawn('ffplay', ['-nodisp', '-autoexit', '-loglevel', 'quiet', tmpPath], {
                stdio: 'ignore', windowsHide: true, env: speechEnvironment()
            });
            let finished = false;
            const finish = async () => {
                if (finished) return;
                finished = true;
                try {
                    await fs.unlink(tmpPath);
                } catch {
                    // Best-effort cleanup after playback.
                }
                finishQueueItem();
            };
            player.on('error', async (err) => {
                console.error('[TTS] ffplay error', err);
                await finish();
            });
            player.on('exit', finish);
        } else {
            const player = spawn('ffplay', ['-nodisp', '-autoexit', 'pipe:0'], {
                stdio: ['pipe', 'ignore', 'ignore'], env: speechEnvironment()
            });
            let finished = false;
            const finish = () => {
                if (finished) return;
                finished = true;
                finishQueueItem();
            };
            player.on('error', (err) => {
                console.error('[TTS] ffplay error', err);
                finish();
            });
            player.on('exit', finish);
            player.stdin.on('error', (err) => {
                console.error('[TTS] ffplay input error', err);
                player.kill();
                finish();
            });
            player.stdin.end(Buffer.from(audioData, 'base64'));
        }
    } catch (e) {
        console.error('[TTS] Audio error', e);
        finishQueueItem();
    }
}
