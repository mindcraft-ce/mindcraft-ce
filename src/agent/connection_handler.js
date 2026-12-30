import { sendOutputToServer } from './mindserver_proxy.js';

// Definitions of error types, keywords, and full human-readable messages. One that isn't fatal can pass by itself, so
// it is worth trying again later.
const ERROR_DEFINITIONS = {
    'name_conflict': {
        keywords: ['name_taken', 'duplicate_login', 'already connected', 'already logged in', 'username is already'],
        msg: 'Name Conflict: The name is already in use or you are already logged in.',
        isFatal: true
    },
    'access_denied': {
        keywords: ['whitelist', 'not white-listed', 'banned', 'suspended', 'verify'],
        msg: 'Access Denied: You are not whitelisted or banned.',
        isFatal: true
    },
    'server_full': {
        keywords: ['server is full', 'full server', 'server_full'],
        msg: 'Connection Failed: The server is full.',
        isFatal: false
    },
    'modded_client_required': {
        keywords: ['fabric loader', 'fabric api', 'registry entry namespaces'],
        msg: 'Modded Server Incompatibility: The server requires client-side mod support that Mindcraft cannot provide.',
        isFatal: true
    },
    'version_mismatch': {
        keywords: ['outdated client', 'outdated server', 'incompatible version', 'version mismatch'],
        msg: 'Version Mismatch: Client and server versions do not match.',
        isFatal: true
    },
    'maintenance': {
        keywords: ['maintenance', 'updating', 'closed', 'restarting', 'shutdown'],
        msg: 'Connection Failed: Server is under maintenance or restarting.',
        isFatal: false
    },
    'throttled': {
        keywords: ['throttled'],
        msg: 'Connection Throttled: The server refused a login so soon after the last one. Wait a few seconds before reconnecting.',
        isFatal: false
    },
    'network_error': {
        keywords: ['timeout', 'timed out', 'timedout', 'connection lost', 'reset', 'epipe', 'refused', 'keepalive', 'unreach', 'ehostdown', 'enotfound', 'eai_again'],
        msg: 'Network Error: Connection timed out or was lost.',
        isFatal: false
    },
    'behavior': {
        keywords: ['flying', 'spam', 'speed'],
        msg: 'Kicked: Removed from server due to flying, spamming, or invalid movement.',
        isFatal: true
    }
};

// Helper to log messages to console (once) and MindServer.
export const log = (agentName, msg) => {
    // Use console.error for visibility in terminal
    console.error(msg);
    try { sendOutputToServer(agentName || 'system', msg); } catch (_) {}
};

// A value as the game's NBT holds it is wrapped as {type, value}; this is the value inside.
function unwrapNbt(value) {
    while (value && typeof value === 'object' && !Array.isArray(value) &&
        'type' in value && 'value' in value && Object.keys(value).length === 2) {
        value = value.value;
    }
    return value;
}

// The words of a chat text component: its text, then a translation's key and its arguments, then the
// "extra" pieces that follow it. The component may come as JSON, or as NBT, where each value is wrapped.
// A translation can't be looked up here, so its key is shown as it is.
function componentText(component, depth = 0) {
    component = unwrapNbt(component);
    if (component === null || component === undefined || depth > 8) return '';
    if (typeof component === 'string') return component;
    if (typeof component !== 'object') return String(component);
    if (Array.isArray(component)) return component.map(part => componentText(part, depth + 1)).join('');
    const own = [componentText(component.text, depth + 1)];
    if (component.translate !== undefined) {
        const args = unwrapNbt(component.with);
        own.push([component.translate, ...(Array.isArray(args) ? args : [])]
            .map(part => componentText(part, depth + 1)).filter(Boolean).join(' '));
    }
    return own.filter(Boolean).join(' ') + componentText(component.extra, depth + 1);
}

// The text of a disconnect reason, in the server's own words and case. A kick reason is chat text: a
// string, a JSON text component (sometimes still in a string), or the same component as NBT. An Error,
// from a connection that failed, gives its name and message, or its code when it has no message (as when each of a
// name's addresses refused the connection). Anything else is shown as JSON.
export function reasonText(reason) {
    if (reason instanceof Error) return `${reason.name}: ${reason.message || reason.code || ''}`;
    let component = reason;
    if (typeof reason === 'string') {
        if (!/^\s*[[{]/.test(reason)) return reason;
        try { component = JSON.parse(reason); } catch (_) { return reason; }
    }
    const text = componentText(component).replace(/\s+/g, ' ').trim();
    if (text) return text;
    try { return JSON.stringify(reason) ?? String(reason); } catch (_) { return String(reason); }
}

// Analyzes the kick reason and returns a full, human-readable sentence.
export function parseKickReason(reason) {
    if (!reason) return { type: 'unknown', msg: 'Unknown reason (Empty)', isFatal: true };

    const text = reasonText(reason);
    const raw = text.toLowerCase();

    // Search for keywords in definitions
    for (const [type, def] of Object.entries(ERROR_DEFINITIONS)) {
        if (def.keywords.some(k => raw.includes(k))) {
            console.error(`Disconnected: ${text}`);
            return { type, msg: def.msg, isFatal: def.isFatal };
        }
    }

    return { type: 'other', msg: `Disconnected: ${text}`, isFatal: true };
}

// Centralized handler for disconnections.
export function handleDisconnection(agentName, reason) {
    const { type, msg, isFatal } = parseKickReason(reason);
    
    // Format: [LoginGuard] Error Message
    const finalMsg = `[LoginGuard] ${msg}`;
    
    // Only call log once (it handles console printing)
    log(agentName, finalMsg);
    
    return { type, msg: finalMsg, isFatal };
}

// Validates name format.
export function validateNameFormat(name) {
    if (!name || !/^[a-zA-Z0-9_]{3,16}$/.test(name)) {
        return { 
            success: false, 
            // Added [LoginGuard] prefix here for consistency
            msg: `[LoginGuard] Invalid name '${name}'. Must be 3-16 alphanumeric/underscore characters.` 
        };
    }
    return { success: true };
}
