// The packages the camera and the browser view draw with, an optional install: `npm ci --omit=optional` leaves
// them out. A load that fails is told apart: a package left out of the install is "not installed", with how to
// put it in; anything else (a native build made for another Node, an error in the code loaded) is a load
// failure, with its own message.

export const VIEWER_PACKAGE_NAMES = Object.freeze(['prismarine-viewer', 'three', 'canvas', 'node-canvas-webgl', 'esbuild', 'events', 'fflate']);
export const VIEWER_PACKAGES = `${VIEWER_PACKAGE_NAMES.slice(0, -1).join(', ')} and ${VIEWER_PACKAGE_NAMES.at(-1)}`;

// The codes Node gives a module it can't find: `require` and `import`.
const NOT_FOUND = new Set(['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND']);
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The viewer package a load error says is missing, or null when the error is anything else. Only a package
 * named whole in the message counts (`canvas`, or a path inside it such as `three/examples/...`), so a missing
 * file of the code being loaded is a load failure.
 * @param {Error} error
 * @returns {string|null}
 */
export function missingViewerPackage(error) {
    if (!NOT_FOUND.has(error?.code)) return null;
    const message = String(error.message ?? '');
    return VIEWER_PACKAGE_NAMES.find(name => new RegExp(`['"]${escape(name)}(/[^'"]*)?['"]`).test(message)) ?? null;
}

/**
 * The error to report for a viewer load that failed, for what needs it (as "vision" or "render_bot_view").
 * Code `viewer_not_installed` when a package is missing, `viewer_load_failed` otherwise; the first line of the
 * cause is in the message either way.
 * @param {Error} cause
 * @param {string} what
 * @returns {Error}
 */
export function viewerLoadError(cause, what) {
    const detail = String(cause?.message ?? cause).split('\n')[0];
    const missing = missingViewerPackage(cause);
    const error = missing
        ? new Error(`${what} needs the optional packages ${VIEWER_PACKAGES}, which are not installed (${detail}). Install them with npm install, without --omit=optional.`)
        : new Error(`${what} could not load the packages it draws with (${detail}).`);
    error.code = missing ? 'viewer_not_installed' : 'viewer_load_failed';
    error.cause = cause;
    return error;
}
