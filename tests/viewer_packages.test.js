// A viewer load that fails says "not installed" only when one of the optional packages is what's missing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { missingViewerPackage, viewerLoadError } from '../src/agent/vision/viewer_packages.js';

const notFound = (code, message) => Object.assign(new Error(message), { code });

test('a viewer package missing from the install reads as not installed', () => {
    const imported = notFound('ERR_MODULE_NOT_FOUND', "Cannot find package 'three' imported from /app/src/agent/vision/camera.js");
    assert.equal(missingViewerPackage(imported), 'three');
    assert.equal(missingViewerPackage(notFound('MODULE_NOT_FOUND', "Cannot find module 'canvas'\nRequire stack:\n- /app/x.js")), 'canvas');
    assert.equal(missingViewerPackage(notFound('MODULE_NOT_FOUND', "Cannot find module 'prismarine-viewer/viewer'")), 'prismarine-viewer');
    const error = viewerLoadError(imported, 'vision');
    assert.equal(error.code, 'viewer_not_installed');
    assert.match(error.message, /^vision needs the optional packages .* which are not installed \(Cannot find package 'three'/);
    assert.match(error.message, /npm install, without --omit=optional/);
});

test('any other load failure is reported as one, not as a missing install', () => {
    const cases = [
        Object.assign(new Error('The module canvas.node was compiled against a different Node.js version'), { code: 'ERR_DLOPEN_FAILED' }),
        new TypeError("Cannot read properties of undefined (reading 'WebGLRenderer')"),
        notFound('ERR_MODULE_NOT_FOUND', "Cannot find module '/app/src/agent/vision/helper.js' imported from /app/src/agent/vision/camera.js"),
        notFound('ERR_MODULE_NOT_FOUND', "Cannot find package 'some-canvas-thing' imported from /app/x.js"),
    ];
    for (const cause of cases) {
        assert.equal(missingViewerPackage(cause), null, cause.message);
        const error = viewerLoadError(cause, 'render_bot_view');
        assert.equal(error.code, 'viewer_load_failed');
        assert.equal(error.cause, cause);
        assert.match(error.message, /^render_bot_view could not load the packages it draws with \(/);
        assert.doesNotMatch(error.message, /not installed|--omit=optional/);
    }
});
