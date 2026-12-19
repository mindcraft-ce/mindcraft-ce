// The page compares each prompt in its settings dialog with the default the MindServer reads from the prompt
// files. A textarea's value always has LF line ends, so the defaults must have them too, however the files
// were checked out.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { profileDefaults } from '../src/mindcraft/mindserver.js';

const PROMPTS = ['conversing', 'coding', 'saving_memory', 'bot_responder', 'image_analysis', 'brain_agent'];

test('default prompts read from CRLF files have LF line ends', (t) => {
    // the prompt files as a Windows checkout with core.autocrlf has them
    const real = fs.readFileSync;
    t.mock.method(fs, 'readFileSync', function (file, ...rest) {
        const text = real.call(this, file, ...rest);
        return String(file).endsWith('.xml') && typeof text === 'string' ? text.replace(/\r?\n/g, '\r\n') : text;
    });
    syncBuiltinESMExports();
    t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

    const defaults = profileDefaults('survival', { use_function_calling: true, use_brain_agent: true });
    for (const key of PROMPTS) {
        assert.equal(typeof defaults[key], 'string', key);
        assert.ok(defaults[key].includes('\n'), key);
        assert.equal(defaults[key].includes('\r'), false, `${key} keeps CR line ends`);
    }
});

test('the prompt files are kept with LF line ends on checkout', () => {
    const attributes = readFileSync(new URL('../.gitattributes', import.meta.url), 'utf8');
    assert.match(attributes, /^profiles\/defaults\/\*\*\/\*\.xml\s+text\s+eol=lf$/m);
});
