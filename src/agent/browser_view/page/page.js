// The page itself: draws what the bot's side sends (view_server.js) from where the bot's eyes are.
import * as THREE from 'three';
import { io } from 'socket.io-client';
import { Viewer } from 'prismarine-viewer/viewer/lib/viewer.js';
import { keepUpWhileHidden } from './hidden.js';

// Each worker keeps the world and the block models, and two keep up with a walking bot.
const WORKERS = 2;

const status = document.getElementById('status');
const say = words => { status.textContent = words; status.hidden = !words; };

const renderer = new THREE.WebGLRenderer();
renderer.setPixelRatio(window.devicePixelRatio || 1);
document.body.appendChild(renderer.domElement);
const viewer = new Viewer(renderer, WORKERS);

function fit() {
    viewer.camera.aspect = window.innerWidth / window.innerHeight;
    viewer.camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', fit);
fit();

function draw() {
    window.requestAnimationFrame(draw);
    viewer.update();
    renderer.render(viewer.scene, viewer.camera);
}
draw();

const socket = io({ path: `${window.location.pathname}socket.io` });
viewer.listen(socket);
keepUpWhileHidden(socket, viewer, document);
// Sent first on every connection, so a page that lost the bot and found it again starts afresh.
socket.on('view', ({ assets }) => {
    viewer.world.setVersion(assets);
    viewer.entities.clear();
    say('');
});
socket.on('position', ({ pos, yaw, pitch }) => viewer.setFirstPersonCamera(pos, yaw, pitch));
socket.on('disconnect', () => say('The bot is gone. The view comes back with it.'));
