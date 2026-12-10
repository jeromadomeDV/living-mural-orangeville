// spots.js — interactive story spots on the mural.
// Each spot is a group of mural layers. Aim the centre of the screen at one and its outline traces around those
// layers (fading away quickly once you aim elsewhere); hold steady to play its clip, or tap it.
import * as THREE from 'three';

// ---- edit here: the areas, which layers they trace, and their clips ----
// `pick` is the colour channel of layers/spots_pick.png that marks the area (0 = red, 1 = green, 2 = blue).
export const SPOTS = [
  { id: 'falls',  label: 'The falls and the lake shore', layers: ['falls_rocks', 'lake_hill'],                      pick: 0, audio: 'audio/spot_falls.mp3' },
  { id: 'game',   label: 'The game',                     layers: ['viking', 'girl_stick', 'boy', 'raptor', 'ball'], pick: 1, audio: 'audio/spot_game.mp3' },
  { id: 'engine', label: 'The O.F.D. engine',            layers: ['truck', 'fireman', 'bucket', 'girl_right'],      pick: 2, audio: 'audio/spot_engine.mp3' },
];
// ---- edit here: which triggers are on ----
export const INTERACT = {
  tap: true,                 // tap a spot to play it (tap it again to stop)
  aim: true,                 // the spot under the centre of the screen traces its outline
  dwell: 1.2,                // seconds of holding the aim to play it; 0 turns hold-to-play off (outline only)
  aimWhileNarrating: false,  // let hold-to-play fire while the main voiceover is playing
};
const ART_W = 2400, PICK_SCALE = 0.25;   // pick mask is 600 x 300 for the 2400 x 1202 art

export async function createSpots({ parent, mural, camera, renderer, audio, ui, base = './' }) {
  const aspect = mural.aspect;
  // pick mask
  const img = new Image(); img.src = base + 'layers/spots_pick.png'; await img.decode();
  const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
  const cx2 = cv.getContext('2d', { willReadFrequently: true }); cx2.drawImage(img, 0, 0);
  const mask = cx2.getImageData(0, 0, cv.width, cv.height).data;

  const items = SPOTS.map(s => ({ ...s, amt: 0, flash: 0 }));
  let aimed = null, held = 0, cooldownId = null, visible = false;
  const ray = new THREE.Raycaster(), plane = new THREE.Plane(), hit = new THREE.Vector3(), inv = new THREE.Matrix4(), ndc = new THREE.Vector2();

  function pick(nx, ny) {        // which spot is under this screen point (NDC)?
    parent.updateMatrixWorld();
    plane.setFromNormalAndCoplanarPoint(new THREE.Vector3(0, 0, 1).transformDirection(parent.matrixWorld), new THREE.Vector3().setFromMatrixPosition(parent.matrixWorld));
    ray.setFromCamera(ndc.set(nx, ny), camera);
    if (!ray.ray.intersectPlane(plane, hit)) return null;
    hit.applyMatrix4(inv.copy(parent.matrixWorld).invert());
    const px = Math.floor((hit.x + 0.5) * ART_W * PICK_SCALE), py = Math.floor((aspect / 2 - hit.y) * ART_W * PICK_SCALE);
    if (px < 0 || py < 0 || px >= cv.width || py >= cv.height) return null;
    const o = (py * cv.width + px) * 4;
    let best = null, bv = 127;
    for (const it of items) { const val = mask[o + it.pick]; if (val > bv) { bv = val; best = it; } }
    return best;
  }

  function trigger(it) {
    if (audio.spotId === it.id) { audio.stopSpot(); return; }
    audio.playSpot(it.id, it.audio);
    it.flash = 1; cooldownId = it.id; held = 0;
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

  let hint = 0;
  function update(now, dt, { shown, narrating }) {
    visible = shown;
    if (!shown) {
      aimed = null; held = 0;
      for (const it of items) { it.amt = 0; it.flash = 0; for (const n of it.layers) mural.state.edges[n] = 0; }
      ui.caption(null); ui.reticle(null); return;
    }
    const target = INTERACT.aim ? pick(0, 0) : null;
    if ((target && target.id) !== (aimed && aimed.id)) { held = 0; if (target && target.id !== cooldownId) cooldownId = null; }
    aimed = target;
    if (!target) cooldownId = null;
    const canDwell = INTERACT.aim && INTERACT.dwell > 0 && aimed && !audio.spotId && aimed.id !== cooldownId && (INTERACT.aimWhileNarrating || !narrating);
    held = canDwell ? held + dt : 0;
    if (canDwell && held >= INTERACT.dwell) trigger(aimed);
    hint = Math.max(0, hint - dt);
    for (const it of items) {
      it.flash = Math.max(0, it.flash - dt / 0.7);
      const want = Math.max(aimed && it.id === aimed.id ? 1 : 0, Math.min(1, it.flash));
      // in fast, out fast: the trace only lingers while you're aimed at it
      it.amt += (want - it.amt) * Math.min(1, dt * (want > it.amt ? 14 : 7));
      for (const n of it.layers) mural.state.edges[n] = it.amt;
    }
    const playingIt = items.find(it => it.id === audio.spotId);
    if (aimed && aimed !== playingIt) ui.caption(`<b>${aimed.label}</b> · ` + (canDwell ? 'hold steady to listen' : INTERACT.tap ? 'tap to listen' : ''));
    else if (playingIt) ui.caption(`<b>${playingIt.label}</b>` + (INTERACT.tap ? ' · tap it again to stop' : ''));
    else if (hint > 0) ui.caption(INTERACT.aim ? 'Aim at part of the mural' + (INTERACT.tap ? ' or tap it' : '') + ' to hear its story' : 'Tap part of the mural to hear its story');
    else ui.caption(null);
    ui.reticle(INTERACT.aim ? (canDwell ? held / INTERACT.dwell : 0) : null);
  }

  return {
    update,
    // when the main voiceover ends: trace all three once, briefly, and don't auto-play whatever is under the centre
    introduce(sec = 6) { hint = sec; for (const it of items) it.flash = 1.6; if (aimed) cooldownId = aimed.id; }
  };
}
