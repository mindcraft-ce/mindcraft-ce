// Whether the optional packages the camera and the browser view draw with are installed. `npm ci
// --omit=optional` leaves them out, and a test that needs them is then skipped, with this as the reason. Use it
// as `{ skip: needsViewerPackages }`, and import what needs them only when it is false.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function installed() {
    try {
        for (const name of ['prismarine-viewer', 'three', 'canvas', 'node-canvas-webgl']) require.resolve(`${name}/package.json`);
        return true;
    } catch {
        return false;
    }
}

export const needsViewerPackages = installed()
    ? false
    : 'needs the optional viewer packages (prismarine-viewer, three, canvas, node-canvas-webgl), which npm ci --omit=optional leaves out';
