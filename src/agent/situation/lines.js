// How things stand with the bot, in the words of someone who looked and judged: the bag is nearly full, there are two
// pieces of food left, night falls in three minutes. The raw numbers are in the bot's stats and inventory already; here
// the judging is done for the model. Only what is worth acting on is said, and nothing when nothing is, so that a line
// means something when it comes.
import { NIGHT_ENDS, NIGHT_FALLS } from '../library/night.js';
import { whereFrom } from '../library/where.js';

// Few enough that one more stop to mine or gather fills the bag.
const FEW_SLOTS = 4;
// About two meals.
const FEW_PIECES = 4;
// Past this, going back is a walk to plan for.
const HOME_FAR = 32;
const TICKS_A_MINUTE = 1200;
// Time to get home or build a shelter before dark.
const SOON = 3 * TICKS_A_MINUTE;

const amount = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
// Never "0 minutes": the last half minute is said as one.
const minutesIn = ticks => Math.max(1, Math.round(ticks / TICKS_A_MINUTE));

/**
 * @param {object} now
 * @param {number|null} now.freeSlots - empty slots in the bag, or null when that is not known or doesn't matter
 * @param {number|null} now.food - pieces of food carried, or null when it doesn't matter
 * @param {number|null} [now.timeOfDay] - in ticks
 * @param {boolean} [now.timeStandsStill] - whether the server keeps its clock stopped, so night neither comes nor goes
 * @param {string} now.dimension
 * @param {{name: string, left: number}[]} now.worn - tools on their last uses
 * @param {{x: number, y: number, z: number}} now.here
 * @param {{name: string, x: number, y: number, z: number}|null} now.home
 * @returns {string[]}
 */
export function situationLines({ freeSlots, food, timeOfDay, timeStandsStill = false, dimension, worn, here, home }) {
    const lines = [];
    if (freeSlots === 0) lines.push('Your bag is full.');
    else if (freeSlots !== null && freeSlots <= FEW_SLOTS) lines.push(`Your bag is nearly full: ${amount(freeSlots, 'slot')} left.`);
    if (food === 0) lines.push('You carry no food.');
    else if (food !== null && food <= FEW_PIECES) lines.push(`You have ${amount(food, 'piece')} of food left.`);
    // The Nether and the End have a clock and no night.
    if (dimension === 'overworld' && Number.isFinite(timeOfDay)) {
        if (timeOfDay >= NIGHT_FALLS && timeOfDay < NIGHT_ENDS) {
            const left = minutesIn(NIGHT_ENDS - timeOfDay);
            lines.push(timeStandsStill ? 'It is night.' : `It is night, for about ${left} more ${left === 1 ? 'minute' : 'minutes'}.`);
        } else if (!timeStandsStill && timeOfDay < NIGHT_FALLS && NIGHT_FALLS - timeOfDay <= SOON) {
            lines.push(`It will be night in about ${amount(minutesIn(NIGHT_FALLS - timeOfDay), 'minute')}.`);
        }
    }
    if (worn.length) lines.push(`About to break: ${worn.map(({ name, left }) => `${name} (${amount(left, 'use')} left)`).join(', ')}.`);
    if (home && Math.hypot(home.x - here.x, home.z - here.z) > HOME_FAR) lines.push(`Your ${home.name} is ${whereFrom(here, home)}.`);
    return lines;
}
