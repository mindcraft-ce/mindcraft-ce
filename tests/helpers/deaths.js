// A death as the server tells it to the bot: mineflayer's entityDead event, which mobs.js watches (watchDeaths).
// A test whose stand-in bot is not an event emitter tells of a death with dies(entity), before it takes the body
// away, as the server does.
import { EventEmitter } from 'node:events';
import { watchDeaths } from '../../src/agent/library/mobs.js';

const server = new EventEmitter();
watchDeaths(server);

export function dies(entity) {
    server.emit('entityDead', entity);
}
