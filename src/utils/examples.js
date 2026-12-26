import { cosineSimilarity, isValidEmbedding } from './math.js';
import { stringifyTurns, wordOverlapScore } from './text.js';

export class Examples {
    /**
     * @param {object|null} model - the embedding model that ranks them; null for word overlap.
     * @param {number} select_num - how many to give at a time.
     * @param {(example: object[]) => string|null} lacks - what an example needs that is not there (a command), or
     *     null when it may be given. Asked each time some are chosen, so another takes the place of one that may not.
     */
    constructor(model = null, select_num = 2, lacks = () => null) {
        this.examples = [];
        this.model = model ?? null;
        this.select_num = select_num;
        this.lacks = lacks;
        this.reported = false;
        this.embeddings = {};
        this.waiting = false; // for room below a usage limit, to rank them by meaning
    }

    turnsToText(turns) {
        let messages = '';
        for (const turn of (turns || [])) {
            if (turn.role !== 'assistant') {
                const content = Array.isArray(turn.content)
                    ? turn.content
                        .filter(part => typeof part?.text === 'string')
                        .map(part => part.text)
                        .join('\n')
                    : String(turn.content ?? '');
                messages += content.substring(content.indexOf(':') + 1).trim() + '\n';
            }
        }
        return messages.trim();
    }

    async load(examples) {
        this.examples = Array.isArray(examples) ? examples : [];
        await this.embedAll();
    }

    async embedAll() {
        this.embeddings = {};
        this.waiting = false;
        if (!this.model) return; // Early return if no embedding model

        if (!(this.select_num > 0) || this.examples.length === 0)
            return;

        try {
            const turn_texts = this.examples.map(example => this.turnsToText(example));
            let embeddings;
            if (typeof this.model.embedMany === 'function') {
                embeddings = await this.model.embedMany(turn_texts);
            } else {
                embeddings = await Promise.all(turn_texts.map(turn_text => this.model.embed(turn_text)));
            }
            if (
                !Array.isArray(embeddings) ||
                embeddings.length !== turn_texts.length ||
                embeddings.some(e => !isValidEmbedding(e) || e.length !== embeddings[0].length)
            ) {
                throw new Error('Invalid example embeddings.');
            }
            turn_texts.forEach((turn_text, index) => {
                this.embeddings[turn_text] = embeddings[index];
            });
        } catch (err) {
            this.embeddings = {};
            // A usage limit says nothing of the model: it is asked again once there is room.
            this.waiting = String(err?.code ?? '').startsWith('budget_');
            console.warn(this.waiting ? 'The usage limit holds the embedding model back, using word-overlap for now.' : 'Error with embedding model, using word-overlap instead.');
            if (!this.waiting) this.model = null;
        }
    }

    async getRelevant(turns) {
        if (!(this.select_num > 0) || this.examples.length === 0)
            return [];

        const turn_text = this.turnsToText(turns);
        let embedding = null;
        if (this.waiting) await this.embedAll();
        if (this.model && !this.waiting) {
            try {
                const candidate = await this.model.embed(turn_text);
                if (isValidEmbedding(candidate)) {
                    embedding = candidate;
                } else {
                    console.warn('Error with embedding model, using word-overlap instead.');
                }
            } catch (err) {
                console.warn('Error with embedding model, using word-overlap instead.');
            }
        }

        const canUseEmbeddings = embedding !== null && this.examples.every(example => {
            const vec = this.embeddings[this.turnsToText(example)];
            return isValidEmbedding(vec) && vec.length === embedding.length;
        });

        const ranked = this.usable();
        if (canUseEmbeddings) {
            ranked.sort((a, b) =>
                cosineSimilarity(embedding, this.embeddings[this.turnsToText(b)]) -
                cosineSimilarity(embedding, this.embeddings[this.turnsToText(a)])
            );
        } else {
            ranked.sort((a, b) =>
                wordOverlapScore(turn_text, this.turnsToText(b)) -
                wordOverlapScore(turn_text, this.turnsToText(a))
            );
        }
        const selected = ranked.slice(0, this.select_num);
        return JSON.parse(JSON.stringify(selected)); // deep copy
    }

    /** The examples that may be given now. The first time, says which are left out and for want of what. */
    usable() {
        const left_out = [];
        const usable = this.examples.filter(example => {
            const missing = this.lacks(example);
            if (missing) left_out.push(`  ${missing}: "${String(example[0]?.content ?? '').slice(0, 80)}"`);
            return !missing;
        });
        if (left_out.length > 0 && !this.reported)
            console.warn(`Example chats left out, for commands this agent doesn't have or can't use:\n${left_out.join('\n')}`);
        this.reported = true;
        return usable;
    }

    async createExampleMessage(turns) {
        const selected_examples = await this.getRelevant(turns);

        console.log('selected examples:');
        for (const example of selected_examples) {
            console.log('Example:', example[0]?.content);
        }

        let msg = 'Examples of how to respond:\n';
        for (let i = 0; i < selected_examples.length; i++) {
            const example = selected_examples[i];
            msg += `Example ${i + 1}:\n${stringifyTurns(example)}\n\n`;
        }
        return msg;
    }
}