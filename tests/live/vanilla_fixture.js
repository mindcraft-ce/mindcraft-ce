import {spawn} from 'node:child_process';
import {mkdirSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import path from 'node:path';
// Clears away the worlds of earlier runs (see the helper).
import {pruneTestWorlds} from '../helpers/test_worlds.js';
import {once} from 'node:events';
// The server goes with the script that started it, however the script ends (see the helper).
import {assertPortFree,pruneLeftoverServers,releaseOnExit} from '../helpers/test_servers.js';
import {GAME_VERSION,TEST_JAVA} from '../helpers/game_version.js';
export const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export async function waitFor(check,timeout=30000,detail=()=> '') {
    const started=Date.now();
    while(!check()) {
        if(Date.now()-started>timeout) throw new Error(`Timed out: ${detail()}`);
        await delay(50);
    }
}
export async function vanillaFixture(port=55918) {
    await pruneLeftoverServers();await assertPortFree(port);
    const dir=path.resolve(`server_data/agent-verification-${Date.now()}-${port}`);
    pruneTestWorlds();
    const jar=path.resolve(process.env.MC_TEST_SERVER_JAR||'server_data/local-test/server.jar');
    if(!existsSync(jar)) throw new Error(`Set MC_TEST_SERVER_JAR to a Minecraft Java ${GAME_VERSION} server jar`);
    mkdirSync(dir,{recursive:true});writeFileSync(path.join(dir,'eula.txt'),'eula=true\n');
    writeFileSync(path.join(dir,'server.properties'),`server-ip=127.0.0.1\nserver-port=${port}\nonline-mode=false\nenforce-secure-profile=false\nlevel-type=minecraft:flat\ngenerate-structures=false\ngamemode=survival\ndifficulty=peaceful\nspawn-protection=0\nview-distance=3\nsimulation-distance=3\nmax-tick-time=120000\npause-when-empty-seconds=0\n`);
    const server=spawn(TEST_JAVA,
        ['-Djava.net.preferIPv4Stack=true','-Xms256M','-Xmx1G','-jar',jar,'nogui'],{cwd:dir,stdio:['pipe','pipe','pipe']});
    releaseOnExit(server,dir);
    let log='',failed=null,closed=false;server.stdout.on('data',data=>{log+=data;});server.stderr.on('data',data=>{log+=data;});
    server.once('error',error=>{failed=error;});server.once('close',()=>{closed=true;});
    // A server that doesn't start is stopped and its folder removed, so it holds neither its port nor the disk,
    // and the error says why it didn't start.
    try {
        await waitFor(()=>log.includes('Done (')||failed!==null||closed,90000,()=>log.slice(-1800));
        if(!log.includes('Done (')) throw new Error(`The test server ended before it started (${failed?.message??`exit code ${server.exitCode}`}): ${log.slice(-1800)}`);
    } catch(error) {
        if(server.pid&&server.exitCode===null&&server.signalCode===null) {server.kill('SIGKILL');await once(server,'exit');}
        rmSync(dir,{recursive:true,force:true,maxRetries:5});
        throw error;
    }
    return {dir,port,get log(){return log;},command:async text=>{server.stdin.write(`${text}\n`);await delay(180);},
        stop:async()=>{
            if(server.exitCode!==null) return;
            server.stdin.write('stop\n');const timer=setTimeout(()=>server.kill('SIGTERM'),15000);
            await once(server,'exit');clearTimeout(timer);
        }};
}
