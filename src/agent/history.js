import { writeFileSync, readFileSync, mkdirSync, existsSync, renameSync } from 'fs';
import settings from './settings.js';


export class History {
    constructor(agent) {
        this.agent = agent;
        this.name = agent.name;
        this.memory_fp = `./bots/${this.name}/memory.json`;
        this.full_history_fp = undefined;

        mkdirSync(`./bots/${this.name}/histories`, { recursive: true });

        this.turns = [];
        // Chunks taken out of turns whose summary isn't in memory yet. save() writes them back in front of
        // turns, so a process that exits while a summary is being written (cleanKill doesn't wait for it)
        // still keeps them.
        this.summarizing = [];
        // Compactions run one at a time: add() callers do not all await it, and two summaries at once
        // read the same old memory and the later one to finish threw the other's away.
        this.compacting = Promise.resolve();

        // Natural language memory as a summary of recent messages + previous memory
        this.memory = '';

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
        if (!new_memory || new_memory.trim().length === 0) {
            console.warn('Memory summary came back empty, keeping the old memory.');
            return this.memory;
        }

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

    async compact() {
        if (this.turns.length < this.max_messages) return;
        let chunk = this.turns.splice(0, this.summary_chunk_size);
        while (this.turns.length > 0 && this.turns[0].role === 'assistant')
            chunk.push(this.turns.shift()); // remove until turns starts with system/user message

        this.summarizing.push(chunk);
        let stored = false;
        try {
            const memory = await this.summarizeMemories(chunk.map(({ role, content }) => ({ role, content })));
            // clear() may have emptied the history while the summary was being written.
            if (!this.summarizing.includes(chunk)) return;
            this.memory = memory;
            console.log("Memory updated to: ", this.memory);
            this.appendFullHistory(chunk);
            stored = true;
        } catch (error) {
            // Keep the turns for the next attempt (save() still writes summarizing if the process exits now).
            if (this.summarizing.includes(chunk) && !stored) this.turns.unshift(...chunk);
            throw error;
        } finally {
            const index = this.summarizing.indexOf(chunk);
            if (index !== -1) this.summarizing.splice(index, 1);
        }
    }

    async add(name, content) {
        let role = 'assistant';
        if (name === 'system') {
            role = 'system';
        }
        else if (name !== this.name) {
            role = 'user';
            content = `${name}: ${content}`;
        }
        this.turns.push({role, content, time: Date.now()});

        if (this.turns.length >= this.max_messages) {
            const first = !(this.compaction_pending > 0);
            this.compaction_pending = (this.compaction_pending ?? 0) + 1;
            // Start the first compaction synchronously, as before (a turn taken out of context right away), and
            // queue any overlapping ones behind the chain so only one mutates memory/full_history at a time.
            const started = first
                ? this.compact()
                : (this.compacting ?? Promise.resolve()).then(() => this.compact());
            const tracked = started
                .catch(err => console.error('Error compacting history:', err))
                .finally(() => { this.compaction_pending = Math.max(0, (this.compaction_pending ?? 1) - 1); });
            this.compacting = tracked;
            await tracked;
        }
    }

    async save() {
        try {
            const data = {
                memory: this.memory,
                turns: [...this.summarizing.flat(), ...this.turns],
                self_prompting_state: this.agent.self_prompter.state,
                self_prompt: this.agent.self_prompter.isStopped() ? null : this.agent.self_prompter.prompt,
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
        this.summarizing = [];
        this.memory = '';
    }
}
