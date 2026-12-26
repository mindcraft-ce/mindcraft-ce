import { cosineSimilarity, isValidEmbedding } from '../../utils/math.js';
import { getSkillDocs, getSkillSignatures } from './index.js';
import { wordOverlapScore } from '../../utils/text.js';

function docSummary(doc) {
    return doc.split('\n').slice(0, 2).join(' ');
}

export class SkillLibrary {
    constructor(agent, embedding_model = null) {
        this.agent = agent;
        this.embedding_model = embedding_model ?? null;
        this.skill_docs_embeddings = {};
        this.skill_docs = null;
        this.skill_signatures = {};
        this.always_show_skills = ['skills.placeBlock', 'skills.wait', 'skills.breakBlockAt'];
        this.always_show_skills_docs = {};
        this.waiting = false; // for room below a usage limit, to rank the docs by meaning
    }

    async initSkillLibrary() {
        const skillDocs = getSkillDocs();
        this.skill_docs = skillDocs;
        this.skill_signatures = getSkillSignatures();
        await this.embedSkillDocs();
        this.always_show_skills_docs = {};
        for (const skillName of this.always_show_skills) {
            this.always_show_skills_docs[skillName] = this.skill_docs.find(doc => doc.includes(skillName));
        }
    }

    async embedSkillDocs() {
        const skillDocs = this.skill_docs;
        this.skill_docs_embeddings = {};
        this.waiting = false;
        if (this.embedding_model) {
            try {
                const func_name_descs = skillDocs.map(docSummary);
                let embeddings;
                if (typeof this.embedding_model.embedMany === 'function') {
                    embeddings = await this.embedding_model.embedMany(func_name_descs);
                } else {
                    embeddings = await Promise.all(
                        func_name_descs.map(desc => this.embedding_model.embed(desc))
                    );
                }
                if (
                    !Array.isArray(embeddings) ||
                    embeddings.length !== skillDocs.length ||
                    embeddings.some(e => !isValidEmbedding(e) || e.length !== embeddings[0].length)
                ) {
                    throw new Error('Invalid skill doc embeddings.');
                }
                skillDocs.forEach((doc, index) => {
                    this.skill_docs_embeddings[doc] = embeddings[index];
                });
            } catch (error) {
                this.skill_docs_embeddings = {};
                // A usage limit says nothing of the model: it is asked again once there is room.
                this.waiting = String(error?.code ?? '').startsWith('budget_');
                console.warn(this.waiting ? 'The usage limit holds the embedding model back, using word-overlap for now.' : 'Error with embedding model, using word-overlap instead.');
                if (!this.waiting) this.embedding_model = null;
            }
        }
    }

    getAllSkillDocs() {
        return Promise.resolve(this.skill_docs);
    }

    async getRelevantSkillDocs(message, select_num) {
        if (!message) // use filler message if none is provided
            message = '(no message)';
        const skillDocs = this.skill_docs ?? [];
        let skill_doc_similarities;

        if (select_num === -1) {
            skill_doc_similarities = skillDocs.map(doc_key => ({
                doc_key,
                similarity_score: 0
            }));
        } else if (!(select_num > 0)) {
            skill_doc_similarities = [];
        } else {
            let latest_message_embedding = null;
            if (this.waiting) await this.embedSkillDocs();
            if (this.embedding_model && !this.waiting) {
                try {
                    const candidate = await this.embedding_model.embed(message);
                    if (isValidEmbedding(candidate)) {
                        latest_message_embedding = candidate;
                    } else {
                        console.warn('Error with embedding model, using word-overlap instead.');
                    }
                } catch (error) {
                    console.warn('Error with embedding model, using word-overlap instead.');
                }
            }

            const canUseEmbeddings = latest_message_embedding !== null && skillDocs.every(doc =>
                isValidEmbedding(this.skill_docs_embeddings[doc]) &&
                this.skill_docs_embeddings[doc].length === latest_message_embedding.length
            );

            if (canUseEmbeddings) {
                skill_doc_similarities = skillDocs
                    .map(doc_key => ({
                        doc_key,
                        similarity_score: cosineSimilarity(latest_message_embedding, this.skill_docs_embeddings[doc_key])
                    }))
                    .sort((a, b) => b.similarity_score - a.similarity_score);
            } else {
                skill_doc_similarities = skillDocs
                    .map(doc_key => ({
                        doc_key,
                        similarity_score: wordOverlapScore(message, docSummary(doc_key))
                    }))
                    .sort((a, b) => b.similarity_score - a.similarity_score);
            }
        }

        const length = skill_doc_similarities.length;
        if (select_num === -1 || select_num > length) {
            select_num = length;
        } else if (!(select_num > 0)) {
            select_num = 0;
        }
        // Get initial docs from similarity scores
        const selected_docs = new Set(skill_doc_similarities.slice(0, select_num).map(doc => doc.doc_key));

        // Add always show docs
        Object.values(this.always_show_skills_docs || {}).forEach(doc => {
            if (doc) {
                selected_docs.add(doc);
            }
        });

        let relevant_skill_docs = '#### RELEVANT CODE DOCS ###\nThe following functions are available to use:\n';
        relevant_skill_docs += Array.from(selected_docs).join('\n### ');

        // list the rest by signature so the agent still knows they exist
        const other_signatures = this.skill_docs
            .filter(doc => !selected_docs.has(doc))
            .map(doc => this.skill_signatures[doc.split('\n')[0]])
            .filter(signature => signature);
        if (other_signatures.length > 0) {
            relevant_skill_docs += '\n### Other available functions, with their full docs left out:\n' + other_signatures.join('\n');
        }

        console.log('Selected skill docs:', Array.from(selected_docs).map(doc => {
            const first_line_break = doc.indexOf('\n');
            return first_line_break > 0 ? doc.substring(0, first_line_break) : doc;
        }));
        return relevant_skill_docs;
    }
}
