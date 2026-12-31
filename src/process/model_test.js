// The process a model is tried in for the MindServer page (src/mindcraft/try_models.js). A provider's library is
// loaded here and goes with it, a request that hangs can be ended, and the bot's settings are in place as they are in
// a bot's process. It is sent { settings, models: [{ setting, given }] }, and sends back each result as it comes.
import { setSettings } from '../agent/settings.js';

process.once('message', async ({ settings, models }) => {
    setSettings(settings);
    const { testModel } = await import('../models/model_test.js');
    const pricing = settings.profile?.model_pricing ?? settings.model_pricing ?? null;
    for (const { setting, given } of models) process.send({ setting, ...await testModel(given, { pricing }) });
    process.disconnect();
});
