// A camera that cannot start, at once or a moment later: what the agent has left.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setSettings } from '../../src/agent/settings.js';
import { VisionInterpreter } from '../../src/agent/vision/vision_interpreter.js';

const settle = () => new Promise(resolve => setImmediate(resolve));

/** A camera class for the interpreter: `fails(options)` answers how one goes wrong ("made", "later") or null. */
function cameras(fails) {
    const made = [];
    class Camera {
        constructor(_bot, _fp, options) {
            const how = fails(options);
            if (how === 'made') throw new Error('no context');
            this.native = !!options?.nativeVision;
            this.closed = 0;
            this.ready = how === 'later' ? Promise.reject(new Error('no textures')) : Promise.resolve();
            made.push(this);
        }
        close() { this.closed++; }
    }
    return { made, load: () => Camera };
}
function interpreterWith(t, native, fails) {
    for (const method of ['log', 'warn', 'error']) t.mock.method(console, method, () => {});
    t.after(() => setSettings({}));
    setSettings({ allow_vision: true, native_vision: native, fair_play: 'off' });
    const { made, load } = cameras(fails);
    return { made, interpreter: new VisionInterpreter({ name: 'Andy', bot: {}, prompter: { profile: {} } }, load) };
}

for (const how of ['made', 'later']) {
    const when = how === 'made' ? 'as it is made' : 'while it finishes starting';
    test(`native vision's camera failing ${when} leaves the look commands a camera of their own`, async t => {
        const { interpreter } = interpreterWith(t, true, options => options?.nativeVision ? how : null);
        await settle();
        assert.ok(interpreter.cameraError, 'so the look commands are listed again, and the native tools say why');
        assert.equal(interpreter.camera, undefined);
        assert.equal(interpreter.legacyCamera?.native, false);
    });

    test(`the look commands' camera failing ${when} is kept as the reason`, async t => {
        const { interpreter } = interpreterWith(t, false, () => how);
        await settle();
        assert.equal(interpreter.camera, undefined);
        assert.throws(() => interpreter._legacyCapture(), /Camera unavailable: no (context|textures)/);
    });
}

test('a camera that fails after the module has left the agent is not replaced', async t => {
    const { interpreter, made } = interpreterWith(t, true, options => options?.nativeVision ? 'later' : null);
    interpreter.close();
    await settle();
    assert.equal(made.length, 1);
});
