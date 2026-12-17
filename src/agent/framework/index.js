// The framework's public face: what a module, and the code that hosts modules, imports of it.
export { defineModule } from './module.js';
export { defineSlot, definePipeline, defineRegistry, Refusal } from './points.js';
export { createKernel, kernelOf, ask, run, LIFETIMES } from './kernel.js';
export { followBot } from './bot_lifetimes.js';
export { kernelFor, runAlone, runTogether } from './alone.js';
export { loadExtraModules, EXTRA_MODULES_DIR } from './extra_modules.js';
export { createScope } from './scope.js';
