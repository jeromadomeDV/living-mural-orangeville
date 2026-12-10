// mural.js v2 — layered "living mural" in three.js.
// Units: mural width = 1, centred on the origin, +y up, +z toward the viewer.
// Shared by the AR page (inside a stabilised anchor) and the browser preview.
import * as THREE from 'three';

const ease = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const clamp01 = t => Math.min(1, Math.max(0, t));

async function loadTexture(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('Could not load ' + url);
  const img = await createImageBitmap(await res.blob(), { imageOrientation: 'flipY', premultiplyAlpha: 'none' });
  const tex = new THREE.Texture(img);
  tex.flipY = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.needsUpdate = true;
  return tex;
}

// Shared vertex logic: depth (z), size compensation and the virtual camera move.
const camChunk = `
  uniform float uK, uD, uVx, uVy, uPush;
  vec3 placeVertex(vec3 p, float zBase, float bleed){
    float z = zBase * uK;
    float s = (uD - z) / uD * (1.0 + bleed * uK);
    float par = z / uD;
    float pushS = 1.0 + uPush * par * 3.0;
    return vec3(p.x * s * pushS - uVx * par * 1.6, p.y * s * pushS - uVy * par * 1.6, z);
  }`;

const groundShader = {
  vertex: camChunk + `
    attribute float aDepth; uniform float uBleed; varying vec2 vUv; varying float vHaze;
    void main(){ vUv = uv; vHaze = clamp(-aDepth / 0.34, 0.0, 1.0) * uK; gl_Position = projectionMatrix * modelViewMatrix * vec4(placeVertex(position, aDepth, uBleed), 1.0); }`,
  fragment: `
    uniform sampler2D map; uniform float opacity; varying vec2 vUv; varying float vHaze;
    void main(){ vec4 c = texture2D(map, clamp(vUv, 0.001, 0.999), vHaze * 0.6);
      c.rgb = mix(c.rgb, vec3(0.86, 0.9, 0.95), vHaze * 0.12); c.a *= opacity; gl_FragColor = c;
      #include <colorspace_fragment>
    }`
};

const fallsFrag = `
  uniform sampler2D map; uniform sampler2D flow; uniform float time; uniform float opacity;
  varying vec2 vUv;
  float h(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
  float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
    return mix(mix(h(i),h(i+vec2(1,0)),f.x), mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x), f.y); }
  void main(){
    float m = texture2D(flow, vUv).r;
    float wob = (n(vec2(vUv.x*140.0, vUv.y*18.0 + time*2.2)) - 0.5) * 0.006 * m;
    vec4 c = texture2D(map, vUv + vec2(wob*0.3, wob));
    float streak = smoothstep(0.6, 0.95, n(vec2(vUv.x*220.0, vUv.y*9.0 + time*3.0)));
    float foam = smoothstep(0.7, 1.0, n(vec2(vUv.x*60.0 + time*0.7, vUv.y*40.0 + time*4.0)));
    c.rgb += m * (streak*0.22 + foam*0.10);
    c.a *= opacity;
    if (c.a < 0.003) discard;
    gl_FragColor = c;
    #include <colorspace_fragment>
  }`;

const cardVert = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`;
// traced outline of a layer (story spots): a bright line plus a soft glow, from a stroke texture in the layer's own crop
const edgeFrag = `
  uniform sampler2D map; uniform float amt; varying vec2 vUv;
  void main(){ float e = texture2D(map, vUv).r; float a = min(1.0, e * 1.4) * amt; if (a < 0.004) discard;
    vec3 col = mix(vec3(0.98, 0.70, 0.18), vec3(1.0, 0.97, 0.88), smoothstep(0.55, 1.0, e));
    gl_FragColor = vec4(col * a, a); }`;
const cardFrag = `
  uniform sampler2D map; uniform float opacity, haze, blur; varying vec2 vUv;
  void main(){ vec4 c = texture2D(map, vUv); vec3 b = texture2D(map, vUv, blur).rgb;
    c.rgb = mix(mix(c.rgb, b, min(1.0, blur)), vec3(0.86, 0.9, 0.95), haze); c.a *= opacity;
    if (c.a < 0.003) discard; gl_FragColor = c;
    #include <colorspace_fragment>
  }`;
const shadowFrag = `
  uniform sampler2D map; uniform float opacity; varying vec2 vUv;
  void main(){ float a = smoothstep(0.2, 0.95, texture2D(map, vUv, 3.0).a) * opacity; if (a < 0.003) discard; gl_FragColor = vec4(0.08, 0.04, 0.02, a); }`;

// ground depth by image row (0 = top, 1 = bottom): sky far back, lake/shore ramping forward to the wall plane at the bottom
function groundDepth(v) {
  const horizon = 0.55, skyTop = 0.47;
  if (v < skyTop) return -0.34;
  if (v < horizon) return -0.34 + (v - skyTop) / (horizon - skyTop) * 0.14;  // tree line -> far shore
  return -0.2 + Math.pow((v - horizon) / (1 - horizon), 0.8) * 0.2;            // shore -> foreground sand at z = 0                         // shore -> foreground sand at z = 0
}

export async function createMural({ base = './', clipToFrame = true, onProgress } = {}) {
  const meta = await (await fetch(base + 'layers/layers.json')).json();
  const W = meta.width, H = meta.height, aspect = H / W;
  const group = new THREE.Group();
  const layers = [];
  const uniforms = { uK: { value: 0 }, uD: { value: 1.4 }, uVx: { value: 0 }, uVy: { value: 0 }, uPush: { value: 0 } };

  if (clipToFrame) {   // depth-only "window": anything set behind the wall is clipped to the frame
    const shape = new THREE.Shape();
    shape.moveTo(-6, -6); shape.lineTo(6, -6); shape.lineTo(6, 6); shape.lineTo(-6, 6); shape.lineTo(-6, -6);
    const hole = new THREE.Path();
    hole.moveTo(-0.5, -aspect / 2); hole.lineTo(-0.5, aspect / 2); hole.lineTo(0.5, aspect / 2); hole.lineTo(0.5, -aspect / 2); hole.lineTo(-0.5, -aspect / 2);
    shape.holes.push(hole);
    const occ = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ colorWrite: false }));
    occ.position.z = 0.004;   // sit just in front of the wall plane so the plate's bottom edge (z = 0) never z-fights with it
    occ.renderOrder = -1;
    group.add(occ);
  }

  let done = 0;
  const total = meta.layers.length;
  const pivotBottom = new Set(['bucket', 'raptor', 'viking', 'girl_stick', 'boy', 'tree_left', 'girl_right', 'fireman', 'pine_right', 'trees_back', 'bush_left', 'flowers_bl', 'shore_grass']);
  await Promise.all(meta.layers.map(async (L, i) => {
    const map = await loadTexture(base + L.file);
    const w = L.w / W, h = L.h / W;
    let mesh;
    if (L.ramp) {
      // a sloped ground card: its top edge sits back at ramp[0], its bottom edge forward at ramp[1]
      const geo = new THREE.PlaneGeometry(w, h, 64, 48);
      const cx = (L.x + L.w / 2) / W - 0.5, cy = aspect / 2 - (L.y + L.h / 2) / W;
      geo.translate(cx, cy, 0);
      const uv = geo.attributes.uv, depth = new Float32Array(uv.count);
      for (let k = 0; k < uv.count; k++) { const t = 1 - uv.getY(k); depth[k] = L.ramp[0] + (L.ramp[1] - L.ramp[0]) * Math.pow(t, 0.8); }
      geo.setAttribute('aDepth', new THREE.BufferAttribute(depth, 1));
      const mat = new THREE.ShaderMaterial({
        uniforms: { ...uniforms, map: { value: map }, opacity: { value: 1 }, uBleed: { value: 0 } },
        vertexShader: groundShader.vertex, fragmentShader: groundShader.fragment, transparent: true, depthWrite: false
      });
      mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.userData = { ...L, ground: true };
    } else if (L.ground) {
      // plate: a subdivided sheet with per-vertex depth, extended past the edges (clamped UVs) so it never shows a gap
      map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;
      const P = L.pad || 0, gx = 128, gy = 96;
      const pw = 1 + 2 * P, ph = aspect + 2 * P;                 // padded plate size in mural widths
      const geo = new THREE.PlaneGeometry(pw, ph, gx, gy);
      const uv = geo.attributes.uv, pos = geo.attributes.position, depth = new Float32Array(pos.count);
      for (let k = 0; k < pos.count; k++) {
        const yImg = (0.5 - uv.getY(k)) * ph;                     // 0 at centre, + downward, mural widths
        const v = (yImg + aspect / 2) / aspect;                   // 0 top of painting .. 1 bottom
        depth[k] = groundDepth(Math.min(1, Math.max(0, v)));
      }
      geo.setAttribute('aDepth', new THREE.BufferAttribute(depth, 1));
      const mat = new THREE.ShaderMaterial({
        uniforms: { ...uniforms, map: { value: map }, opacity: { value: 1 }, uBleed: { value: 0.04 } },
        vertexShader: groundShader.vertex, fragmentShader: groundShader.fragment, transparent: true, depthWrite: false
      });
      mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.userData = { ...L, ground: true };
    } else {
      const geo = new THREE.PlaneGeometry(w, h);
      const pb = pivotBottom.has(L.name);
      if (pb) geo.translate(0, h / 2, 0);
      let mat;
      if (L.flow) {
        const flow = await loadTexture(base + L.flow);
        mat = new THREE.ShaderMaterial({
          uniforms: { map: { value: map }, flow: { value: flow }, time: { value: 0 }, opacity: { value: 1 } },
          vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
          fragmentShader: fallsFrag, transparent: true, depthWrite: false
        });
      } else {
        mat = new THREE.ShaderMaterial({ uniforms: { map: { value: map }, opacity: { value: 1 }, haze: { value: 0 }, blur: { value: 0 } },
          vertexShader: cardVert, fragmentShader: cardFrag, transparent: true, depthWrite: false });
      }
      mesh = new THREE.Mesh(geo, mat);
      if (['viking','girl_stick','girl_right','truck','rocks_front','flowers_bl','bush_left'].includes(L.name)) {   // soft contact shadow cast back onto the scene behind it
        const sh = new THREE.Mesh(geo, new THREE.ShaderMaterial({ uniforms: { map: { value: map }, opacity: { value: 0 } },
          vertexShader: cardVert, fragmentShader: shadowFrag, transparent: true, depthWrite: false }));
        sh.renderOrder = i - 0.5; group.add(sh); mesh.userData.shadow = sh;
      }
      const cx = (L.x + L.w / 2) / W - 0.5;
      const cy = aspect / 2 - (L.y + (pb ? L.h : L.h / 2)) / W;
      let et = null;
      if (L.edge) {
        et = await loadTexture(base + L.edge).catch(() => null);   // traces are optional
      }
      if (et) {
        const em = new THREE.Mesh(geo, new THREE.ShaderMaterial({ uniforms: { map: { value: et }, amt: { value: 0 } },
          vertexShader: cardVert, fragmentShader: edgeFrag, transparent: true, depthWrite: false, blending: THREE.CustomBlending,
          blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor }));
        em.renderOrder = 400 + i; em.visible = false; group.add(em); mesh.userData.edge = em;
      }
      mesh.userData = { ...L, cx, cy, hw: h, phase: i * 1.7, shadow: mesh.userData.shadow, edge: mesh.userData.edge };
    }
    mesh.renderOrder = i;
    layers[i] = mesh;
    group.add(mesh);
    onProgress && onProgress(++done / total);
  }));

  // water droplets from the bucket
  const bucket = layers.find(m => m.userData.name === 'bucket');
  const N = 120, pos = new Float32Array(N * 3), vel = new Float32Array(N * 3), life = new Float32Array(N);
  const dropGeo = new THREE.BufferGeometry(); dropGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const drops = new THREE.Points(dropGeo, new THREE.PointsMaterial({ color: 0xd6f0ff, size: 0.005, transparent: true, opacity: 0.85, depthWrite: false }));
  drops.renderOrder = 200; drops.frustumCulled = false; group.add(drops);
  for (let i = 0; i < N; i++) { life[i] = -Math.random() * 3; pos[i * 3 + 1] = -99; }

  const state = { t0: performance.now() / 1000, depth: 1.8, drift: true, D: 1.4, fade: 1, cam: { x: 0, y: 0, push: 0 }, edges: {} };
  const replay = () => { state.t0 = performance.now() / 1000; };

  function update(now = performance.now() / 1000, dt = 1 / 60) {
    const t = now - state.t0;
    const fadeIn = ease(clamp01(t / 1.0)) * state.fade;
    const k = ease(clamp01((t - 1.0) / 2.4)) * state.depth;
    const intro = ease(clamp01((t - 1.0) / 3.8));
    const drift = state.drift ? clamp01((t - 4.8) / 2.0) : 0;
    const vx = (1 - intro) * 0.14 + drift * Math.sin((t - 4.8) * 0.33) * 0.11 + state.cam.x;
    const vy = (1 - intro) * -0.03 + drift * Math.sin((t - 4.8) * 0.21) * 0.04 + state.cam.y;
    const push = intro * 0.1 + drift * Math.sin((t - 4.8) * 0.15) * 0.06 + state.cam.push;
    uniforms.uK.value = k; uniforms.uD.value = state.D; uniforms.uVx.value = vx; uniforms.uVy.value = vy; uniforms.uPush.value = push;
    const life_ = clamp01((t - 3.4) / 1.5);

    for (const m of layers) {
      const u = m.userData;
      if (u.ground) { m.material.uniforms.opacity.value = fadeIn; continue; }
      const z = u.z * k, D = state.D;
      const s = (D - z) / D, par = z / D, pushS = 1 + push * par * 3;
      let x = u.cx, y = u.cy;
      if (u.name === 'clouds_high') x += Math.sin(t * 0.05) * 0.012 * life_;
      if (u.name === 'clouds_low') x += Math.sin(t * 0.07 + 1) * 0.018 * life_;
      m.position.set(x * s * pushS - vx * par * 1.6, y * s * pushS - vy * par * 1.6, z);
      const sc = s * pushS;
      m.scale.set(sc, sc, 1);
      m.rotation.z = 0;
      switch (u.name) {
        case 'ball': {
          const b = Math.abs(Math.sin(t * 2.2)) * 0.03 * life_;
          m.position.y += b; m.rotation.z = -t * 3 * life_;
          const squash = 1 - Math.max(0, 0.1 - b * 4) * life_;
          m.scale.set(sc * (2 - squash), sc * squash, 1);
          break;
        }
        case 'bucket': m.rotation.z = Math.sin(t * 1.3) * 0.015 * life_; break;
        case 'raptor': m.rotation.z = Math.sin(t * 2.2 + 0.4) * 0.012 * life_; m.scale.y = sc * (1 + Math.sin(t * 2.2) * 0.012 * life_); break;
        case 'viking': case 'girl_stick': case 'boy': case 'girl_right': case 'fireman':
          m.scale.y = sc * (1 + Math.sin(t * 1.6 + u.phase) * 0.007 * life_);
          m.rotation.z = Math.sin(t * 0.9 + u.phase) * 0.005 * life_; break;
        case 'tree_left': case 'pine_right': case 'trees_back': case 'bush_left': case 'shore_grass': case 'flowers_bl':
          m.rotation.z = Math.sin(t * 0.7 + u.phase) * 0.006 * life_; break;
      }
      const U = m.material.uniforms;
      U.opacity.value = fadeIn;
      if (U.time) U.time.value = t;
      if (U.haze) { const far = Math.max(0, -u.z) / 0.2 * Math.min(1, k); U.haze.value = Math.min(0.15, far * 0.1); U.blur.value = Math.min(1.0, far * 0.5); }
      if (u.edge) {
        const em = u.edge, amt = (state.edges[u.name] || 0) * fadeIn;
        em.visible = amt > 0.004; em.position.copy(m.position); em.rotation.z = m.rotation.z; em.scale.copy(m.scale);
        em.material.uniforms.amt.value = amt;
      }
      if (u.shadow) {
        const sh = u.shadow; sh.position.copy(m.position); sh.position.x += 0.01 * z / 0.1; sh.position.y -= 0.012 * z / 0.1; sh.position.z = z - 0.015 * Math.min(1, k);
        sh.rotation.z = m.rotation.z; sh.scale.copy(m.scale); sh.material.uniforms.opacity.value = 0.32 * Math.min(1, k) * fadeIn;
      }
    }

    if (bucket) {
      const tipping = Math.sin(t * 1.3) > 0.5 && t > 4;
      const lipX = bucket.position.x - 0.015, lipY = bucket.position.y + bucket.userData.hw * bucket.scale.y * 0.95;
      for (let i = 0; i < N; i++) {
        life[i] -= dt;
        if (life[i] <= 0 && tipping && Math.random() < 0.25) {
          life[i] = 1.2 + Math.random() * 0.6;
          pos[i * 3] = lipX + (Math.random() - 0.5) * 0.02; pos[i * 3 + 1] = lipY; pos[i * 3 + 2] = bucket.position.z + 0.005;
          vel[i * 3] = -0.05 - Math.random() * 0.08; vel[i * 3 + 1] = 0.04 + Math.random() * 0.06; vel[i * 3 + 2] = Math.random() * 0.03;
        }
        if (life[i] > 0) {
          vel[i * 3 + 1] -= 0.35 * dt;
          pos[i * 3] += vel[i * 3] * dt; pos[i * 3 + 1] += vel[i * 3 + 1] * dt; pos[i * 3 + 2] += vel[i * 3 + 2] * dt;
        } else pos[i * 3 + 1] = -99;
      }
      dropGeo.attributes.position.needsUpdate = true;
      drops.material.opacity = 0.85 * fadeIn;
    }
  }

  return { group, aspect, layers, update, replay, state };
}
