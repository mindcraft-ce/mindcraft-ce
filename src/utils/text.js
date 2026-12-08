export function stringifyTurns(turns) {
    let res = '';
    for (let turn of turns) {
        if (turn.role === 'assistant') {
            res += `\nYour output:\n${turn.content}`;
        } else if (turn.role === 'system') {
            res += `\nSystem output: ${turn.content}`;
        } else {
            res += `\nUser input: ${turn.content}`;
        
        }
    }
    return res.trim();
}

export function toSinglePrompt(turns, system=null, stop_seq='***', model_nickname='assistant') {
    let prompt = system ? `${system}${stop_seq}` : '';
    let role = '';
    turns.forEach((message) => {
        role = message.role;
        if (role === 'assistant') role = model_nickname;
        prompt += `${role}: ${message.content}${stop_seq}`;
    });
    if (role !== model_nickname) // if the last message was from the user/system, add a prompt for the model. otherwise, pretend we are extending the model's own message
        prompt += model_nickname + ": ";
    return prompt;
}

function _getWords(text) {
    return text.replace(/[^a-zA-Z ]/g, '').toLowerCase().split(' ');
}

export function wordOverlapScore(text1, text2) {
    const words1 = _getWords(text1);
    const words2 = _getWords(text2);
    const intersection = words1.filter(word => words2.includes(word));
    return intersection.length / (words1.length + words2.length - intersection.length);
}

// ensures stricter turn order and roles:
// - system messages are treated as user messages and prefixed with SYSTEM:
// - combines repeated messages from users
// - separates repeat assistant messages with filler user messages
// This function is intentionally pure: callers can safely reuse their original
// history after provider-specific formatting.
export function strictFormat(turns) {
    let prev_role = null;
    const messages = [];
    const filler = () => ({role: 'user', content: '_'});

    for (const source of turns) {
        const msg = {
            ...source,
            content: typeof source.content === 'string' ? source.content.trim() : source.content,
        };

        if (msg.role === 'system') {
            msg.role = 'user';
            msg.content = 'SYSTEM: ' + msg.content;
        }

        if (msg.role === prev_role && msg.role === 'assistant') {
            messages.push(filler());
            messages.push(msg);
        }
        else if (msg.role === prev_role) {
            const index = messages.length - 1;
            messages[index] = {
                ...messages[index],
                content: messages[index].content + '\n' + msg.content,
            };
        }
        else {
            messages.push(msg);
        }
        prev_role = msg.role;
    }

    if (messages.length > 0 && messages[0].role !== 'user') {
        messages.unshift(filler()); // anthropic requires user message to start
    }
    if (messages.length === 0) {
        messages.push(filler());
    }
    return messages;
}

// What takes the place of a '/' that would start a piece of chat: a slash that looks the same and runs nothing.
const PLAIN_SLASH = '∕';

/**
 * mineflayer sends a chat message that doesn't start with '/' in pieces: one per line, and each line cut
 * every `limit` characters. A piece that starts with '/' reaches the server as a command, and so does one
 * that starts with spaces and then '/' on Java servers before 1.19, which trim a chat message before they
 * look at it. This swaps each such '/' for one that looks the same, so what the bot says never runs a
 * command partway through. A swap adds no characters, so the cuts stay where they are. A message that
 * starts with '/' is sent whole, as the command it is, and is left alone.
 */
export function keepChatPiecesPlain(message, limit = 256) {
    if (message.startsWith('/') || !(limit > 0)) return message;
    return message.split('\n').map(line => {
        let kept = '';
        for (let i = 0; i < line.length; i += limit) kept += line.substring(i, i + limit).replace(/^(\s*)\//, `$1${PLAIN_SLASH}`);
        return kept;
    }).join('\n');
}
