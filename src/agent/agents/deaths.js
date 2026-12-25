// What the agent system does about a death: once the bot is back in the world, the Brain is told of it and of the job
// it cut short, and decides what comes next. Deaths that follow close on each other are told together.
const SETTLE_MS = 5000; // how long the bot has to stay alive before the Brain is asked what to do
const LONGEST_WAIT_MS = 15000; // from the first respawn, however often it dies meanwhile

export class Deaths {
    /** @param {(what: {times: number, cut: object|null}) => void} tell - called once per run of deaths */
    constructor(tell, { now = Date.now } = {}) {
        this.tell = tell;
        this.now = now;
        this.forget();
    }

    /** Drops what is waiting to be told. */
    forget() {
        clearTimeout(this.timer);
        this.timer = null;
        this.times = 0;
        this.cut = null;
        this.alive = true;
        this.backSince = null;
    }

    /** The bot has died. `cut` is the job that was in hand, or null. */
    died(cut) {
        clearTimeout(this.timer);
        this.timer = null;
        this.alive = false;
        this.times++;
        this.cut = cut ?? this.cut;
    }

    /** The bot has spawned, after a death or not: a change of dimension is a spawn too. */
    respawned() {
        if (this.alive) return;
        this.alive = true;
        this.backSince ??= this.now();
        const wait = Math.max(0, Math.min(SETTLE_MS, this.backSince + LONGEST_WAIT_MS - this.now()));
        this.timer = setTimeout(() => {
            const { times, cut } = this;
            this.forget();
            this.tell({ times, cut });
        }, wait);
        this.timer.unref?.();
    }
}

/** A run of deaths in words. Where and how the bot died is in the conversation already, noted as it happened. */
export function deathNews({ times, cut }) {
    return [
        `You died${times > 1 ? ` ${times} times in a row` : ''}, and are back.`,
        cut ? `The job it cut short: ${cut.objective}` : null,
        'What you carried was dropped where you died, unless this world keeps it. Look at your health, what you have now and the time of day, then decide what comes next.',
    ].filter(Boolean).join('\n');
}
