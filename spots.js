// spots.js — interactive story spots on the mural.
// Each spot is a rectangle on the painting (in pixels of the 2400 x 1202 layer art).
// Aim the centre of the screen at a spot to highlight it; hold steady to play its clip, or tap it.
import * as THREE from 'three';

// ---- edit here: the three areas and their clips (each has its own slot, so separate clips can drop in later) ----
// A spot can cover several rectangles; they highlight and play together.
export const SPOTS = [
  { id: 'falls',  label: 'The falls and the lake shore', rects: [[230, 380, 1180, 650], [1180, 360, 1660, 870]], audio: 'audio/spot_falls.mp3' },
  { id: 'game',   label: 'The game',                     rects: [[0, 560, 935, 1195], [1170, 50, 1935, 715]], audio: 'audio/spot_game.mp3' },
  { id: 'engine', label: 'The O.F.D. engine',            rects: [[1330, 60, 2400, 1180]], audio: 'audio/spot_engine.mp3' },
];
// ---- edit here: which triggers are on ----
export const INTERACT = {
  tap: true,                 // tap a spot to play it (tap it again to stop)
  aim: true,                 // the spot under the centre of the screen highlights
  dwell: 1.2,                // seconds of holding the aim to play it; 0 turns hold-to-play off (highlight only)
  aimWhileNarrating: false,  // let hold-to-play fire while the main voiceover is playing
};
const ART_W = 2400;

const glowFrag = `
  uniform float uOn, uProg, uTime, uPlay; uniform vec2 uSize; varying vec2 vUv;
  float rbox(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
  void main(){
    vec2 p = (vUv - 0.5) * uSize;                       // mural units, centred
    float r = 0.025, w = 0.004;
    float d = rbox(p, uSize * 0.5 - 0.012, r);
    float edge = smoothstep(w, 0.0, abs(d));            // crisp outline
    float halo = exp(-max(d, 0.0) * 90.0) * step(0.0, d) * 0.5 + exp(-abs(d) * 160.0) * 0.4;
    float inner = (1.0 - smoothstep(-0.05, 0.0, d)) * 0.05;   // faint wash inside
    float pulse = 0.75 + 0.25 * sin(uTime * 4.0);
    // progress: the outline fills clockwise from the top while the aim is held
    float ang = atan(p.x, p.y) / 6.2831853 + 0.5;
    float filled = step(ang, uProg) * step(0.001, uProg);
    vec3 gold = vec3(0.98, 0.76, 0.27), cream = vec3(1.0, 0.96, 0.88);
    vec3 col = mix(gold, cream, filled * 0.8 + uPlay * 0.5);
    float a = (edge * (0.65 + 0.35 * filled) + halo * pulse + inner) * uOn;
    if (a < 0.003) discard;
    gl_FragColor = vec4(col, a);
  }`;

export function createSpots({ parent, aspect, camera, renderer, audio, ui }) {
  const items = SPOTS.flatMap(s => s.rects.map(rect => ({ ...s, rect })));
  const parts = items.map(s => {
    const [x0, y0, x1, y1] = s.rect;
    const w = (x1 - x0) / ART_W, h = (y1 - y0) / ART_W;
    const cx = (x0 + x1) / 2 / ART_W - 0.5, cy = aspect / 2 - (y0 + y1) / 2 / ART_W;
    const mat = new THREE.ShaderMaterial({
      uniforms: { uOn: { value: 0 }, uProg: { value: 0 }, uTime: { value: 0 }, uPlay: { value: 0 }, uSize: { value: new THREE.Vector2(w, h) } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: glowFrag, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.position.set(cx, cy, 0.09); mesh.renderOrder = 500; mesh.frustumCulled = false;
    parent.add(mesh);
    return { ...s, mesh, w, h, area: w * h, on: 0, prog: 0, corners: [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]] };
  });
  items.length = 0; items.push(...parts);

  let aimed = null, held = 0, cooldownId = null, showAll = 0, visible = false;
  const v = new THREE.Vector3();

  function screenBox(it) {        // projected bounding box in NDC
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const [dx, dy] of it.corners) {
      v.set(dx, dy, 0).applyMatrix4(it.mesh.matrixWorld).project(camera);
      x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
    }
    return { x0, y0, x1, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
  }
  function pick(nx, ny) {         // smallest spot containing this screen point (NDC)
    let best = null;
    for (const it of items) {
      const b = screenBox(it);
      if (nx >= b.x0 && nx <= b.x1 && ny >= b.y0 && ny <= b.y1) {
        const d = Math.hypot(nx - b.cx, ny - b.cy) + it.area * 0.5;
        if (!best || d < best.d) best = { it, d };
      }
    }
    return best && best.it;
  }

  function trigger(it) {
    if (audio.spotId === it.id) { audio.stopSpot(); return; }
    audio.playSpot(it.id, it.audio);
    cooldownId = it.id; held = 0;
  }

  // taps
  let down = null;
  addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; }, { passive: true });
  addEventListener('pointerup', e => {
    if (!INTERACT.tap || !visible || !down) return;
    if (e.target.closest && e.target.closest('button, #rotate, #landing')) return;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 18 || performance.now() - down.t > 600) return;
    const r = renderer.domElement.getBoundingClientRect();
    const it = pick(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    if (it) trigger(it);
  });

  function update(now, dt, { shown, narrating }) {
    visible = shown;
    if (!shown) { aimed = null; held = 0; for (const it of items) { it.on = 0; it.mesh.visible = false; } ui.caption(null); ui.reticle(null); return; }
    parent.updateMatrixWorld();
    const target = INTERACT.aim ? pick(0, 0) : null;
    if ((target && target.id) !== (aimed && aimed.id)) { held = 0; if (target && target.id !== cooldownId) cooldownId = null; }
    aimed = target;
    if (!target) cooldownId = null;
    const canDwell = INTERACT.aim && INTERACT.dwell > 0 && aimed && !audio.spotId && aimed.id !== cooldownId && (INTERACT.aimWhileNarrating || !narrating);
    held = canDwell ? held + dt : 0;
    if (canDwell && held >= INTERACT.dwell) trigger(aimed);
    showAll = Math.max(0, showAll - dt);
    for (const it of items) {
      const playing = audio.spotId === it.id;
      const isAimed = aimed && it.id === aimed.id;
      const want = playing ? 1 : isAimed ? (audio.spotId ? 0.45 : 0.9) : showAll > 0 ? 0.55 * Math.min(1, showAll) : 0;
      it.on += (want - it.on) * Math.min(1, dt * 8);
      const U = it.mesh.material.uniforms;
      U.uOn.value = it.on; U.uTime.value = now; U.uPlay.value = playing ? 1 : 0;
      U.uProg.value = playing ? 1 : isAimed && canDwell ? held / INTERACT.dwell : 0;
      it.mesh.visible = it.on > 0.01;
    }
    const playingIt = items.find(it => it.id === audio.spotId);
    if (playingIt) ui.caption(`<b>${playingIt.label}</b>` + (INTERACT.tap ? ' · tap it again to stop' : ''));
    else if (aimed) ui.caption(`<b>${aimed.label}</b> · ` + (canDwell ? 'hold steady to listen' : INTERACT.tap ? 'tap to listen' : ''));
    else if (showAll > 0) ui.caption(INTERACT.aim ? 'Aim at a highlight' + (INTERACT.tap ? ' or tap one' : '') + ' to hear its story' : 'Tap a highlight to hear its story');
    else ui.caption(null);
    ui.reticle(INTERACT.aim ? (canDwell ? held / INTERACT.dwell : aimed ? 0 : -1) : null);
  }

  // when the main voiceover ends, don't auto-play whatever happens to be under the centre: the aim has to move onto a spot first
  return { update, introduce(sec = 6) { showAll = sec; if (aimed) cooldownId = aimed.id; } };
}
