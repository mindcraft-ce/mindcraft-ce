// Whether the optional packages the camera and the browser view draw with are installed. `npm ci
// --omit=optional` leaves them out, and a test that needs them is then skipped, with this as the reason. Use it
// as `{ skip: needsViewerPackages }`, and import what needs them only when it is false.
import { createRequire } from 'node:module';
import { VIEWER_PACKAGE_NAMES, VIEWER_PACKAGES } from '../../src/agent/vision/viewer_packages.js';

const require = createRequire(import.meta.url);

function installed() {
    try {
        for (const name of VIEWER_PACKAGE_NAMES) require.resolve(`${name}/package.json`);
        return true;
    } catch {
        return false;
    }
}

export const needsViewerPackages = installed()
    ? false
    : `needs the optional viewer packages (${VIEWER_PACKAGES}), which npm ci --omit=optional leaves out`;
