import 'ses';

// This sets up the secure environment
// We disable some of the taming to allow for more flexibility

// For configuration, see https://github.com/endojs/endo/blob/master/packages/ses/docs/lockdown.md

let lockeddown = false;
export function lockdown() {
  if (lockeddown) return;

  // `ses` installs lockdown on globalThis. Call it explicitly here so this
  // wrapper does not recursively call itself.
  globalThis.lockdown({
    // basic devex and quality of life improvements
    localeTaming: 'unsafe',
    consoleTaming: 'unsafe',
    errorTaming: 'unsafe',
    stackFiltering: 'verbose',
    // allow eval outside of created compartments.
    // Deliberate CE choice: mineflayer's protodef dependency compiles schemas
    // with eval, and its Ajv-based validation uses new Function. Switching this
    // to 'no-eval' makes protodef fail to compile (SES_NO_EVAL) and breaks bot
    // connections. Generated code still cannot reach host eval/Function from
    // the compartment (SES rejects constructor escape and no eval is endowed).
    evalTaming: 'unsafeEval',
  });

  lockeddown = true;
}

export const makeCompartment = (endowments = {}) => {
  return new globalThis.Compartment({
    // provide untamed Math, Date, etc
    Math,
    Date,
    harden: () => { throw new Error('harden is not available in generated code'); },
    // standard endowments
    ...endowments
  });
};
