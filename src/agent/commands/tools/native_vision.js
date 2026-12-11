import path from 'node:path';
import { Vec3 } from 'vec3';
import pf from 'mineflayer-pathfinder';
import BaseTool from '../base_tool.js';
import Property from '../property.js';
import { cancellable, assertActionOwner, onActionCleanup } from '../../action_context.js';
import { toolResult } from '../../tool_result.js';
import { watchWalkingProgress } from './walk_to_coordinates.js';

const number = (name, description, required = false) => new Property(name, description, 'number', required);
const orientation = [
    number('targetX', 'Target world X coordinate.'), number('targetY', 'Target world Y coordinate.'), number('targetZ', 'Target world Z coordinate.'),
    number('yaw', 'Mineflayer yaw in radians (0 faces -Z, positive rotates towards -X).'),
    number('pitch', 'Mineflayer pitch in radians (positive looks up, between -pi/2 and pi/2).'),
];

function validateOrientation(targetX, targetY, targetZ, yaw, pitch) {
    const targets = [targetX, targetY, targetZ];
    if (targets.some(v => v !== undefined) && targets.some(v => v === undefined)) throw new Error('Specify all three target coordinates.');
    if (targets[0] !== undefined && (yaw !== undefined || pitch !== undefined)) throw new Error('Target coordinates and yaw/pitch are mutually exclusive.');
    if ((yaw === undefined) !== (pitch === undefined)) throw new Error('Specify both yaw and pitch.');
    if (pitch !== undefined && Math.abs(pitch) > Math.PI / 2) throw new Error('Pitch must be between -pi/2 and pi/2 radians.');
}

async function capture(agent, targetX, targetY, targetZ, yaw, pitch, requestedPosition) {
    const bot = agent.bot, interpreter = agent.vision_interpreter, camera = interpreter?.camera;
    if (!camera) {
        const cameraError = interpreter?.cameraError;
        const error = new Error(cameraError ? `Camera unavailable: ${cameraError.message}` : 'Camera unavailable.');
        if (cameraError?.code) error.code = cameraError.code;
        throw error;
    }
    validateOrientation(targetX, targetY, targetZ, yaw, pitch);
    if (targetX !== undefined) await cancellable(bot, () => bot.lookAt(new Vec3(targetX, targetY, targetZ), true), 5000);
    else if (yaw !== undefined) await cancellable(bot, () => bot.look(yaw, pitch, true), 5000);
    await cancellable(bot, () => new Promise(resolve => setTimeout(resolve, 300)), 2000);
    assertActionOwner(bot);
    const filename = await cancellable(bot, () => camera.capture(), 25000);
    assertActionOwner(bot);
    const pos = bot.entity.position;
    const pose = camera.lastPose || {actualPosition:{x:pos.x,y:pos.y,z:pos.z},
        cameraPosition:{x:pos.x,y:pos.y+bot.entity.height,z:pos.z}, yaw:bot.entity.yaw, pitch:bot.entity.pitch,
        timestamp:Date.now()};
    const metadata = {requestedPosition,...pose,width:camera.width,height:camera.height,screenshotId:filename};
    return toolResult('ok', `First-person screenshot from the bot's own camera. Pose: ${JSON.stringify(metadata)}`,
        null, {metadata, attachments:[{type:'image',mimeType:'image/jpeg',path:path.join(interpreter.fp, `${filename}.jpg`)}]});
}

class ObservePosition extends BaseTool {
    constructor() { super('observePosition', 'Capture the actual first-person RGB view from the bot position, including after a separate move. Provide targetX, targetY and targetZ to look at a world position before capturing, or omit orientation to capture the current view. The image enters the model context when native vision is configured.', orientation); }
    async execute(agent, ...args) {
        validateOrientation(...args);
        return await agent.actions.runAction('action:observePosition', () => capture(agent, ...args), {timeout: 0.6});
    }
}

class ObserveFrom extends BaseTool {
    constructor() { super('observeFrom', 'Walk to a world coordinate without digging or placing blocks, then capture a first-person RGB view. If unreachable, choose another viewpoint or move separately before using observePosition. Screenshots enter the model context when native vision is configured.',
        [number('x','Destination X.',true), number('y','Destination Y.',true), number('z','Destination Z.',true), ...orientation,
            number('closeness','Maximum distance from destination, 0.5 to 8 blocks (default 2).'), number('timeoutMs','Movement timeout in milliseconds, 1000 to 120000 (default 30000).')]); }
    async execute(agent, x, y, z, targetX, targetY, targetZ, yaw, pitch, closeness = 2, timeoutMs = 30000) {
        validateOrientation(targetX,targetY,targetZ,yaw,pitch);
        if (Math.abs(x) > 29999984 || Math.abs(z) > 29999984 || y < -2048 || y > 2048) throw new Error('Destination is outside valid world coordinates.');
        if (closeness < 0.5 || closeness > 8 || timeoutMs < 1000 || timeoutMs > 120000) throw new Error('Invalid closeness or timeoutMs.');
        return await agent.actions.runAction('action:observeFrom', async () => {
            const bot = agent.bot;
            if (!bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)))) throw new Error('Destination chunk is not loaded.');
            const previous = bot.pathfinder.movements;
            const movements = new pf.Movements(bot);
            movements.canDig=false; movements.allow1by1towers=false; movements.allowParkour=false;
            movements.allowSprinting=false; movements.scafoldingBlocks=[]; movements.canOpenDoors=true;
            let cleaned=false, monitor;
            const cleanup=()=>{
                if(cleaned) return;
                cleaned=true;
                monitor?.stop();
                bot.pathfinder.setGoal(null);
                if(previous) bot.pathfinder.setMovements(previous);
            };
            const unregister=onActionCleanup(bot,cleanup);
            try {
                assertActionOwner(bot);
                if(bot.interrupt_code) throw new Error('Movement interrupted.');
                bot.pathfinder.setMovements(movements);
                let moved;
                // The unstuck mode leaves this action alone (it may teleport in
                // cheat mode), so stop a walk that stops moving here instead.
                monitor=watchWalkingProgress(bot);
                try { moved=await cancellable(bot,()=>Promise.race([bot.pathfinder.goto(new pf.goals.GoalNear(x,y,z,closeness)),monitor.promise]),timeoutMs,cleanup); }
                catch(error) {
                    assertActionOwner(bot);
                    const failure=new Error(`Could not reach the viewpoint without digging or placing blocks: ${error.message}. Choose another viewpoint or move separately, then use observePosition.`,{cause:error});
                    if(error?.code) failure.code=error.code;
                    throw failure;
                }
                assertActionOwner(bot);
                if(moved===false||bot.interrupt_code) throw new Error('Movement interrupted.');
            } finally { cleanup(); unregister(); }
            assertActionOwner(bot);
            const p = bot.entity.position;
            if (Math.hypot(p.x-x,p.y-y,p.z-z) > closeness + 1) throw new Error(`Could not reach destination; actual position is ${p.x}, ${p.y}, ${p.z}.`);
            const result = await capture(agent,targetX,targetY,targetZ,yaw,pitch,{x,y,z});
            const actual = result.metadata.actualPosition;
            if (Math.hypot(actual.x-x,actual.y-y,actual.z-z) > closeness + 1)
                throw new Error('Bot moved away from the requested viewpoint before the screenshot was rendered.');
            return result;
        }, {timeout:(timeoutMs + 30000)/60000});
    }
}

class ObservePlayer extends BaseTool {
    constructor() { super('observePlayer', 'Capture the actual first-person RGB view looking at a player or in their viewing direction. The camera remains at the bot, not the player. To see where a player is looking, use mode with directly; use mode at to look at the player.',
        [new Property('playerName','Player name.','string',true), new Property('mode','"at" looks at player; "with" matches their direction.','string',true)]); }
    async execute(agent, playerName, mode) {
        if (!playerName.trim() || !['at','with'].includes(mode)) throw new Error('Provide a playerName and mode "at" or "with".');
        return await agent.actions.runAction('action:observePlayer', async () => {
            const player = agent.bot.players[playerName]?.entity;
            if (!player) throw new Error(`Player ${playerName} is not visible or is offline.`);
            if (mode === 'with') return await capture(agent,undefined,undefined,undefined,player.yaw,player.pitch);
            return await capture(agent,player.position.x,player.position.y + player.height,player.position.z);
        }, {timeout:0.6});
    }
}

export const visionTools = [new ObservePosition(), new ObserveFrom(), new ObservePlayer()];
