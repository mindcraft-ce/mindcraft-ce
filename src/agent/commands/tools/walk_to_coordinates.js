import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import BaseTool from '../base_tool.js';
import Property from '../property.js';
import { assertActionOwner, cancellable, onActionCleanup } from '../../action_context.js';
import { toolResult } from '../../tool_result.js';
import { isAir } from '../../../utils/mcdata.js';
import { blockSnapshot } from './block_state.js';

const number = (name, description, required=false) => new Property(name, description, 'number', required);
const point = p => ({x:Math.round(p.x*100)/100,y:Math.round(p.y*100)/100,z:Math.round(p.z*100)/100});

// End an unproductive walk before the global unstuck mode can replace it with
// moveAway, which may teleport in cheat mode. Small jitter is not progress.
export function watchWalkingProgress(bot, {stagnantMs=12000, intervalMs=500, now=Date.now}={}) {
    let last=bot.entity.position.clone(), updated=now(), timer;
    const promise=new Promise((_,reject)=>{
        timer=setInterval(()=>{
            const position=bot.entity.position;
            if (position.distanceTo(last)>=0.3) { last=position.clone(); updated=now(); }
            else if (now()-updated>=stagnantMs) reject(Object.assign(new Error('No walking progress; stopped at the current position.'),{code:'stuck'}));
        },intervalMs);
    });
    return {promise,stop:()=>clearInterval(timer)};
}

// The block the feet stand in. Standing on a block a little lower than full
// (farmland, dirt path, soul sand, mud, a chest) leaves the feet just under the
// next block up; that is the floor the bot reached. A slab or a bottom stair
// (half height) keeps its own cell.
export function feetBlock(position) {
    return new Vec3(Math.floor(position.x), Math.floor(position.y + 0.25), Math.floor(position.z));
}

// Walk to a goal as a player on foot would: no digging, placing, towering,
// parkour or sprinting, though doors open. The movement settings in place before
// come back however the walk ends. Resolves with what the pathfinder returns;
// rejects with its error, a 'stuck' error from the progress watch, or a timeout.
export async function walkOnFoot(bot, goal, timeoutMs) {
    const previous=bot.pathfinder.movements;
    const movements=new pf.Movements(bot);
    movements.canDig=false; movements.allow1by1towers=false; movements.allowParkour=false;
    movements.allowSprinting=false; movements.scafoldingBlocks=[]; movements.canOpenDoors=true;
    let cleaned=false, monitor;
    const cleanup=()=>{
        if (cleaned) return; cleaned=true;
        monitor?.stop();
        bot.pathfinder.setGoal(null);
        if (previous) bot.pathfinder.setMovements(previous);
    };
    const unregister=onActionCleanup(bot,cleanup);
    try {
        assertActionOwner(bot);
        bot.pathfinder.setMovements(movements);
        monitor=watchWalkingProgress(bot);
        return await cancellable(bot,()=>Promise.race([bot.pathfinder.goto(goal),monitor.promise]),timeoutMs,cleanup);
    } finally { cleanup(); unregister(); }
}

function nearbyObstacles(bot, target) {
    const p=bot.entity.position, dx=target.x-p.x, dz=target.z-p.z;
    const offsets = Math.abs(dx)>=Math.abs(dz)
        ? [[Math.sign(dx),0],[0,Math.sign(dz)]] : [[0,Math.sign(dz)],[Math.sign(dx),0]];
    const result=[], seen=new Set();
    for (const [ox,oz] of [[0,0],...offsets]) for (let dy=0;dy<=2;dy++) {
        const pos=new Vec3(Math.floor(p.x)+ox,Math.floor(p.y)+dy,Math.floor(p.z)+oz);
        const key=pos.toString(); if (seen.has(key)) continue; seen.add(key);
        // What the bot knows is there, through world.js's provider: under fair play, only what it touches or sees.
        const block=blockSnapshot(bot,pos);
        if (!block.loaded) result.push({position:point(pos),loaded:false,...(block.seen===false?{seen:false}:{})});
        else if (!isAir(block.name))
            result.push({position:point(pos),name:block.name,properties:block.properties});
    }
    return result;
}

class WalkToCoordinates extends BaseTool {
    constructor() {
        super('walkToCoordinates', 'Walk to a coordinate using normal collision-aware pathfinding, never teleporting even in cheat mode. Use for physically testing stairs, doors and routes; report a route as passable only after a successful walk. Does not break or place blocks; can open wooden doors. Reports actual position and nearby blocks on failure.',
            [number('x','Destination X coordinate.',true),number('y','Destination feet Y coordinate.',true),number('z','Destination Z coordinate.',true),
                number('closeness','Goal radius in blocks, 0 to 4 (default 0, requiring the destination block; use 0 to verify reaching an upper floor).'),
                number('timeoutMs','Maximum walking time in milliseconds, 1000 to 120000 (default 30000).')]);
    }
    async execute(agent,x,y,z,closeness=0,timeoutMs=30000) {
        if (Math.abs(x)>29999984||Math.abs(z)>29999984||y < -2048||y > 2048) throw new Error('Destination is outside valid world coordinates.');
        if (closeness<0||closeness>4||timeoutMs<1000||timeoutMs>120000) throw new Error('Invalid closeness or timeoutMs.');
        return await agent.actions.runAction('action:walkToCoordinates',async()=>{
            const bot=agent.bot, target=new Vec3(x,y,z), goalPos=target.floored();
            if (!bot.pathfinder) return toolResult('failed','Walking pathfinder is unavailable.','pathfinder_unavailable');
            if (!bot.blockAt(goalPos)) return toolResult('failed',`Destination is not loaded: ${JSON.stringify(point(goalPos))}.`,'unloaded');
            if (bot.physics?.gravity === 0) return toolResult('blocked','Bot is flying; land before testing a route on foot.','flying');
            const start=point(bot.entity.position), goal=new pf.goals.GoalNear(goalPos.x,goalPos.y,goalPos.z,closeness);
            let failure;
            try {
                await walkOnFoot(bot,goal,timeoutMs);
                assertActionOwner(bot);
            } catch (error) {
                assertActionOwner(bot);
                failure=error;
            }
            const actual=point(bot.entity.position), targetBlock=point(goalPos);
            const reached=goal.isEnd(feetBlock(bot.entity.position));
            const evidence={start,actual,target:targetBlock,closeness,reached};
            if (reached && !failure) return toolResult('ok',`Walk completed without teleporting: ${JSON.stringify(evidence)}`);
            evidence.nearbyBlocks=nearbyObstacles(bot,target);
            evidence.reason=failure?.message || 'The pathfinder stopped before reaching the goal.';
            return toolResult('failed',`Walking did not reach the goal: ${JSON.stringify(evidence)}`,['timeout','stuck'].includes(failure?.code)?failure.code:'unreachable');
        },{timeout:(timeoutMs+5000)/60000});
    }
}
export default WalkToCoordinates;
