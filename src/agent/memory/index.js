// World memory's public face: what code outside src/agent/memory/ may use of it.
//
// Code elsewhere imports from this file, or from the two files that only know about blocks (`kinds.js`, what a
// chest, a door or a crop is, and `block_state.js`, block states as named properties), which run nothing and can
// be imported from anywhere. Every other file in the folder is memory's own, and may change shape without notice.
//
// At run time, the memory open for an agent is its handle, `agent.worldMemory` (see installWorldMemory): ask its
// questions (handle.js) rather than importing anything, so that a module works the same with world memory off.

// World memory as a module of the agent (src/agent/modules.js).
export { worldMemory as default } from './install.js';

// Turning it on for an agent by hand.
export { installWorldMemory, attachWorldMemory, RECORDING_RULES } from './install.js';
// The pieces, for a host that puts them together its own way: the store, and the recorder that fills it from what
// the bot sees. Such a host tells the recorder of the containers the bot opens (`recorder.opened`), which the
// module does for an agent; the recorder does not wrap the bot's openBlock itself.
export { openMemory } from './store.js';
export { createRecorder } from './recorder.js';
// The commands that ask it, for the command list, and how they put what the bot remembers into words.
export { memoryList, ago, namePlace, placesText, recallText } from './commands.js';
