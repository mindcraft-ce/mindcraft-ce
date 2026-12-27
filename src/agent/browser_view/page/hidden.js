// The page in a tab nobody looks at.
//
// Each step of the bot or of a mob starts a short motion, which ends in one of the frames after it. A browser draws no
// frames for a hidden tab, so there each message that comes in ends the motions of the ones before it.

/**
 * @param {{onAny: (fn: () => void) => void}} socket - what the messages come in by
 * @param {{update: () => void}} viewer
 * @param {{hidden: boolean}} page - the document
 */
export function keepUpWhileHidden(socket, viewer, page) {
    socket.onAny(() => { if (page.hidden) viewer.update(); });
}
