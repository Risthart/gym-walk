// Walkthrough of the Blender design scene (exported by scripts/export_web.py).
// Coordinates: glTF Y-up, metres. Blender (x, y, z) -> three (x, z, -y).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const EYE = 1.65, RADIUS = 0.25, WALK = 1.6, RUN = 3.4;
const $ = (id) => document.getElementById(id);
// GitHub Pages lets browsers cache files for 10 min and its headers can't be changed:
// every file is fetched with cache: 'no-store' and handed to the loaders as a blob URL.
async function fresh(url, onProgress) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(url + ': ' + r.status);
  const total = +r.headers.get('content-length') || 0;
  if (!onProgress || !r.body || !total) return URL.createObjectURL(await r.blob());
  const reader = r.body.getReader(), parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length; onProgress(got / total);
  }
  return URL.createObjectURL(new Blob(parts));
}
const freshJSON = async (url) => (await fetch(url, { cache: 'no-store' })).json();
const status = (t) => { $('status').textContent = t; };
const isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;

// Room views from render_design.py SHOTS (Blender coords: eye position, target)
const ROOMS = [
  ['Вход', [1.6, 0.5, 1.6], [0.3, 8.0, 1.4]],
  ['Ресепшн', [3.8, 11.8, 1.7], [-1.0, 7.6, 1.2]],
  ['Зал', [1.8, 9.6, 1.7], [11.0, 17.5, 2.0]],
  ['Свободные веса', [4.6, 11.2, 1.7], [-6.6, 15.6, 1.3]],
  ['Раздевалка Ж', [-1.9, 1.35, 1.6], [-3.2, 6.4, 1.2]],
  ['Душевая Ж', [-4.8, 2.6, 1.6], [-7.0, 0.3, 0.9]],
  ['Сауна Ж', [-4.8, 5.6, 1.5], [-7.0, 3.4, 0.8]],
  ['Раздевалка М', [7.1, 9.0, 1.6], [13.5, 11.2, 1.0]],
  ['Коридор М', [11.04, 8.2, 1.6], [11.04, 2.0, 1.2]],
  ['Туалет М', [10.6, 2.4, 1.6], [13.5, 0.6, 0.8]],
  ['Душевая М', [12.3, 5.2, 1.65], [13.3, 2.8, 1.0]],
  ['Сауна М', [12.35, 5.75, 1.5], [13.6, 7.6, 0.8]],
  ['Комната персонала', [7.0, 6.2, 1.65], [9.9, 7.8, 1.0]],
  ['Стеклянная зона', [8.8, 4.6, 1.6], [1.0, 3.0, 1.3]],
];
const b2t = ([x, y, z]) => new THREE.Vector3(x, z, -y);

// ---------- renderer ----------
const renderer = new THREE.WebGLRenderer({ canvas: $('view'), antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, isTouch ? 1.5 : 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.AgXToneMapping;
renderer.toneMappingExposure = 1.4;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.05, 300);
camera.rotation.order = 'YXZ';
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
});

// ---------- materials ----------
const texLoader = new THREE.TextureLoader();
const texCache = {};
function tex(name) {
  if (!texCache[name]) {
    const t = new THREE.Texture();
    fresh('tex/' + name + '.jpg').then((u) => texLoader.load(u, (img) => { t.image = img.image; t.needsUpdate = true; }));
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    texCache[name] = t;
  }
  return texCache[name];
}
const srgb = (c) => new THREE.Color().setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace);

// World-space box projection like Blender's BOX image projection + optional tile joints (brick texture).
function triplanar(p) {
  const m = new THREE.MeshStandardMaterial({ roughness: p.rough, metalness: p.metal });
  const tint = srgb(p.tint || [1, 1, 1]);
  const joint = srgb(p.jointColor || [0, 0, 0]);
  const u = {
    tMap: { value: tex(p.tex) }, uSize: { value: p.size }, uTint: { value: tint },
    uTintFac: { value: p.tintFac || 0 }, uMul: { value: p.tintMode === 'mix' ? 0 : 1 },
    uBright: { value: p.bright || 1 }, uSat: { value: p.sat === undefined ? 1 : p.sat },
    uJoints: { value: new THREE.Vector3(...(p.joints || [0, 0, 0])) }, uJointCol: { value: joint },
    uFloor: { value: p.floor ? 1 : 0 },
  };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWP; varying vec3 vWN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWP = (modelMatrix * vec4(transformed, 1.0)).xyz; vWN = normalize(mat3(modelMatrix) * objectNormal);');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vWP; varying vec3 vWN;
uniform sampler2D tMap; uniform float uSize, uTintFac, uMul, uBright, uFloor, uSat;
uniform vec3 uTint, uJointCol, uJoints;`)
      .replace('#include <map_fragment>', `
{
  // back to Blender axes: bx = x, by = -z, bz = y
  vec3 P = vec3(vWP.x, -vWP.z, vWP.y);
  vec3 N = abs(vec3(vWN.x, -vWN.z, vWN.y));
  N = max(N - 0.25, 0.0); N /= (N.x + N.y + N.z + 1e-5);
  vec3 q = P / uSize;
  vec3 c = texture2D(tMap, q.yz).rgb * N.x + texture2D(tMap, q.xz).rgb * N.y + texture2D(tMap, q.xy).rgb * N.z;
  c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, uSat);   // 0 = grey texture (no colour cast)
  vec3 t = uMul > 0.5 ? c * uTint : uTint;
  c = mix(c, t, uTintFac) * uBright;
  if (uJoints.x > 0.0) {
    vec2 g = uFloor > 0.5 ? P.xy : vec2(P.x + P.y, P.z);
    vec2 f = fract(g / uJoints.xy) * uJoints.xy;
    vec2 d = min(f, uJoints.xy - f);
    float j = 1.0 - smoothstep(uJoints.z * 0.6, uJoints.z, min(d.x, d.y));
    c = mix(c, uJointCol, j);
  }
  diffuseColor.rgb *= c;
}`);
  };
  m.customProgramCacheKey = () => 'tri';
  return m;
}

function makeMaterial(name, p, fallback) {
  if (!p) return fallback;
  if (p.kind === 'gltf') return fallback;
  if (p.kind === 'tri') return triplanar(p);
  const col = srgb(p.color);
  if (p.transmission > 0.5) {                              // glass: cheap transparency instead of refraction
    const frosted = p.rough > 0.2;
    if (frosted)                                            // matte glass (men's lockers, door leaves): not see-through
      return new THREE.MeshStandardMaterial({ color: col, roughness: 0.6, metalness: 0, transparent: true, opacity: 0.96, side: THREE.DoubleSide });
    return new THREE.MeshStandardMaterial({
      color: col, roughness: p.rough, metalness: 0, transparent: true, depthWrite: false,
      opacity: name.startsWith('Bronze') ? 0.55 : 0.12, side: THREE.DoubleSide,
    });
  }
  const m = new THREE.MeshStandardMaterial({ color: col, roughness: p.rough, metalness: p.metal });
  if (p.emit) { m.emissive = srgb(p.emitColor); m.emissiveIntensity = Math.min(p.emit, 8) * 0.6; }
  if (/Mirror/.test(name)) { m.roughness = 0.03; m.metalness = 1; }
  return m;
}

// ---------- load ----------
const colliders = [];   // {x1,z1,x2,z2}
const doors = [];
let mapBoxes = [];
let ready = false;

async function load() {
  status('Загружаю сцену…');
  const info = await freshJSON('scene.json');
  if (info.version) { $('title').textContent = 'Спортзал — дизайн ' + info.version; document.title = 'Спортзал ' + info.version + ' — прогулка'; }
  fresh('env.hdr').then((u) => new RGBELoader().load(u, (hdr) => {
    hdr.mapping = THREE.EquirectangularReflectionMapping;
    scene.background = hdr;
    scene.backgroundIntensity = 1.2;
    const pm = new THREE.PMREMGenerator(renderer);
    scene.environment = pm.fromEquirectangular(hdr).texture;
    scene.environmentIntensity = 0.55;
    pm.dispose();
  }));

  const glb = await fresh('gym.glb', (f) => status('Загружаю сцену… ' + Math.round(f * 100) + '%'));
  const gltf = await new GLTFLoader().loadAsync(glb);
  status('Собираю…');
  const root = gltf.scene;
  root.updateMatrixWorld(true);
  const mats = {};
  const byMat = new Map();     // material name -> geometries (merged static)
  const doorParts = new Map(); // door key -> meshes
  const meshes = [];
  root.traverse((o) => { if (o.isMesh) meshes.push(o); });

  const nameOf = (o) => { for (let n = o; n; n = n.parent) if (n.name && n !== root) return n.userData.name || n.name; return ''; };
  for (const o of meshes) {
    const full = nameOf(o).replace(/_/g, ' ');
    const mname = o.material.name;
    const p = info.materials[mname];
    if (!mats[mname]) mats[mname] = makeMaterial(mname, p, o.material);
    const mat = mats[mname];
    const g = o.geometry.clone().applyMatrix4(o.matrixWorld);
    g.computeBoundingBox();
    const bb = g.boundingBox;
    const dm = full.match(/^Door (.+?) leaf (\d+)/) || full.match(/^(Turnstile \d+) arm$/);
    if (dm) {
      const key = dm[1] + '#' + (dm[2] || 'arm');
      if (!doorParts.has(key)) doorParts.set(key, []);
      doorParts.get(key).push({ g, mat, handle: / handle$/.test(full) });
      continue;
    }
    // collision: things between knee and head height, not floors/ceilings
    const solid = bb.min.y < 1.6 && bb.max.y > 0.25 && !/^(Ground|Floor|Roof)/.test(full);
    if (solid && (bb.max.x - bb.min.x) < 30 && (bb.max.z - bb.min.z) < 30)
      colliders.push({ x1: bb.min.x, z1: bb.min.z, x2: bb.max.x, z2: bb.max.z, glass: mat.transparent });
    if (p && p.kind === 'gltf') {                       // textured assets keep their UVs: add as is
      const m = new THREE.Mesh(g, mat);
      m.castShadow = true;
      scene.add(m);
      continue;
    }
    for (const a of Object.keys(g.attributes)) if (a !== 'position' && a !== 'normal') g.deleteAttribute(a);
    if (!g.index) g.setIndex([...Array(g.attributes.position.count).keys()]);
    if (!byMat.has(mat)) byMat.set(mat, []);
    byMat.get(mat).push(g);
  }
  for (const [mat, list] of byMat) {
    const m = new THREE.Mesh(mergeGeometries(list), mat);
    m.castShadow = !mat.transparent && !(mat.emissiveIntensity > 0);
    m.receiveShadow = true;
    scene.add(m);
  }

  // doors: hinge and swing side as on the plan (scene.json doors, from DOORS of the layout data):
  // hinge at (x, y) of the opening (double door: both ends), leaf opens to the side dr.
  // Turnstile arms: hinge at the post, swing away from the visitor.
  const planDoors = new Map((info.doors || []).map((d) => [d.name, d]));
  for (const [key, parts] of doorParts) {
    const [dname, leafIdx] = key.split('#');
    const box = new THREE.Box3();
    parts.forEach((p) => { p.g.computeBoundingBox(); box.union(p.g.boundingBox); });
    const alongX = (box.max.x - box.min.x) > (box.max.z - box.min.z);
    const ax = alongX ? 'x' : 'z';
    const c = box.getCenter(new THREE.Vector3());
    const hinge = c.clone();
    const pd = planDoors.get(dname);
    let fixed = 0;
    if (pd) {
      // plan hinge along the wall, Blender cm -> three m (Blender y -> three -z)
      const end = pd.double && leafIdx === '1' ? pd.w : 0;
      const ha = pd.axis === 'h' ? (pd.x + end) / 100 : -(pd.y + end) / 100;
      hinge[ax] = Math.abs(box.min[ax] - ha) < Math.abs(box.max[ax] - ha) ? box.min[ax] : box.max[ax];
      // handle on the latch side (the end away from the hinge)
      for (const p of parts.filter((q) => q.handle)) {
        const hc = p.g.boundingBox.getCenter(new THREE.Vector3());
        if (Math.abs(hc[ax] - hinge[ax]) < Math.abs(hc[ax] - c[ax])) {
          const t = new THREE.Vector3(); t[ax] = 2 * (c[ax] - hc[ax]);
          p.g.translate(t.x, t.y, t.z);
        }
      }
      // opening side: Blender +y*dr ('h') -> three -z*dr; Blender +x*dr ('v') -> three +x*dr
      const n = pd.axis === 'h' ? new THREE.Vector3(0, 0, -pd.dr) : new THREE.Vector3(pd.dr, 0, 0);
      const u0 = new THREE.Vector3().subVectors(c, hinge).setY(0).normalize();
      fixed = new THREE.Vector3(u0.z, 0, -u0.x).dot(n) > 0 ? 1 : -1;
    } else {
      const hb = new THREE.Box3();
      parts.filter((p) => p.handle).forEach((p) => hb.union(p.g.boundingBox));
      const hc = hb.isEmpty() ? box.max.clone() : hb.getCenter(new THREE.Vector3());
      hinge[ax] = hc[ax] > c[ax] ? box.min[ax] : box.max[ax];
    }
    const pivot = new THREE.Group();
    pivot.position.copy(hinge);
    for (const p of parts) {
      p.g.translate(-hinge.x, -hinge.y, -hinge.z);
      const m = new THREE.Mesh(p.g, p.mat);
      m.castShadow = !p.mat.transparent;
      pivot.add(m);
    }
    scene.add(pivot);
    const u = new THREE.Vector3().subVectors(c, hinge).setY(0).normalize();   // hinge -> latch
    doors.push({ name: dname, pivot, center: c, u, alongX, angle: 0, sign: 0, fixed });
  }

  // lights (Blender W -> three intensity, see export_web.py)
  for (const L of info.lights) {
    const col = new THREE.Color(...L.color);
    if (L.type === 'SUN') {
      const s = new THREE.DirectionalLight(col, L.power * 0.9);
      const d = new THREE.Vector3(...L.dir).normalize();
      const tgt = new THREE.Vector3(3.3, 0, -9.5);
      s.position.copy(tgt).addScaledVector(d, -30);
      s.target.position.copy(tgt);
      s.castShadow = true;
      s.shadow.mapSize.set(isTouch ? 1024 : 4096, isTouch ? 1024 : 4096);
      Object.assign(s.shadow.camera, { left: -16, right: 16, top: 16, bottom: -16, near: 1, far: 70 });
      s.shadow.bias = -0.0004;
      s.shadow.normalBias = 0.03;
      scene.add(s, s.target);
    } else {
      const pl = new THREE.PointLight(col, L.power / (4 * Math.PI) * 1.6, 9, 2);
      pl.position.set(...L.pos);
      pl.position.y -= 0.15;
      scene.add(pl);
    }
  }
  scene.add(new THREE.HemisphereLight(0xfff1e0, 0x2a2622, 0.35));

  // minimap extent
  mapBoxes = colliders.filter((c) => !c.glass || true);
  const s = info.start;
  setView(new THREE.Vector3(s.pos[0], EYE, s.pos[2]), new THREE.Vector3(...s.dir));
  ready = true;
  window.walk = { colliders, doors, pos, setView };   // for debugging in the browser console
  $('go').disabled = false;
  $('go').textContent = isTouch ? 'Начать' : 'Начать (клик)';
  status('');
}

// ---------- player ----------
let yaw = 0, pitch = 0;
const pos = new THREE.Vector3();
function setView(p, dir) {
  pos.set(p.x, EYE, p.z);
  yaw = Math.atan2(-dir.x, -dir.z);
  pitch = Math.max(-1.2, Math.min(1.2, Math.asin(Math.max(-1, Math.min(1, dir.y)))));
  resolve();
}
function resolve() {
  for (let it = 0; it < 4; it++) {
    for (const b of colliders) {
      const cx = Math.max(b.x1, Math.min(pos.x, b.x2)), cz = Math.max(b.z1, Math.min(pos.z, b.z2));
      let dx = pos.x - cx, dz = pos.z - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 >= RADIUS * RADIUS) continue;
      if (d2 > 1e-8) {
        const d = Math.sqrt(d2);
        pos.x += dx / d * (RADIUS - d); pos.z += dz / d * (RADIUS - d);
      } else {                                            // centre inside the box: shortest way out
        const opts = [[b.x1 - RADIUS - pos.x, 0], [b.x2 + RADIUS - pos.x, 0], [0, b.z1 - RADIUS - pos.z], [0, b.z2 + RADIUS - pos.z]];
        opts.sort((a, c) => Math.hypot(...a) - Math.hypot(...c));
        pos.x += opts[0][0]; pos.z += opts[0][1];
      }
    }
  }
}

// keyboard + mouse
const keys = {};
addEventListener('keydown', (e) => { keys[e.code] = true; });
addEventListener('keyup', (e) => { keys[e.code] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
const canvas = $('view');
document.addEventListener('pointerlockchange', () => {
  const locked = document.pointerLockElement === canvas;
  document.body.classList.toggle('locked', locked);
});
document.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== canvas) return;
  yaw -= e.movementX * 0.0022;
  pitch = Math.max(-1.4, Math.min(1.4, pitch - e.movementY * 0.0022));
});
canvas.addEventListener('click', () => { if (ready && !isTouch) canvas.requestPointerLock(); });
$('go').addEventListener('click', () => {
  $('intro').style.display = 'none';
  if (!isTouch) canvas.requestPointerLock();
});

// room buttons
for (const [label, eye, tgt] of ROOMS) {
  const b = document.createElement('button');
  b.textContent = label;
  b.onclick = () => {
    const p = b2t(eye), t = b2t(tgt);
    setView(p, t.sub(p).normalize());
    if (isTouch) $('rooms').classList.remove('open');
    else canvas.requestPointerLock();
  };
  $('rooms').appendChild(b);
}
$('roomsBtn').onclick = () => $('rooms').classList.toggle('open');

// ---------- touch: two joysticks (left = walk, right = look) ----------
const sticks = { L: { id: null, x: 0, y: 0 }, R: { id: null, x: 0, y: 0 } };
if (isTouch) {
  document.body.classList.add('touch');
  for (const side of ['L', 'R']) {
    const el = $('stick' + side), knob = el.firstElementChild, st = sticks[side];
    const R = 50;
    const upd = (t) => {
      const r = el.getBoundingClientRect();
      let dx = t.clientX - (r.left + r.width / 2), dy = t.clientY - (r.top + r.height / 2);
      const d = Math.hypot(dx, dy);
      if (d > R) { dx *= R / d; dy *= R / d; }
      st.x = dx / R; st.y = dy / R;
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
    };
    el.addEventListener('touchstart', (e) => {
      e.preventDefault();
      const t = e.changedTouches[0];
      st.id = t.identifier; upd(t);
    }, { passive: false });
    el.addEventListener('touchmove', (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) if (t.identifier === st.id) upd(t);
    }, { passive: false });
    const end = (e) => {
      for (const t of e.changedTouches) if (t.identifier === st.id) {
        st.id = null; st.x = st.y = 0; knob.style.transform = '';
      }
    };
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
  }
}

// ---------- minimap ----------
const map = $('map'), mctx = map.getContext('2d');
const MX1 = -7.6, MX2 = 14.4, MZ1 = -19.4, MZ2 = 0.5;
function drawMap() {
  const W = map.width, H = map.height;
  const k = Math.min(W / (MX2 - MX1), H / (MZ2 - MZ1));
  const ox = (W - (MX2 - MX1) * k) / 2, oz = (H - (MZ2 - MZ1) * k) / 2;
  const X = (x) => ox + (x - MX1) * k, Z = (z) => oz + (z - MZ1) * k;
  mctx.clearRect(0, 0, W, H);
  for (const b of mapBoxes) {
    mctx.fillStyle = b.glass ? 'rgba(150,200,220,.55)' : 'rgba(230,220,205,.75)';
    mctx.fillRect(X(b.x1), Z(b.z1), Math.max(1, (b.x2 - b.x1) * k), Math.max(1, (b.z2 - b.z1) * k));
  }
  for (const d of doors) {
    mctx.fillStyle = '#ffb066';
    mctx.fillRect(X(d.center.x) - 1.5, Z(d.center.z) - 1.5, 3, 3);
  }
  const px = X(pos.x), pz = Z(pos.z);
  mctx.fillStyle = 'rgba(255,176,102,.3)';
  mctx.beginPath();
  mctx.moveTo(px, pz);
  mctx.arc(px, pz, 22, -Math.PI / 2 - yaw - 0.6, -Math.PI / 2 - yaw + 0.6);
  mctx.fill();
  mctx.fillStyle = '#ffb066';
  mctx.beginPath(); mctx.arc(px, pz, 4, 0, Math.PI * 2); mctx.fill();
}

// ---------- loop ----------
const clock = new THREE.Clock();
const fwd = new THREE.Vector3(), right = new THREE.Vector3(), tmp = new THREE.Vector3();
let mapTick = 0;
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  if (ready) {
    let mx = 0, mz = 0;
    if (keys.KeyW || keys.ArrowUp) mz += 1;
    if (keys.KeyS || keys.ArrowDown) mz -= 1;
    if (keys.KeyD || keys.ArrowRight) mx += 1;
    if (keys.KeyA || keys.ArrowLeft) mx -= 1;
    let speed = keys.ShiftLeft || keys.ShiftRight ? RUN : WALK;
    if (sticks.L.id !== null) {
      mx += sticks.L.x; mz -= sticks.L.y;
      speed = Math.hypot(sticks.L.x, sticks.L.y) > 0.9 ? RUN * 0.8 : WALK;
    }
    if (sticks.R.id !== null) {
      yaw -= sticks.R.x * 2.2 * dt;
      pitch = Math.max(-1.4, Math.min(1.4, pitch - sticks.R.y * 1.6 * dt));
    }
    const len = Math.hypot(mx, mz);
    if (len > 0.05) {
      if (len > 1) { mx /= len; mz /= len; }
      fwd.set(-Math.sin(yaw), 0, -Math.cos(yaw));
      right.set(Math.cos(yaw), 0, -Math.sin(yaw));
      tmp.copy(fwd).multiplyScalar(mz).addScaledVector(right, mx).multiplyScalar(speed * dt);
      pos.add(tmp);
      resolve();
    }
    camera.position.copy(pos);
    camera.rotation.set(pitch, yaw, 0);

    for (const d of doors) {
      const dx = pos.x - d.center.x, dz = pos.z - d.center.z;
      const near = Math.hypot(dx, dz) < 1.5;
      if (d.fixed) d.sign = d.fixed;                              // plan door: always opens to its side
      else if (near && d.sign === 0) {
        // normal of the door plane, pointing away from the visitor
        const n = d.alongX ? new THREE.Vector3(0, 0, dz > 0 ? -1 : 1) : new THREE.Vector3(dx > 0 ? -1 : 1, 0, 0);
        const tip = new THREE.Vector3(d.u.z, 0, -d.u.x);           // tip motion for +angle
        d.sign = tip.dot(n) > 0 ? 1 : -1;
      }
      const target = near ? d.sign * Math.PI * 0.5 : 0;
      d.angle += (target - d.angle) * Math.min(1, dt * 5);
      if (!near && Math.abs(d.angle) < 0.01) { d.angle = 0; if (!d.fixed) d.sign = 0; }
      d.pivot.rotation.y = d.angle;
    }
    if ((mapTick++ & 3) === 0) drawMap();
  }
  renderer.render(scene, camera);
});

load().catch((e) => { console.error(e); status('Ошибка загрузки: ' + e.message); });
