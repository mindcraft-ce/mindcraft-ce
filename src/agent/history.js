import { writeFileSync, readFileSync, mkdirSync, existsSync, renameSync } from 'fs';
import settings from './settings.js';
import { selfPrompterOf } from './self_prompting/points.js';

// A memory this long, in characters, is not expected to shrink to less than a third from one summary to the next.
const LONG_MEMORY = 1500;
const SHORT_SUMMARIES_REFUSED = 2; // in a row
const EARLIER_MEMORIES_KEPT = 10;

export class History {
    constructor(agent) {
        this.agent = agent;
        this.name = agent.name;
        this.memory_fp = `./bots/${this.name}/memory.json`;
        this.earlier_memories_fp = `./bots/${this.name}/earlier_memories.json`;
        this.full_history_fp = undefined;

        mkdirSync(`./bots/${this.name}/histories`, { recursive: true });

        this.turns = [];
        // Compaction runs in the background, one at a time: two summaries at once would read the same old
        // memory, and the later one to finish would throw the other's away. compacting settles when the
        // current run is over (it never rejects).
        this.compaction_running = false;
        this.compacting = Promise.resolve();

        // Natural language memory as a summary of recent messages + previous memory
        this.memory = '';
        this.short_summaries = 0; // refused in a row, for having lost most of the memory

        this.takeSettings();
    }

    /** How much is kept, as the settings have it now. */
    takeSettings() {
        // Maximum number of messages to keep in context before saving chunk to memory
        this.max_messages = settings.max_messages ?? 15;

        // Length the model is asked to keep its memory summary under
        this.max_memory_chars = settings.max_memory_chars ?? 4000;

        // Number of messages to remove from current history and save into memory
        const percent_to_compact = 0.75;
        this.summary_chunk_size = Math.max(1, Math.floor(this.max_messages * percent_to_compact));
        // chunking reduces expensive calls to promptMemSaving and appendFullHistory
        // and improves the quality of the memory summary
    }

    // a turn is kept with the time it was added, for the records. The model gets its role and content only
    getHistory() { // expects an Examples object
        return this.turns.map(({ role, content }) => JSON.parse(JSON.stringify({ role, content })));
    }

    async summarizeMemories(turns) {
        console.log("Storing memories...");
        const new_memory = await this.agent.prompter.promptMemSaving(turns);
        // An empty summary is a failed one: the turns it was for must stay until a real summary takes them.
        if (typeof new_memory !== 'string' || new_memory.trim().length === 0)
            throw new Error('Memory summary came back empty');
        if (this.losesMemory(new_memory)) {
            this.short_summaries++;
            throw new Error(`Memory summary came back with ${new_memory.length} characters for a memory of ${this.memory.length}, so most of it would be lost`);
        }
        this.short_summaries = 0;

        let memory = new_memory;
        // the model is asked for max_memory_chars. models tend to overshoot a little, and cutting right at the
        // limit they were given would lose the end of nearly every summary, which is the newest information
        const cutoff = Math.round(this.max_memory_chars * 1.5);
        if (memory.length > cutoff) {
            memory = memory.slice(0, cutoff);
            memory += `...(Memory truncated to ${cutoff} chars. Compress it more next time)`;
        }

        return memory;
    }

    // Whether a summary is far shorter than the long memory it would replace: the model wrote something else than that memory
    // and the news. One that comes back short again and again is taken: a memory may be meant to shrink, and the turns can't
    // wait forever.
    losesMemory(summary) {
        const expected = Math.min(this.memory.length, this.max_memory_chars);
        return expected > LONG_MEMORY && summary.length < expected / 3 && this.short_summaries < SHORT_SUMMARIES_REFUSED;
    }

    // Keeps a memory that is being replaced among the last few on disk, where a person can read it or take it back from.
    keepEarlierMemory(memory) {
        try {
            const earlier = existsSync(this.earlier_memories_fp) ? JSON.parse(readFileSync(this.earlier_memories_fp, 'utf8')) : [];
            const kept = [...(Array.isArray(earlier) ? earlier : []), { replaced_at: Date.now(), memory }].slice(-EARLIER_MEMORIES_KEPT);
            const temporary = `${this.earlier_memories_fp}.${process.pid}.tmp`;
            writeFileSync(temporary, JSON.stringify(kept, null, 2), 'utf8');
            renameSync(temporary, this.earlier_memories_fp);
        } catch (error) {
            console.warn(`The earlier memory of ${this.name} could not be kept:`, error.message);
        }
    }

    appendFullHistory(to_store) {
        if (this.full_history_fp === undefined) {
            // Locale-independent name: 2026-12-17T19-56-20-123Z.json (see bot_history.js startedAt).
            const string_timestamp = new Date().toISOString().replace(/[:.]/g, '-');
            this.full_history_fp = `./bots/${this.name}/histories/${string_timestamp}.json`;
            writeFileSync(this.full_history_fp, '[]', 'utf8');
        }
        try {
            const data = readFileSync(this.full_history_fp, 'utf8');
            let full_history = JSON.parse(data);
            full_history.push(...to_store);
            writeFileSync(this.full_history_fp, JSON.stringify(full_history, null, 4), 'utf8');
        } catch (err) {
            console.error(`Error reading ${this.name}'s full history file: ${err.message}`);
        }
    }

    // Summarizes the oldest turns into memory. They stay in turns until their summary is stored, so a prompt
    // built meanwhile still sees them, save() still writes them, and a failed or empty summary loses nothing.
    // Returns whether a summary was stored.
    async compact() {
        if (this.turns.length < this.max_messages) return false;
        // Take summary_chunk_size turns, plus any assistant turns right after them, so the context left
        // behind starts with a system or user message.
        let size = Math.min(this.summary_chunk_size, this.turns.length);
        while (size < this.turns.length && this.turns[size].role === 'assistant') size++;
        const chunk = this.turns.slice(0, size);

        const memory = await this.summarizeMemories(chunk.map(({ role, content }) => ({ role, content })));
        // clear() or load() may have replaced the turns while the summary was being written.
        if (!chunk.every((turn, i) => this.turns[i] === turn)) return false;
        this.turns.splice(0, size);
        if (this.memory) this.keepEarlierMemory(this.memory);
        this.memory = memory;
        console.log("Memory updated to: ", this.memory);
        this.appendFullHistory(chunk);
        return true;
    }

    // Starts compacting in the background unless a run is already going; that run checks the length again
    // after each summary, so turns added meanwhile are compacted by it.
    startCompaction() {
        if (this.compaction_running) return;
        this.compaction_running = true;
        this.compacting = this.compactWhileFull();
    }

    // The turns were saved as they were added, before their summary: once one is stored, memory.json is saved
    // again, or it would keep the summarized turns, which are in the full history now, and the old memory.
    async compactWhileFull() {
        let compacted = false;
        try {
            while (this.turns.length >= this.max_messages)
                compacted = await this.compact() || compacted;
        } catch (error) {
            // A failed summary is tried again when the next turn is added, not in a loop here.
            console.error('Error compacting history:', error);
        } finally {
            this.compaction_running = false;
        }
        if (compacted) {
            try { await this.save(); } catch (error) { /* save() says why; the next turn saves again */ }
        }
    }

    // Stores a turn. It does not wait for a summary: compaction runs in the background.
    add(name, content) {
        let role = 'assistant';
        if (name === 'system') {
            role = 'system';
        }
        else if (name !== this.name) {
            role = 'user';
            content = `${name}: ${content}`;
        }
        this.turns.push({role, content, time: Date.now()});

        if (this.turns.length >= this.max_messages) this.startCompaction();
    }

    async save() {
        try {
            const data = {
                memory: this.memory,
                turns: this.turns,
                self_prompting_state: selfPrompterOf(this.agent).state,
                self_prompt: selfPrompterOf(this.agent).isStopped() ? null : selfPrompterOf(this.agent).prompt,
                last_sender: this.agent.last_sender,
                saved_places: this.agent.memory_bank?.getJson?.(),
                agent_system: this.agent.agentSystem?.snapshot()
            };
            const temporary = `${this.memory_fp}.${process.pid}.tmp`;
            writeFileSync(temporary, JSON.stringify(data, null, 2));
            renameSync(temporary, this.memory_fp);
            console.log('Saved memory to:', this.memory_fp);
        } catch (error) {
            console.error('Failed to save history:', error);
            throw error;
        }
    }

    load() {
        try {
            if (!existsSync(this.memory_fp)) {
                console.log('No memory file found.');
                return null;
            }
            const data = JSON.parse(readFileSync(this.memory_fp, 'utf8'));
            if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Memory file must contain an object');
            this.memory = typeof data.memory === 'string' ? data.memory : '';
            this.turns = Array.isArray(data.turns) ? data.turns.filter(t => t && ['system','user','assistant'].includes(t.role) && typeof t.content === 'string') : [];
            if (data.saved_places && typeof data.saved_places === 'object' && !Array.isArray(data.saved_places))
                this.agent.memory_bank?.loadJson?.(data.saved_places);
            this.agent.agentSystem?.restore(data.agent_system, this.getHistory());
            console.log('Loaded memory:', this.memory);
            return data;
        } catch (error) {
            console.error('Failed to load history:', error);
            const backup = `${this.memory_fp}.corrupt-${Date.now()}`;
            try { renameSync(this.memory_fp, backup); console.warn('Preserved unreadable memory at:', backup); }
            catch (backupError) { console.warn('Could not preserve unreadable memory:', backupError.message); }
            this.clear();
            return null;
        }
    }

    clear() {
        this.turns = [];
        this.memory = '';
    }
}
