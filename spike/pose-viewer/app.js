// Dream Journey pose-mode spike. Throwaway code: no tests, minimal error handling.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { MMDLoader } from 'three/addons/loaders/MMDLoader.js';
import { createSpeech } from './speech.js';
import { startOverlay, loadCharacters } from './overlay.js';

const $ = (id) => document.getElementById(id);
const V3 = THREE.Vector3, Q = THREE.Quaternion;
const DEG = Math.PI / 180;
// ?overlay=1: transparent desktop-pet mode hosted by overlay-app/ (Electron).
const OVERLAY = new URLSearchParams(location.search).has('overlay');

// ---------- scene ----------
const view = $('view');
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: OVERLAY, powerPreference: 'default' });
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
view.appendChild(renderer.domElement);
renderer.domElement.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  $('status').textContent = 'WebGL context lost — reload to restore';
});
renderer.domElement.addEventListener('webglcontextrestored', () => {
  resize();
  if ($('modelSel')?.value) load($('modelSel').value);
});
const scene = new THREE.Scene();
scene.background = OVERLAY ? null : new THREE.Color(0x393939);
scene.add(new THREE.AmbientLight(0xffffff, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(-10, 25, 20);
scene.add(sun);
if (!OVERLAY) scene.add(new THREE.GridHelper(60, 30, 0x555555, 0x444444));
const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 500);
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.minDistance = 4;
orbit.maxDistance = 80;
function setCam(pos, target) { camera.position.copy(pos); orbit.target.copy(target); orbit.update(); }
setCam(new V3(0, 12, 34), new V3(0, 10, 0));

const tc = new TransformControls(camera, renderer.domElement);
tc.setSize(0.8);
tc.setSpace('local');
scene.add(tc.getHelper());
tc.addEventListener('dragging-changed', (e) => { orbit.enabled = !e.value; });

function resize() {
  const w = view.clientWidth, h = view.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resize).observe(view);
resize();

// ---------- model state ----------
let mesh = null, bones = [], byName = new Map();
let grants = [], grantTargets = new Set();
let restPos = [];                      // rest local positions (rest rotations are identity in MMD)
let FWD = new V3(0, 0, 1), LEFT = new V3(1, 0, 0);
const UP = new V3(0, 1, 0);
let hinges = new Map();                // bone -> {axis(local), min, max}
let selected = null;
let mode = 'rotate';
const pins = new Map();                // bone -> world target Vector3
const proxy = new THREE.Object3D();    // IK grab handle
scene.add(proxy);
let props = new THREE.Group(); scene.add(props);

// ---------- names / categories ----------
const SIDE_RE = /^(左|右)/;
const base = (n) => n.replace(SIDE_RE, '');
const sideOf = (n) => (n.startsWith('左') ? '.L' : n.startsWith('右') ? '.R' : '');
const EN = {
  全ての親: 'Root', センター: 'Center', グルーブ: 'Groove', 腰: 'Waist', 下半身: 'Hips', 上半身: 'Spine', 上半身2: 'Spine 2', 上半身3: 'Chest',
  首: 'Neck', 頭: 'Head', 両目: 'Eyes (both)', 目: 'Eye', 肩: 'Shoulder', 腕: 'Upper arm', ひじ: 'Forearm', 手首: 'Hand', 足: 'Thigh', ひざ: 'Shin',
  足首: 'Foot', つま先: 'Toe', しっぽ: 'Tail', 腕捩: 'Arm twist', 手捩: 'Wrist twist', 耳: 'Ear', 足ＩＫ: 'Leg IK', つま先ＩＫ: 'Toe IK',
};
const FINGERS = { 親指: 'Thumb', 人指: 'Index', 中指: 'Middle', 薬指: 'Ring', 小指: 'Little' };
const Z2A = { '０': '0', '１': '1', '２': '2', '３': '3' };
function label(n) {
  const b = base(n);
  if (EN[b]) return EN[b] + sideOf(n);
  for (const [k, v] of Object.entries(FINGERS)) if (b.startsWith(k)) return `${v} ${Z2A[b.slice(k.length)] ?? b.slice(k.length)}${sideOf(n)}`;
  return n;
}
const MAIN = new Set(['センター', 'グルーブ', '腰', '下半身', '上半身', '上半身2', '上半身3', '首', '頭', '肩', '腕', 'ひじ', '手首', '足', 'ひざ', '足首', 'つま先', '両目', '目', 'しっぽ']);
function category(bone) {
  const n = bone.name, b = base(n);
  if (grantTargets.has(bone)) return 'helper';
  if (/ＩＫ|IK|キャンセル|肩P$|肩C$|ダミー|EX$|Roll_|^Ankle_|^Toe_|^全ての親$|D$|先$/.test(n) && b !== 'つま先') return 'helper';
  if (/捩/.test(n)) return 'twist';
  if (/指/.test(n)) return 'fingers';
  if (MAIN.has(b)) return 'body';
  if (/^Sp_|hair|tail|skirt|しっぽ/i.test(n)) return 'hair & cloth';
  for (let p = bone.parent; p && p.isBone; p = p.parent) if (p.name === '頭') return 'face';
  return 'other';
}
const COLLS = ['body', 'fingers', 'twist', 'face', 'hair & cloth', 'other', 'helper'];
const collVisible = { body: true, fingers: true, twist: false, face: false, 'hair & cloth': false, other: false, helper: false };
const cat = new Map();
const isVisible = (b) => collVisible[cat.get(b)];

// Explicit tails so bones draw toward the right child (skipping twist / helper bones).
const TAIL = { 上半身: '上半身2', 上半身2: '上半身3', 上半身3: '首', 首: '頭', 頭: 'Head_height', 肩: '腕', 腕: 'ひじ', 腕捩: 'ひじ', ひじ: '手首', 手捩: '手首', 手首: '中指１', 足: 'ひざ', ひざ: '足首', 足首: 'つま先', 両目: null };
function tailBone(b) {
  const t = TAIL[base(b.name)];
  if (t) return byName.get(t) || byName.get((b.name.match(SIDE_RE)?.[0] ?? '') + t) || null;
  for (const c of b.children) if (c.isBone && cat.get(c) === cat.get(b) && c.position.lengthSq() > 1e-6) return c;
  return null;
}

// ---------- helpers ----------
const wp = (o, v = new V3()) => o.getWorldPosition(v);
const wq = (o, q = new Q()) => o.getWorldQuaternion(q);
function parentWQ(b) { return b.parent ? wq(b.parent) : new Q(); }
function rotateWorld(b, qW) { // apply world-space rotation qW to bone b
  const pInv = parentWQ(b).invert();
  b.quaternion.copy(pInv.multiply(qW).multiply(wq(b)));
  b.updateMatrixWorld(true);
}
function qpow(q, t, out = new Q()) {
  let { x, y, z, w } = q;
  if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
  const s = Math.hypot(x, y, z);
  if (s < 1e-9) return out.set(0, 0, 0, 1);
  const ang = 2 * Math.atan2(s, w) * t, k = Math.sin(ang / 2) / s;
  return out.set(x * k, y * k, z * k, Math.cos(ang / 2));
}
function twistAngle(q, axis) { // signed rotation of q around axis
  let a = 2 * Math.atan2(q.x * axis.x + q.y * axis.y + q.z * axis.z, q.w);
  if (a > Math.PI) a -= 2 * Math.PI; if (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

// Append ("grant") bones: D-bones, twist splits, waist cancel. Copy rotation/position from their source each frame.
const _q = new Q();
function solveGrants() {
  for (const g of grants) {
    const b = bones[g.index], src = bones[g.parentIndex];
    if (g.affectRotation) b.quaternion.copy(qpow(src.quaternion, g.ratio, _q));
    if (g.affectPosition) b.position.copy(restPos[g.index]).addScaledVector(src.position.clone().sub(restPos[g.parentIndex]), g.ratio);
  }
}

// ---------- IK (CCD with hinge joints) ----------
const SKIP_IN_CHAIN = /捩|肩P$|肩C$|キャンセル|ダミー/;
function ikChain(eff, len) {
  const chain = [];
  for (let p = eff.parent; p && p.isBone && chain.length < len; p = p.parent) {
    if (['センター', 'グルーブ', '全ての親'].includes(p.name)) break;
    if (grantTargets.has(p) || SKIP_IN_CHAIN.test(p.name)) continue;
    chain.push(p);
  }
  return chain;
}
function solveIK(eff, chain, target, iterations = 24) {
  mesh.updateMatrixWorld(true);
  const e = new V3(), l = new V3(), t = new V3(), c = new V3();
  for (let it = 0; it < iterations; it++) {
    for (const link of chain) {
      wp(link, l); wp(eff, e);
      const toE = e.clone().sub(l), toT = target.clone().sub(l);
      if (toE.lengthSq() < 1e-8 || toT.lengthSq() < 1e-8) continue;
      const h = hinges.get(link);
      if (h) {
        const axisW = h.axis.clone().applyQuaternion(parentWQ(link)).normalize();
        toE.addScaledVector(axisW, -toE.dot(axisW)); toT.addScaledVector(axisW, -toT.dot(axisW));
        if (toE.lengthSq() < 1e-8 || toT.lengthSq() < 1e-8) continue;
        const d = Math.atan2(c.crossVectors(toE, toT).dot(axisW), toE.dot(toT));
        const ang = THREE.MathUtils.clamp(twistAngle(link.quaternion, h.axis) + d, h.min, h.max);
        link.quaternion.setFromAxisAngle(h.axis, ang);
        link.updateMatrixWorld(true);
      } else {
        rotateWorld(link, new Q().setFromUnitVectors(toE.normalize(), toT.normalize()));
      }
    }
    if (wp(eff, e).distanceTo(target) < 1e-3) break;
  }
}

// ---------- mirror ----------
function mirrorOf(b) {
  const n = b.name;
  const m = n.startsWith('左') ? '右' + n.slice(1) : n.startsWith('右') ? '左' + n.slice(1)
    : n.endsWith('_L') ? n.slice(0, -2) + '_R' : n.endsWith('_R') ? n.slice(0, -2) + '_L' : null;
  return m ? byName.get(m) : null;
}
function mirrorTo(src) { // reflection across the YZ plane
  const dst = mirrorOf(src); if (!dst) return;
  const q = src.quaternion; dst.quaternion.set(q.x, -q.y, -q.z, q.w);
  const i = bones.indexOf(src), j = bones.indexOf(dst);
  const dp = src.position.clone().sub(restPos[i]); dp.x = -dp.x;
  dst.position.copy(restPos[j]).add(dp);
}

// after any user edit: mirror, then keep pinned limbs on their targets
function afterEdit(changed = [], dragged = null) {
  if ($('xMirror').checked) for (const b of changed) mirrorTo(b);
  mesh.updateMatrixWorld(true);
  for (const [b, target] of pins) if (b !== dragged) solveIK(b, ikChain(b, 2), target);
  refreshFields(); renderTree();
}

// ---------- undo ----------
const undoStack = [], redoStack = [];
function snapshot() {
  return {
    q: bones.map((b) => b.quaternion.toArray()), p: bones.map((b) => b.position.toArray()),
    m: Array.from(mesh.morphTargetInfluences), pins: [...pins].map(([b, v]) => [b.name, v.toArray()]),
  };
}
function restore(s) {
  bones.forEach((b, i) => { b.quaternion.fromArray(s.q[i]); b.position.fromArray(s.p[i]); });
  s.m.forEach((v, i) => (mesh.morphTargetInfluences[i] = v));
  pins.clear(); for (const [n, v] of s.pins) pins.set(byName.get(n), new V3().fromArray(v));
  attachGizmo(); refreshFields(); renderTree(); renderMorphs();
}
function pushUndo() { undoStack.push(snapshot()); if (undoStack.length > 200) undoStack.shift(); redoStack.length = 0; }
function undo() { if (undoStack.length) { redoStack.push(snapshot()); restore(undoStack.pop()); } }
function redo() { if (redoStack.length) { undoStack.push(snapshot()); restore(redoStack.pop()); } }

// ---------- bone overlay (Blender-style octahedral bones) ----------
const octa = (() => {
  const w = 0.1, h = 0.1;
  const v = [[0, 0, 0], [w, h, 0], [0, h, w], [-w, h, 0], [0, h, -w], [0, 1, 0]];
  const f = [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1, 5, 2, 1, 5, 3, 2, 5, 4, 3, 5, 1, 4];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(f.flatMap((i) => v[i]), 3));
  g.computeVertexNormals();
  return g;
})();
const edgeGeo = new THREE.EdgesGeometry(octa);
const overlay = new THREE.Group(); overlay.renderOrder = 10; scene.add(overlay);
const boneVis = new Map(); // bone -> {solid, edge, tail}
const COL = { idle: 0x9a9a9a, sel: 0x7ab8ff, chain: 0xe8c547, pin: 0xff6060 };
function buildOverlay() {
  overlay.clear(); boneVis.clear();
  for (const b of bones) {
    const solid = new THREE.Mesh(octa, new THREE.MeshBasicMaterial({ color: COL.idle, transparent: true, opacity: 0.35, depthTest: false }));
    const edge = new THREE.LineSegments(edgeGeo, new THREE.LineBasicMaterial({ color: 0x111111, depthTest: false }));
    solid.renderOrder = 10; edge.renderOrder = 11; solid.add(edge); solid.userData.bone = b;
    overlay.add(solid); boneVis.set(b, { solid, tail: tailBone(b) });
  }
}
const _h = new V3(), _t = new V3(), _d = new V3();
function updateOverlay() {
  const chain = selected && mode === 'grab' ? new Set(ikChain(selected, +$('chainLen').value)) : new Set();
  for (const [b, v] of boneVis) {
    const show = overlay.visible && isVisible(b);
    v.solid.visible = show; if (!show) continue;
    wp(b, _h);
    if (v.tail) wp(v.tail, _t);
    else {
      const p = b.parent?.isBone ? wp(b.parent, new V3()) : _h.clone().sub(UP);
      _d.subVectors(_h, p); const len = _d.length();
      if (len < 1e-4) _d.copy(UP).multiplyScalar(0.8); else _d.multiplyScalar(Math.min(0.6, 0.8 / len));
      _t.copy(_h).add(_d);
    }
    _d.subVectors(_t, _h); const len = Math.max(_d.length(), 0.05);
    v.solid.position.copy(_h);
    v.solid.quaternion.setFromUnitVectors(UP, _d.normalize());
    v.solid.scale.setScalar(len);
    const c = b === selected ? COL.sel : pins.has(b) ? COL.pin : chain.has(b) ? COL.chain : COL.idle;
    v.solid.material.color.setHex(c);
    v.solid.material.opacity = b === selected ? 0.75 : 0.35;
  }
}

// ---------- selection & gizmo ----------
function isTranslatable(b) { return ['センター', 'グルーブ', '全ての親'].includes(b.name); }
function attachGizmo() {
  if (!selected) { tc.detach(); return; }
  if (mode === 'rotate') { tc.setMode('rotate'); tc.attach(selected); }
  else if (isTranslatable(selected)) { tc.setMode('translate'); tc.attach(selected); }
  else { wp(selected, proxy.position); proxy.quaternion.identity(); tc.setMode('translate'); tc.attach(proxy); }
}
function select(b) {
  selected = b; attachGizmo(); refreshFields(); renderTree(true);
}
function setMode(m) {
  mode = m; $('mRotate').classList.toggle('on', m === 'rotate'); $('mGrab').classList.toggle('on', m === 'grab'); attachGizmo();
}
let dragStartedOn = null;
tc.addEventListener('mouseDown', () => { pushUndo(); dragStartedOn = selected; });
tc.addEventListener('objectChange', () => {
  if (!selected) return;
  if (tc.object === proxy) {
    const chain = ikChain(selected, +$('chainLen').value);
    solveIK(selected, chain, proxy.position);
    if (pins.has(selected)) pins.get(selected).copy(proxy.position);
    afterEdit(chain, selected);
  } else afterEdit([selected], selected);
});
tc.addEventListener('mouseUp', () => { if (tc.object === proxy) wp(selected, proxy.position); });

// click to select: bone overlay first, then the body (nearest weighted bone)
const ray = new THREE.Raycaster(); const ndc = new THREE.Vector2();
let downAt = null;
renderer.domElement.addEventListener('pointerdown', (e) => { downAt = tc.axis ? null : [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (vtuber) return;
  if (!downAt || !mesh || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return;
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const hits = ray.intersectObjects(overlay.children.filter((o) => o.visible), false);
  if (hits.length) return select(hits[0].object.userData.bone);
  mesh.computeBoundingSphere();
  const mh = ray.intersectObject(mesh, false)[0];
  if (!mh) return select(null);
  const si = mesh.geometry.attributes.skinIndex, sw = mesh.geometry.attributes.skinWeight;
  let best = -1, bw = -1;
  for (const vi of [mh.face.a, mh.face.b, mh.face.c]) for (let k = 0; k < 4; k++) {
    const w = sw.getComponent(vi, k); if (w > bw) { bw = w; best = si.getComponent(vi, k); }
  }
  select(resolveSelectable(bones[best]));
});
function resolveSelectable(b) {
  for (let guard = 0; b && guard < 50; guard++) {
    const g = grants.find((x) => bones[x.index] === b && x.ratio > 0);
    if (g) { b = bones[g.parentIndex]; continue; }
    if (isVisible(b)) return b;
    b = b.parent?.isBone ? b.parent : null;
  }
  return b;
}

// ---------- properties panel ----------
function refreshFields() {
  const box = $('boneFields');
  if (!selected) { $('boneTitle').textContent = 'No bone selected'; box.innerHTML = ''; $('pinBtn').classList.remove('on'); return; }
  $('boneTitle').innerHTML = `<b>${label(selected.name)}</b> <span class="muted">${selected.name} · ${cat.get(selected)}</span>`;
  $('pinBtn').classList.toggle('on', pins.has(selected));
  const e = new THREE.Euler().setFromQuaternion(selected.quaternion, 'XYZ');
  const i = bones.indexOf(selected), dp = selected.position.clone().sub(restPos[i]);
  const rows = [['Rot X', e.x / DEG], ['Rot Y', e.y / DEG], ['Rot Z', e.z / DEG]];
  if (isTranslatable(selected)) rows.push(['Loc X', dp.x], ['Loc Y', dp.y], ['Loc Z', dp.z]);
  if (box.dataset.bone === selected.name && document.activeElement?.parentElement === box) {
    // don't clobber the field the user is typing in
    [...box.querySelectorAll('input')].forEach((inp, k) => { if (inp !== document.activeElement) inp.value = rows[k][1].toFixed(1); });
    return;
  }
  box.dataset.bone = selected.name; box.innerHTML = '';
  rows.forEach(([name, val], k) => {
    const lab = document.createElement('span'); lab.textContent = name;
    const inp = document.createElement('input'); inp.type = 'number'; inp.step = k < 3 ? 1 : 0.1; inp.value = val.toFixed(1);
    inp.onfocus = pushUndo;
    inp.oninput = () => {
      const vals = [...box.querySelectorAll('input')].map((x) => +x.value || 0);
      selected.quaternion.setFromEuler(new THREE.Euler(vals[0] * DEG, vals[1] * DEG, vals[2] * DEG, 'XYZ'));
      if (vals.length > 3) selected.position.copy(restPos[i]).add(new V3(vals[3], vals[4], vals[5]));
      afterEdit([selected]);
    };
    box.append(lab, inp);
  });
}
function clearRot() { if (!selected) return; pushUndo(); selected.quaternion.identity(); afterEdit([selected]); }
function clearLoc() { if (!selected) return; pushUndo(); selected.position.copy(restPos[bones.indexOf(selected)]); afterEdit([selected]); attachGizmo(); }
function togglePin() {
  if (!selected) return; pushUndo();
  if (pins.has(selected)) pins.delete(selected); else pins.set(selected, wp(selected));
  refreshFields(); renderTree();
}
function mirrorPose() { // copy selected side to the other side (whole body if nothing selected)
  pushUndo();
  const side = selected ? sideOf(selected.name) || '.L' : '.L';
  for (const b of bones) if (sideOf(b.name) === side || (side === '.L' && /_L$/.test(b.name))) mirrorTo(b);
  afterEdit();
}
$('clearRot').onclick = clearRot; $('clearLoc').onclick = clearLoc; $('pinBtn').onclick = togglePin;

// ---------- outliner ----------
const collapsed = new Set();
function visParent(b) { for (let p = b.parent; p && p.isBone; p = p.parent) if (isVisible(p)) return p; return null; }
function renderTree(scroll = false) {
  if (!mesh) return;
  const tree = $('tree'), f = $('boneFilter').value.trim().toLowerCase();
  tree.innerHTML = '';
  const kids = new Map();
  for (const b of bones) if (isVisible(b)) { const p = visParent(b); if (!kids.has(p)) kids.set(p, []); kids.get(p).push(b); }
  const isPosed = (b) => Math.abs(b.quaternion.w) < 0.99999 || b.position.distanceToSquared(restPos[bones.indexOf(b)]) > 1e-8;
  const row = (b, depth, hasKids) => {
    const d = document.createElement('div'); d.className = 'node' + (b === selected ? ' sel' : '');
    d.style.paddingLeft = depth * 12 + 'px';
    const tw = document.createElement('span'); tw.className = 'tw'; tw.textContent = hasKids ? (collapsed.has(b) ? '▸' : '▾') : '';
    tw.onclick = (e) => { e.stopPropagation(); collapsed.has(b) ? collapsed.delete(b) : collapsed.add(b); renderTree(); };
    d.append(tw, label(b.name));
    if (label(b.name) !== b.name) { const jp = document.createElement('span'); jp.className = 'jp'; jp.textContent = b.name; d.append(jp); }
    if (isPosed(b)) { const s = document.createElement('span'); s.className = 'dot'; s.textContent = '●'; d.append(s); }
    if (pins.has(b)) { const s = document.createElement('span'); s.className = 'pin'; s.textContent = '📌'; d.append(s); }
    d.onclick = () => select(b);
    tree.append(d);
    if (b === selected && scroll) d.scrollIntoView({ block: 'nearest' });
  };
  if (f) { for (const b of bones) if (isVisible(b) && (b.name.toLowerCase().includes(f) || label(b.name).toLowerCase().includes(f))) row(b, 0, false); return; }
  const walk = (p, depth) => { for (const b of kids.get(p) || []) { const hk = kids.has(b); row(b, depth, hk); if (hk && !collapsed.has(b)) walk(b, depth + 1); } };
  walk(null, 0);
}
$('boneFilter').oninput = () => renderTree();
function renderColls() {
  const box = $('colls'); box.innerHTML = '';
  for (const c of COLLS) {
    const l = document.createElement('label'); const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = collVisible[c];
    cb.onchange = () => { collVisible[c] = cb.checked; renderTree(); };
    l.append(cb, c); box.append(l);
  }
}

// ---------- face ----------
function setMorph(name, v) { const i = mesh.morphTargetDictionary[name]; if (i !== undefined) mesh.morphTargetInfluences[i] = v; }
const FACES = {
  Neutral: {}, Smile: { にっこり: 1, にこ: 1, にこり口: 1 }, Smug: { どや: 1, ジト目: 0.45, にやり: 1 },
  Serious: { 真面目: 1, ｷﾘｯ: 1, ん: 1 }, Angry: { 怒り: 1, キッ: 1, む: 1 }, Sad: { 悲しい: 1, ジト目2: 0.3, ん2: 1 },
  Surprised: { おどろき: 1, びっくり: 1, おお: 1 }, Flustered: { でれ: 1, むふ: 1, はわ: 1 },
};
function setFace(name) { mesh.morphTargetInfluences.fill(0); for (const [k, v] of Object.entries(FACES[name])) setMorph(k, v); renderMorphs(); }
function renderMorphs() {
  if (!mesh) return;
  const f = $('morphFilter').value.trim().toLowerCase(), box = $('morphs'); box.innerHTML = '';
  for (const [name, idx] of Object.entries(mesh.morphTargetDictionary)) {
    if (f && !name.toLowerCase().includes(f)) continue;
    const v = mesh.morphTargetInfluences[idx];
    const row = document.createElement('div'); row.className = 'slider';
    row.innerHTML = `<span title="${name}">${name}</span><input type="range" min="0" max="1" step="0.01" value="${v}"><output>${v.toFixed(2)}</output>`;
    const inp = row.querySelector('input'), out = row.querySelector('output');
    inp.onpointerdown = pushUndo;
    inp.oninput = () => { mesh.morphTargetInfluences[idx] = +inp.value; out.textContent = (+inp.value).toFixed(2); };
    box.append(row);
  }
}
$('morphFilter').oninput = renderMorphs;
for (const n of Object.keys(FACES)) { const b = document.createElement('button'); b.textContent = n; b.onclick = () => { pushUndo(); setFace(n); }; $('faces').append(b); }

// transient morph animation (blink / vowels) layered on top of the user's values
const anims = [];
function animateMorph(name, keys) { anims.push({ name, keys, t0: performance.now() / 1000 }); }
let nextBlink = 2;
function tickAnims(now) {
  if ($('autoBlink').checked && now > nextBlink) { blink(); nextBlink = now + 2.5 + Math.random() * 4; }
  for (let i = anims.length - 1; i >= 0; i--) {
    const a = anims[i], t = now - a.t0, k = a.keys;
    if (t >= k[k.length - 1][0]) { setMorph(a.name, k[k.length - 1][1]); anims.splice(i, 1); continue; }
    let j = 0; while (k[j + 1][0] < t) j++;
    const [ta, va] = k[j], [tb, vb] = k[j + 1];
    setMorph(a.name, va + (vb - va) * ((t - ta) / (tb - ta)));
  }
}
function blink() { if (mesh) animateMorph('まばたき', [[0, 0], [0.06, 1], [0.12, 1], [0.22, 0]]); }
$('blinkBtn').onclick = blink;
$('aiueo').onclick = () => ['あ', 'い', 'う', 'え', 'お'].forEach((v, n) => {
  const s = n * 0.35; animateMorph(v, [[0, 0], [s, 0], [s + 0.1, 1], [s + 0.25, 1], [s + 0.35, 0]]);
});

// ---------- pose presets ----------
// Directions are in character space: f = forward, u = up, o = outward (toward that limb's side).
function dirFor(side, f, u, o = 0) {
  const out = LEFT.clone().multiplyScalar(side === '左' ? 1 : -1);
  return FWD.clone().multiplyScalar(f).addScaledVector(UP, u).addScaledVector(out, o).normalize();
}
function aim(name, tailName, d) {
  const b = byName.get(name), t = byName.get(tailName); if (!b || !t) return;
  mesh.updateMatrixWorld(true);
  const cur = wp(t).sub(wp(b)).normalize();
  rotateWorld(b, new Q().setFromUnitVectors(cur, d));
}
function limb(side, upper, lower, end, dUpper, dLower) {
  aim(side + upper, side + lower, dirFor(side, ...dUpper));
  aim(side + lower, side + end, dirFor(side, ...dLower));
}
function tilt(name, from, to, deg) { // rotate bone so "from" turns toward "to" by deg (world space)
  const b = byName.get(name); if (!b) return;
  mesh.updateMatrixWorld(true);
  rotateWorld(b, new Q().setFromAxisAngle(new V3().crossVectors(from, to).normalize(), deg * DEG));
}
function moveCenter(dy, df = 0) { const c = byName.get('センター'); c.position.addScaledVector(UP, dy).addScaledVector(FWD, df); mesh.updateMatrixWorld(true); }
function groundSnap(floor = 0.18) {
  mesh.updateMatrixWorld(true);
  const ys = ['左足首', '右足首', '左つま先', '右つま先'].map((n) => wp(byName.get(n)).y);
  moveCenter(floor - Math.min(...ys));
}
function resetBones() {
  bones.forEach((b, i) => { b.quaternion.identity(); b.position.copy(restPos[i]); });
  pins.clear(); props.clear(); mesh.updateMatrixWorld(true);
}
const BACK = () => FWD.clone().negate(), DOWN = () => UP.clone().negate();

// ---------- body collision clearance & clothing/hair push-aside ----------
let bodyColliders = [], softBones = [];
const BODY_COLLIDER_RE = /^(下半身|上半身|上半身2|上半身3|首|頭|胸|Sp_Ch_Bust|腰|左足|右足|Sp_Hi_MSkirt|Sp_Wa_Belt)/i;
const SOFT_BONE_RE = /^Sp_(He_Hair|He_Acc|Ch_Collrar|Ch_Ribbon|Ne_Frill|Wa_Belt|Hi_MSkirt)/i;
const _colA = new V3(), _colB = new V3(), _colP = new V3(), _colD = new V3(), _colN = new V3(), _colQ = new Q(), _colW = new Q();

function closestOnSeg(p, a, b, out) {
  _colD.subVectors(b, a);
  const lenSq = _colD.lengthSq();
  const t = lenSq > 1e-8 ? THREE.MathUtils.clamp(_colP.subVectors(p, a).dot(_colD) / lenSq, 0, 1) : 0;
  return out.copy(a).addScaledVector(_colD, t);
}

function buildCollisionRig() {
  bodyColliders = [];
  softBones = [];
  if (!mesh) return;
  mesh.updateMatrixWorld(true);
  const rbs = mesh.geometry.userData.MMD?.rigidBodies || [];
  for (const rb of rbs) {
    if (rb.boneIndex < 0) continue;
    const bone = bones[rb.boneIndex];
    if (!bone || !BODY_COLLIDER_RE.test(bone.name)) continue;
    const isCloth = /^Sp_(Hi_MSkirt|Wa_Belt)/i.test(bone.name);
    if (rb.type !== 0 && !isCloth) continue;
    const r = (rb.shapeType === 1 ? Math.min(rb.width, rb.depth) : rb.width) * (isCloth ? 0.75 : 1);
    const halfH = rb.shapeType === 0 ? 0 : rb.shapeType === 2 ? rb.height * 0.5 : Math.max(0, rb.height - r);
    if (r <= 0.05) continue;
    const center = new V3(...rb.position);
    const axis = new V3(0, 1, 0).applyEuler(new THREE.Euler(rb.rotation[0], rb.rotation[1], rb.rotation[2], 'ZXY')).multiplyScalar(halfH);
    const a = center.clone().sub(axis);
    const b = center.clone().add(axis);
    bodyColliders.push({ bone, a, b, radius: r });
  }
  if (!bodyColliders.length) {
    const addCap = (n1, n2, radius) => {
      const b1 = byName.get(n1), b2 = byName.get(n2);
      if (!b1 || !b2) return;
      bodyColliders.push({ bone: b1, a: new V3(), b: b1.worldToLocal(wp(b2)), radius });
    };
    addCap('下半身', '上半身', 1.35);
    addCap('上半身', '上半身2', 1.45);
    addCap('上半身2', '首', 1.35);
    const head = byName.get('頭');
    if (head) bodyColliders.push({ bone: head, a: new V3(0, 0.9, 0), b: new V3(0, 0.9, 0), radius: 1.25 });
  }
  for (const b of bones) {
    if (!SOFT_BONE_RE.test(b.name) || grantTargets.has(b)) continue;
    const child = b.children.find((c) => c.isBone);
    const localTail = child ? child.position.clone() : new V3(0, -1.2, 0);
    if (localTail.lengthSq() < 0.04) localTail.set(0, -1.2, 0);
    softBones.push({ bone: b, tailBone: child || null, localTail, radius: 0.48 });
  }
}

function getArmSegments() {
  const segs = [];
  for (const s of ['左', '右']) {
    const elbow = byName.get(s + 'ひじ'), wrist = byName.get(s + '手首');
    if (!elbow || !wrist) continue;
    const pe = wp(elbow), pw = wp(wrist);
    const tip = byName.get(s + '中指３') || byName.get(s + '中指１');
    const pt = tip ? wp(tip) : pw.clone().add(pw.clone().sub(pe).normalize().multiplyScalar(1.1));
    segs.push({ a: pe, b: pw, r: 0.52 }, { a: pw, b: pt, r: 0.78 });
  }
  return segs;
}

function clearHandsFromBody(pad = 0.42) {
  if (!mesh || !bodyColliders.length) return;
  for (let iter = 0; iter < 4; iter++) {
    mesh.updateMatrixWorld(true);
    const worldCols = bodyColliders.map((c) => ({
      a: c.a.clone().applyMatrix4(c.bone.matrixWorld),
      b: c.b.clone().applyMatrix4(c.bone.matrixWorld),
      r: c.radius,
    }));
    const arms = {};
    for (const s of ['左', '右']) {
      const upper = byName.get(s + '腕'), elbow = byName.get(s + 'ひじ'), wrist = byName.get(s + '手首');
      if (!upper || !elbow || !wrist) continue;
      const out = LEFT.clone().multiplyScalar(s === '左' ? 1 : -1);
      const pu = wp(upper), pe = wp(elbow);
      const upperPush = new V3();
      for (const ptSample of [pu.clone().lerp(pe, 0.55), pe]) {
        for (const c of worldCols) {
          closestOnSeg(ptSample, c.a, c.b, _colA);
          const dist = ptSample.distanceTo(_colA), need = c.r + pad * 0.8;
          if (dist < need) {
            _colN.subVectors(ptSample, _colA);
            if (_colN.lengthSq() < 1e-6) _colN.copy(out); else _colN.normalize();
            if (_colN.dot(FWD) < -0.15) _colN.addScaledVector(FWD, 0.45).addScaledVector(out, 0.55).normalize();
            const pen = need - dist;
            if (pen > upperPush.length()) upperPush.copy(_colN).multiplyScalar(pen);
          }
        }
      }
      if (upperPush.lengthSq() > 1e-5) {
        aim(s + '腕', s + 'ひじ', pe.clone().add(upperPush).sub(pu).normalize());
        mesh.updateMatrixWorld(true);
      }
      const pe2 = wp(elbow), pw = wp(wrist);
      const tip = byName.get(s + '中指３') || byName.get(s + '中指１');
      const pt = tip ? wp(tip) : pw.clone().add(pw.clone().sub(pe2).normalize().multiplyScalar(1.1));
      const samples = [pe2.clone().lerp(pw, 0.45), pe2.clone().lerp(pw, 0.8), pw, pw.clone().lerp(pt, 0.55)];
      arms[s] = { elbow: pe2, wrist: pw, palm: samples[3] };
      const wristPush = new V3();
      for (const ptSample of samples) {
        for (const c of worldCols) {
          closestOnSeg(ptSample, c.a, c.b, _colA);
          const dist = ptSample.distanceTo(_colA), need = c.r + pad;
          if (dist < need) {
            _colN.subVectors(ptSample, _colA);
            if (_colN.lengthSq() < 1e-6) _colN.copy(FWD); else _colN.normalize();
            if (_colN.dot(FWD) < -0.1) _colN.addScaledVector(FWD, 0.65).addScaledVector(out, 0.35).normalize();
            const pen = need - dist;
            if (pen > wristPush.length()) wristPush.copy(_colN).multiplyScalar(pen);
          }
        }
      }
      if (wristPush.lengthSq() > 1e-5) {
        aim(s + 'ひじ', s + '手首', pw.clone().add(wristPush).sub(pe2).normalize());
      }
    }
    if (arms['左'] && arms['右']) {
      const L = arms['左'], R = arms['右'];
      const dPalm = L.palm.distanceTo(R.palm);
      const dFore = closestOnSeg(L.wrist, R.elbow, R.wrist, _colA).distanceTo(L.wrist);
      const sep = Math.min(dPalm, dFore);
      if (sep < 0.82) {
        const push = (0.82 - sep) * 0.52;
        for (const s of ['左', '右']) {
          const pe = wp(byName.get(s + 'ひじ')), pw = wp(byName.get(s + '手首'));
          const out = LEFT.clone().multiplyScalar(s === '左' ? 1 : -1);
          aim(s + 'ひじ', s + '手首', pw.addScaledVector(out, push).addScaledVector(FWD, push * 0.25).sub(pe).normalize());
        }
      }
    }
  }
}

function applySoftPush(alpha = 1, refMap = null) {
  if (!mesh || !softBones.length) return;
  mesh.updateMatrixWorld(true);
  const segs = getArmSegments();
  for (const sb of softBones) {
    const b = sb.bone;
    const refQ = refMap?.get(b);
    const curQ = refQ ? b.quaternion.clone() : null;
    if (refQ) { b.quaternion.copy(refQ); b.updateMatrixWorld(true); }
    let targetQ = refQ ? refQ.clone() : b.quaternion.clone();
    if (segs.length) {
      const origin = wp(b);
      const tip = sb.tailBone ? wp(sb.tailBone) : sb.localTail.clone().applyMatrix4(b.matrixWorld);
      const dir = _colB.subVectors(tip, origin);
      const len = dir.length();
      if (len >= 1e-4) {
        dir.divideScalar(len);
        const mid = origin.clone().addScaledVector(dir, len * 0.65);
        let pushX = 0, pushY = 0, pushZ = 0, maxT = 0;
        for (const seg of segs) {
          closestOnSeg(mid, seg.a, seg.b, _colA);
          const dist = mid.distanceTo(_colA), reach = seg.r + sb.radius;
          if (dist < reach) {
            const t = 1 - dist / reach;
            _colN.subVectors(mid, _colA);
            if (_colN.lengthSq() < 1e-6) _colN.copy(FWD); else _colN.normalize();
            pushX += _colN.x * t; pushY += _colN.y * t; pushZ += _colN.z * t;
            if (t > maxT) maxT = t;
          }
        }
        if (maxT > 0) {
          const desired = dir.clone().add(new V3(pushX, pushY, pushZ).multiplyScalar(0.85)).normalize();
          _colQ.setFromUnitVectors(dir, desired);
          const angle = 2 * Math.acos(THREE.MathUtils.clamp(_colQ.w, -1, 1));
          const maxAngle = 28 * DEG;
          if (angle > maxAngle) _colQ.slerp(new Q(), 1 - maxAngle / angle);
          b.parent.getWorldQuaternion(_colW);
          targetQ = _colW.clone().invert().multiply(_colQ).multiply(_colW).multiply(targetQ);
        }
      }
    }
    if (curQ) b.quaternion.copy(curQ);
    if (alpha >= 1) b.quaternion.copy(targetQ);
    else b.quaternion.slerp(targetQ, alpha);
  }
}
const PRESETS = {
  Rest() {},
  Running() {
    tilt('上半身', UP, FWD, 14); tilt('頭', FWD, UP, 10);
    limb('左', '足', 'ひざ', '足首', [0.6, -0.8, 0.05], [-0.1, -1, 0]);
    aim('左足首', '左つま先', dirFor('左', 0.85, -0.5));
    limb('右', '足', 'ひざ', '足首', [-0.45, -0.89, 0.05], [-0.97, -0.15, 0]);
    aim('右足首', '右つま先', dirFor('右', -0.35, -0.94));
    limb('右', '腕', 'ひじ', '手首', [0.5, -0.85, 0.15], [0.85, 0.45, -0.3]);
    limb('左', '腕', 'ひじ', '手首', [-0.6, -0.78, 0.15], [0.75, -0.6, -0.1]);
    groundSnap(); setFace('Serious'); setMorph('あ', 0.25);
    setCam(LEFT.clone().multiplyScalar(-26).addScaledVector(FWD, 12).addScaledVector(UP, 11), new V3(0, 9, 0));
  },
  Sitting() {
    limb('左', '足', 'ひざ', '足首', [1, -0.05, 0.12], [0.1, -1, 0.02]);
    limb('右', '足', 'ひざ', '足首', [1, -0.05, 0.12], [0.1, -1, 0.02]);
    aim('左足首', '左つま先', dirFor('左', 1, -0.4)); aim('右足首', '右つま先', dirFor('右', 1, -0.4));
    limb('左', '腕', 'ひじ', '手首', [0.35, -0.92, 0.12], [0.9, -0.3, -0.3]);
    limb('右', '腕', 'ひじ', '手首', [0.35, -0.92, 0.12], [0.9, -0.3, -0.3]);
    tilt('頭', UP, LEFT, 8);
    groundSnap();
    // simple stool under the hips
    mesh.updateMatrixWorld(true);
    const hip = wp(byName.get('左足')).add(wp(byName.get('右足'))).multiplyScalar(0.5);
    const seatY = hip.y - 0.9;
    const mat = new THREE.MeshStandardMaterial({ color: 0x6b4f3a });
    const seat = new THREE.Mesh(new THREE.BoxGeometry(5, 0.5, 4.5), mat);
    seat.position.copy(hip).setY(seatY - 0.25).addScaledVector(FWD, 0.6);
    props.add(seat);
    for (const [sx, sz] of [[-2.2, -2], [2.2, -2], [-2.2, 2], [2.2, 2]]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.4, seatY - 0.5, 0.4), mat);
      leg.position.set(seat.position.x + sx, (seatY - 0.5) / 2, seat.position.z + sz); props.add(leg);
    }
    setFace('Smile');
    setCam(FWD.clone().multiplyScalar(30).addScaledVector(LEFT, 10).addScaledVector(UP, 9), new V3(0, 7, 0));
  },
  'Looking down on you'() {
    tilt('上半身', UP, BACK(), 5);
    tilt('首', FWD, DOWN(), 10); tilt('頭', FWD, DOWN(), 16); tilt('頭', UP, LEFT, 6);
    tilt('両目', FWD, DOWN(), 10);
    for (const s of ['左', '右']) {
      limb(s, '腕', 'ひじ', '手首', [-0.25, -0.7, 0.65], [0.15, -0.35, -0.92]); // hands on hips
      aim(s + '足', s + 'ひざ', dirFor(s, 0, -1, 0.08));
    }
    groundSnap(); setFace('Smug');
    setCam(FWD.clone().multiplyScalar(13).addScaledVector(UP, 4), new V3(0, 14.5, 0));
  },
};
function applyPreset(name) {
  pushUndo(); resetBones(); PRESETS[name]();
  if (name !== 'Rest') { clearHandsFromBody(); applySoftPush(1); }
  select(null); afterEdit();
}
for (const n of Object.keys(PRESETS)) { const b = document.createElement('button'); b.textContent = n; b.onclick = () => applyPreset(n); $('presets').append(b); }

// ---------- save / load ----------
$('savePose').onclick = () => {
  const data = { bones: {}, morphs: {}, pins: {} };
  bones.forEach((b, i) => {
    if (grantTargets.has(b)) return;
    const dp = b.position.clone().sub(restPos[i]);
    if (Math.abs(b.quaternion.w) < 0.99999 || dp.lengthSq() > 1e-8) data.bones[b.name] = { q: b.quaternion.toArray().map((x) => +x.toFixed(5)), p: dp.toArray().map((x) => +x.toFixed(4)) };
  });
  for (const [n, i] of Object.entries(mesh.morphTargetDictionary)) if (mesh.morphTargetInfluences[i] > 0) data.morphs[n] = +mesh.morphTargetInfluences[i].toFixed(3);
  for (const [b, v] of pins) data.pins[b.name] = v.toArray();
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
  a.download = 'dream-journey-pose.json'; a.click();
};
$('loadPose').onclick = () => $('poseFile').click();
$('poseFile').onchange = async (e) => {
  const data = JSON.parse(await e.target.files[0].text()); e.target.value = '';
  pushUndo(); resetBones(); mesh.morphTargetInfluences.fill(0);
  for (const [n, v] of Object.entries(data.bones || {})) {
    const b = byName.get(n); if (!b) continue;
    b.quaternion.fromArray(v.q); b.position.copy(restPos[bones.indexOf(b)]).add(new V3().fromArray(v.p));
  }
  for (const [n, v] of Object.entries(data.morphs || {})) setMorph(n, v);
  for (const [n, v] of Object.entries(data.pins || {})) if (byName.get(n)) pins.set(byName.get(n), new V3().fromArray(v));
  select(null); afterEdit(); renderMorphs();
};

// ---------- toolbar / keys ----------
$('mRotate').onclick = () => setMode('rotate');
$('mGrab').onclick = () => setMode('grab');
function toggleSpace() { tc.setSpace(tc.space === 'local' ? 'world' : 'local'); $('mSpace').textContent = tc.space === 'local' ? 'Local' : 'Global'; }
$('mSpace').onclick = toggleSpace;
$('undo').onclick = undo; $('redo').onclick = redo;
$('resetAll').onclick = () => applyPreset('Rest');
$('chainLen').onchange = () => {};
function toggleBones() { overlay.visible = !overlay.visible; $('toggleBones').textContent = overlay.visible ? 'Hide bones' : 'Show bones'; }
$('toggleBones').onclick = toggleBones;
const frontCam = () => setCam(FWD.clone().multiplyScalar(34).addScaledVector(UP, 12), new V3(0, 10, 0));
$('camFront').onclick = frontCam;
$('camSide').onclick = () => setCam(LEFT.clone().multiplyScalar(-34).addScaledVector(UP, 12), new V3(0, 10, 0));
$('camLow').onclick = () => setCam(FWD.clone().multiplyScalar(13).addScaledVector(UP, 4), new V3(0, 14.5, 0));
let axisLock = null;
function lockAxis(a) {
  axisLock = axisLock === a ? null : a;
  tc.showX = !axisLock || axisLock === 'X'; tc.showY = !axisLock || axisLock === 'Y'; tc.showZ = !axisLock || axisLock === 'Z';
}
addEventListener('keydown', (e) => {
  if (vtuber) return;
  if (e.target.matches('input, select, textarea')) return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redo(); return; }
  if (e.altKey && k === 'r') { e.preventDefault(); clearRot(); return; }
  if (e.altKey && k === 'g') { e.preventDefault(); clearLoc(); return; }
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  const act = {
    r: () => setMode('rotate'), g: () => setMode('grab'), l: toggleSpace, p: togglePin, m: mirrorPose, h: toggleBones,
    x: () => lockAxis('X'), y: () => lockAxis('Y'), z: () => lockAxis('Z'), escape: () => select(null),
    1: frontCam, 3: () => $('camSide').onclick(), 7: () => setCam(new V3(0, 40, 0.01), new V3(0, 8, 0)),
    f: () => { if (selected) { const p = wp(selected); setCam(p.clone().add(camera.position.clone().sub(orbit.target).setLength(10)), p); } },
  }[k];
  if (act) { e.preventDefault(); act(); }
});

// ---------- loading ----------
const loader = new MMDLoader();
let vtuber = false, savedStudio = null;
let vtuberBase = null, vtuberHair = [], lastFrame = 0;
let vtuberPoseName = 'Clasped', vtuberFaceName = 'Neutral';
let petMode = false, petPointerId = null, petLast = null, petEnergy = 0, petTilt = 0, petNod = 0, petLastHeart = 0, overlayPetting = false;
const PET_FACE = { にっこり: 0.9, にこ: 0.85, にこり口: 0.75, でれ: 0.6 };
const _idleE = new THREE.Euler(), _idleQ = new Q(), _idleTargetQ = new Q(), _idleTargetP = new V3();
const VTUBER_IDLE_BONES = ['グルーブ', '上半身', '上半身2', '上半身3', '首', '頭', '両目', '左肩', '右肩', '左腕', '右腕', '左ひじ', '右ひじ', '左手首', '右手首', '左耳', '右耳'];
const VTUBER_POSES = {
  Clasped() {
    for (const s of ['左', '右']) limb(s, '腕', 'ひじ', '手首', [0.16, -0.95, 0.24], [0.36, -0.78, -0.45]);
  },
  Relaxed() {
    for (const s of ['左', '右']) limb(s, '腕', 'ひじ', '手首', [0, -1, 0.15], [0.12, -1, 0.1]);
  },
  'Hand on chest'() {
    limb('右', '腕', 'ひじ', '手首', [0.25, -0.88, 0.12], [0.45, 0.52, -0.72]);
    limb('左', '腕', 'ひじ', '手首', [0.04, -1, 0.14], [0.12, -1, 0.08]);
  },
  'Hands on hips'() {
    tilt('上半身', UP, BACK(), 3);
    for (const s of ['左', '右']) limb(s, '腕', 'ひじ', '手首', [-0.22, -0.72, 0.65], [0.15, -0.35, -0.92]);
  },
  Thinking() {
    limb('右', '腕', 'ひじ', '手首', [0.45, -0.68, 0.18], [0.25, 0.88, -0.42]);
    limb('左', '腕', 'ひじ', '手首', [0.15, -0.95, 0.1], [0.45, -0.35, -0.82]);
    tilt('頭', UP, LEFT, 6);
  },
  'Open / Smile'() {
    for (const s of ['左', '右']) limb(s, '腕', 'ひじ', '手首', [0.12, -0.92, 0.28], [0.45, -0.75, 0.18]);
    tilt('頭', UP, LEFT, -5);
  },
  Denial() {
    limb('右', '腕', 'ひじ', '手首', [0.32, -0.78, 0.38], [0.48, 0.82, 0.18]);
    limb('左', '腕', 'ひじ', '手首', [0, -1, 0.15], [0.12, -1, 0.1]);
    tilt('頭', FWD, LEFT, 8);
  },
  Downcast() {
    for (const s of ['左', '右']) limb(s, '腕', 'ひじ', '手首', [0.16, -0.95, 0.24], [0.36, -0.78, -0.45]);
    tilt('首', FWD, DOWN(), 6); tilt('頭', FWD, DOWN(), 10);
  },
};
const speech = createSpeech({ ready: () => !!mesh, setMouth: value => {
  if (!mesh || !vtuber) return;
  for (const vowel of ['あ', 'い', 'う', 'え', 'お']) setMorph(vowel, vowel === 'あ' ? value : 0);
} });
function syncZoomUI() {
  const dist = camera.position.distanceTo(orbit.target);
  const el = $('vtuberZoom'), out = $('zoomValue');
  if (el) el.value = String(THREE.MathUtils.clamp(dist, +el.min, +el.max).toFixed(1));
  if (out) out.value = dist.toFixed(1);
}
function setVtuberZoom(dist) {
  const dir = camera.position.clone().sub(orbit.target);
  if (dir.lengthSq() < 1e-6) dir.copy(FWD);
  camera.position.copy(orbit.target).add(dir.normalize().multiplyScalar(dist));
  orbit.update();
  syncZoomUI();
}
orbit.addEventListener('change', () => { if (vtuber) syncZoomUI(); });
function frameFace(dist = 13) {
  if (!mesh) return;
  const head = byName.get('頭');
  const target = head ? wp(head) : new V3(0, 16, 0);
  target.y -= 0.6;
  const aspect = camera.aspect || 1;
  const d = aspect < 0.85 ? dist * (0.85 / Math.max(aspect, 0.45)) : dist;
  setCam(target.clone().addScaledVector(FWD, d).add(new V3(0, 0.3, 0)), target);
  syncZoomUI();
}
function captureVtuberBase() {
  vtuberBase = new Map();
  vtuberHair = [];
  for (const name of VTUBER_IDLE_BONES) {
    const b = byName.get(name);
    if (b) vtuberBase.set(b, { q: b.quaternion.clone(), p: b.position.clone() });
  }
  let idx = 0;
  for (const sb of softBones) {
    const b = sb.bone;
    const base = { q: b.quaternion.clone(), p: b.position.clone() };
    vtuberBase.set(b, base);
    if (/^Sp_He_(Hair|Acc)/i.test(b.name)) {
      const m = b.name.match(/_(\d+)$/);
      vtuberHair.push({ bone: b, base, depth: m ? Math.min(3, +m[1]) : 0, phase: (idx++ * 0.73) % (Math.PI * 2) });
    }
  }
}
const FACE_MORPH_NAMES = [...new Set(Object.values(FACES).flatMap((f) => Object.keys(f)))];
const FACE_MOUTH_MORPHS = new Set(['にこり口', 'にやり', 'ん', 'む', 'ん2', 'おお', 'はわ']);
function refreshVtuberButtons() {
  for (const b of $('vtuberPoses').children) b.classList.toggle('on', b.dataset.name === vtuberPoseName);
  for (const b of $('vtuberFaces').children) b.classList.toggle('on', b.dataset.name === vtuberFaceName);
}
function applyVtuberPoseTarget(name) {
  vtuberPoseName = name;
  refreshVtuberButtons();
  if (!mesh || !vtuber) return;
  const prev = vtuberBase ? new Map([...vtuberBase.keys()].map((b) => [b, { q: b.quaternion.clone(), p: b.position.clone() }])) : null;
  resetBones();
  (VTUBER_POSES[name] || VTUBER_POSES.Clasped)();
  if ($('avoidClipping')?.checked) clearHandsFromBody();
  solveGrants(); mesh.updateMatrixWorld(true);
  captureVtuberBase();
  if (prev) for (const [b, s] of prev) { b.quaternion.copy(s.q); b.position.copy(s.p); }
}
function setVtuberFace(name) {
  vtuberFaceName = name;
  refreshVtuberButtons();
}
function enterVtuberPose() {
  resetBones();
  (VTUBER_POSES[vtuberPoseName] || VTUBER_POSES.Clasped)();
  if ($('avoidClipping')?.checked) clearHandsFromBody();
  mesh.morphTargetInfluences.fill(0);
  for (const [k, v] of Object.entries(FACES[vtuberFaceName] || {})) setMorph(k, v);
  solveGrants(); mesh.updateMatrixWorld(true); frameFace();
  captureVtuberBase();
  if ($('avoidClipping')?.checked) applySoftPush(1);
  refreshVtuberButtons();
}
function blendIdleRot(name, rx, ry, rz, alpha) {
  const b = byName.get(name), base = b && vtuberBase?.get(b);
  if (!base) return;
  _idleTargetQ.copy(base.q).multiply(_idleQ.setFromEuler(_idleE.set(rx * DEG, ry * DEG, rz * DEG, 'XYZ')));
  b.quaternion.slerp(_idleTargetQ, alpha);
}
function setPetMode(next) {
  petMode = !!(next && vtuber && !OVERLAY);
  petPointerId = null; petLast = null;
  document.body.classList.toggle('petting', petMode);
  document.body.classList.remove('pet-active');
  const btn = $('petBtn');
  if (btn) { btn.classList.toggle('on', petMode); btn.setAttribute('aria-pressed', String(petMode)); }
  if (vtuber && !OVERLAY) orbit.enabled = !petMode;
}
function spawnPetHeart(clientX, clientY) {
  const r = view.getBoundingClientRect();
  const el = document.createElement('span');
  el.className = 'pet-heart';
  el.textContent = Math.random() < 0.78 ? '♥' : '✦';
  el.style.left = `${clientX - r.left}px`;
  el.style.top = `${clientY - r.top}px`;
  el.style.setProperty('--dx', `${Math.round((Math.random() - 0.5) * 34)}px`);
  view.appendChild(el);
  el.addEventListener('animationend', () => el.remove(), { once: true });
}
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (!vtuber || !petMode || !mesh || e.button > 0) return;
  petPointerId = e.pointerId;
  petLast = [e.clientX, e.clientY];
  renderer.domElement.setPointerCapture?.(e.pointerId);
  document.body.classList.add('pet-active');
  petEnergy = Math.min(1, petEnergy + 0.45);
  petNod = Math.min(1, petNod + 0.65);
  petLastHeart = performance.now();
  spawnPetHeart(e.clientX, e.clientY);
});
renderer.domElement.addEventListener('pointermove', (e) => {
  if (!vtuber || !petMode || petPointerId !== e.pointerId || !petLast) return;
  const dx = e.clientX - petLast[0], dy = e.clientY - petLast[1];
  const dist = Math.hypot(dx, dy);
  petLast = [e.clientX, e.clientY];
  if (dist > 1) {
    petEnergy = Math.min(1, petEnergy + dist * 0.006);
    petTilt = THREE.MathUtils.clamp(petTilt + dx * 0.015, -1, 1);
    petNod = Math.min(1, petNod + dist * 0.008);
    const nowMs = performance.now();
    if (nowMs - petLastHeart > 180) {
      petLastHeart = nowMs;
      spawnPetHeart(e.clientX, e.clientY);
    }
  }
});
function endPet(e) {
  if (petPointerId !== e.pointerId) return;
  petPointerId = null; petLast = null;
  document.body.classList.remove('pet-active');
}
renderer.domElement.addEventListener('pointerup', endPet);
renderer.domElement.addEventListener('pointercancel', endPet);

function tickVtuberIdle(now, dt) {
  if (!vtuberBase) return;
  const alpha = 1 - Math.exp(-dt * 5.5);
  petEnergy = Math.max(0, petEnergy - dt * (petPointerId !== null || overlayPetting ? 0.15 : 0.65));
  petTilt *= Math.exp(-dt * 5);
  petNod *= Math.exp(-dt * 6);
  const targetFace = FACES[vtuberFaceName] || {}, talking = speech.isActive();
  for (const name of FACE_MORPH_NAMES) {
    const idx = mesh.morphTargetDictionary[name];
    if (idx === undefined) continue;
    const baseGoal = targetFace[name] || 0;
    const petGoal = PET_FACE[name] ? baseGoal + (PET_FACE[name] - baseGoal) * petEnergy : baseGoal * (1 - petEnergy * 0.6);
    const goal = talking && FACE_MOUTH_MORPHS.has(name) ? 0 : petGoal;
    mesh.morphTargetInfluences[idx] += (goal - mesh.morphTargetInfluences[idx]) * alpha;
  }
  const avoid = $('avoidClipping')?.checked;
  const petEar = petEnergy * (8 + 4 * Math.sin(now * 9));
  const petHeadPitch = petEnergy * 5.5 + petNod * 4;
  const petNeckPitch = petEnergy * 3.5 + petNod * 2.5;
  const petHeadYaw = petTilt * 4;
  const petHeadRoll = petTilt * 6;
  const petNeckRoll = petTilt * 3.5;
  if (!$('idleSway')?.checked) {
    const softSet = avoid ? new Set(softBones.map((sb) => sb.bone)) : null;
    for (const [b, base] of vtuberBase) {
      b.position.lerp(base.p, alpha);
      if (!softSet || !softSet.has(b)) b.quaternion.slerp(base.q, alpha);
    }
    if (petEnergy > 0.005 || Math.abs(petTilt) > 0.005 || petNod > 0.005) {
      blendIdleRot('首', petNeckPitch, 0, petNeckRoll, alpha);
      blendIdleRot('頭', petHeadPitch, petHeadYaw, petHeadRoll, alpha);
      blendIdleRot('左耳', 0, 0, petEar, alpha);
      blendIdleRot('右耳', 0, 0, -petEar, alpha);
    }
    if (avoid) {
      const refMap = new Map();
      for (const sb of softBones) { const base = vtuberBase.get(sb.bone); if (base) refMap.set(sb.bone, base.q); }
      applySoftPush(alpha, refMap);
    }
    return;
  }
  const breath = Math.sin(now * 1.15);
  const sway = 0.65 * Math.sin(now * 0.52) + 0.35 * Math.sin(now * 0.83 + 1.3);
  const headYaw = 0.6 * Math.sin(now * 0.38 + 0.7) + 0.4 * Math.sin(now * 0.67 + 2.4);
  const headRoll = 0.65 * Math.sin(now * 0.45 + 1.8) + 0.35 * Math.sin(now * 0.74 + 0.2);
  const headPitch = 0.55 * Math.sin(now * 0.58 + 0.5) + 0.45 * Math.sin(now * 1.15 - 0.4);

  const groove = byName.get('グルーブ'), gBase = groove && vtuberBase.get(groove);
  if (gBase) {
    _idleTargetP.set(gBase.p.x + sway * 0.1, gBase.p.y + breath * 0.04, gBase.p.z);
    groove.position.lerp(_idleTargetP, alpha);
  }

  blendIdleRot('上半身', breath * 0.4, sway * 0.7, sway * 0.95, alpha);
  blendIdleRot('上半身2', breath * 0.75, sway * 0.35, sway * 0.75, alpha);
  blendIdleRot('上半身3', breath * 0.55, 0, sway * 0.4, alpha);
  blendIdleRot('左肩', 0, 0, breath * 0.65, alpha);
  blendIdleRot('右肩', 0, 0, -breath * 0.65, alpha);
  blendIdleRot('左腕', 0, 0, -breath * 0.45, alpha);
  blendIdleRot('右腕', 0, 0, breath * 0.45, alpha);
  blendIdleRot('左ひじ', 0, 0, 0, alpha);
  blendIdleRot('右ひじ', 0, 0, 0, alpha);
  blendIdleRot('左手首', 0, 0, 0, alpha);
  blendIdleRot('右手首', 0, 0, 0, alpha);
  blendIdleRot('首', headPitch * 0.7 + petNeckPitch, headYaw * 1.2, headRoll * 0.95 + petNeckRoll, alpha);
  blendIdleRot('頭', headPitch * 1.25 + petHeadPitch, headYaw * 2.1 + petHeadYaw, headRoll * 1.9 + petHeadRoll, alpha);
  blendIdleRot('両目', -headPitch * 0.35, -headYaw * 0.65 + 0.75 * Math.sin(now * 0.31 + 2.1), 0, alpha);

  const earPulse = (phase, period) => { const u = (now + phase) % period; return u < 0.6 ? 0.5 - 0.5 * Math.cos((u / 0.6) * Math.PI * 2) : 0; };
  blendIdleRot('左耳', 0, 0, 0.7 * Math.sin(now * 0.7 + 0.4) + 2.4 * earPulse(1.2, 6.8) + petEar, alpha);
  blendIdleRot('右耳', 0, 0, -(0.7 * Math.sin(now * 0.75 + 1.9) + 2.4 * earPulse(4.1, 8.3)) - petEar, alpha);

  const refMap = new Map();
  for (const h of vtuberHair) {
    const lag = h.depth * 0.32, amp = 0.65 + h.depth * 0.4;
    const rz = (-Math.sin((now - lag) * 0.52 + h.phase * 0.15) - 0.3 * Math.sin((now - lag) * 1.15 + h.phase)) * amp + petTilt * 3.5;
    const rx = Math.sin((now - lag) * 0.8 + h.phase * 0.7) * amp * 0.3;
    const q = h.base.q.clone().multiply(_idleQ.setFromEuler(_idleE.set(rx * DEG, 0, rz * DEG, 'XYZ')));
    if (avoid) refMap.set(h.bone, q); else h.bone.quaternion.slerp(q, alpha);
  }
  for (const sb of softBones) {
    if (refMap.has(sb.bone)) continue;
    const base = vtuberBase.get(sb.bone);
    if (!base) continue;
    if (avoid) refMap.set(sb.bone, base.q); else sb.bone.quaternion.slerp(base.q, alpha);
  }
  if (avoid) applySoftPush(alpha, refMap);
}
function switchTab(next) {
  if (next === vtuber) return;
  speech.stop();
  if (next) {
    if (mesh) savedStudio = { pose: snapshot(), camera: camera.position.clone(), target: orbit.target.clone(), bones: overlay.visible, props: [...props.children] };
    select(null); tc.detach(); overlay.visible = false; props.visible = false;
    if (mesh) enterVtuberPose();
  } else {
    props.visible = true;
    if (savedStudio && mesh) { restore(savedStudio.pose); if (savedStudio.props.length) props.add(...savedStudio.props); setCam(savedStudio.camera, savedStudio.target); overlay.visible = savedStudio.bones; }
    else {
      if (mesh) { resetBones(); mesh.morphTargetInfluences.fill(0); refreshFields(); renderTree(); renderMorphs(); frontCam(); }
      overlay.visible = true;
    }
    savedStudio = null;
  }
  vtuber = next; if (!next) setPetMode(false);
  orbit.enabled = !petMode; orbit.enableRotate = !next; orbit.enableZoom = true; orbit.enablePan = true;
  document.body.classList.toggle('vtuber', next);
  for (const [id, active] of [['poseTab', !next], ['vtuberTab', next]]) { $(id).classList.toggle('on', active); $(id).setAttribute('aria-selected', String(active)); }
  resize();
}
$('poseTab').onclick = () => switchTab(false);
$('vtuberTab').onclick = () => switchTab(true);
$('reframe').onclick = () => frameFace();
$('petBtn').onclick = () => setPetMode(!petMode);
$('vtuberZoom').oninput = () => { if (vtuber) setVtuberZoom(+$('vtuberZoom').value); };
$('avoidClipping').onchange = () => { if (vtuber) applyVtuberPoseTarget(vtuberPoseName); };
for (const n of Object.keys(VTUBER_POSES)) {
  const b = document.createElement('button'); b.textContent = n; b.dataset.name = n;
  b.onclick = () => applyVtuberPoseTarget(n); $('vtuberPoses').append(b);
}
for (const n of Object.keys(FACES)) {
  const b = document.createElement('button'); b.textContent = n; b.dataset.name = n;
  b.onclick = () => setVtuberFace(n); $('vtuberFaces').append(b);
}
refreshVtuberButtons();
function disposeMesh(m) {
  if (!m) return;
  m.geometry?.dispose();
  const mats = Array.isArray(m.material) ? m.material : [m.material];
  for (const mat of mats) {
    if (!mat) continue;
    for (const v of Object.values(mat)) if (v?.isTexture) v.dispose();
    mat.dispose();
  }
}
function pruneEmptyMorphs(m) {
  const pos = m.geometry?.morphAttributes?.position;
  const basePos = m.geometry?.attributes?.position?.array;
  if (!pos?.length || !basePos || !m.morphTargetDictionary) return;
  const relative = !!m.geometry.morphTargetsRelative;
  const entries = Object.entries(m.morphTargetDictionary);
  const keepPos = [], dict = {};
  for (const [name, idx] of entries) {
    const attr = pos[idx];
    if (!attr) continue;
    let nonZero = false;
    const arr = attr.array;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] !== (relative ? 0 : basePos[i])) { nonZero = true; break; }
    }
    if (!nonZero) continue;
    dict[name] = keepPos.length;
    keepPos.push(attr);
  }
  if (keepPos.length === pos.length) return;
  m.geometry.morphAttributes.position = keepPos;
  m.morphTargetDictionary = dict;
  m.morphTargetInfluences = new Array(keepPos.length).fill(0);
}
function load(url) {
  speech.stop(); savedStudio = null; vtuberBase = null; vtuberHair = []; bodyColliders = []; softBones = [];
  $('status').textContent = 'Loading…';
  if (mesh) { tc.detach(); scene.remove(mesh); disposeMesh(mesh); mesh = null; }
  loader.load(url, (m) => {
    pruneEmptyMorphs(m);
    mesh = m; scene.add(mesh);
    bones = mesh.skeleton.bones; byName = new Map(bones.map((b) => [b.name, b]));
    restPos = bones.map((b) => b.position.clone());
    grants = mesh.geometry.userData.MMD?.grants || [];
    grantTargets = new Set(grants.map((g) => bones[g.index]));
    cat.clear(); for (const b of bones) cat.set(b, category(b));
    mesh.updateMatrixWorld(true);
    // which way does she face / which side is her left?
    const nose = byName.get('Nose'), head = byName.get('頭'), lArm = byName.get('左腕');
    FWD.set(0, 0, nose && head && wp(nose).z < wp(head).z ? -1 : 1);
    LEFT.set(lArm && wp(lArm).x < 0 ? -1 : 1, 0, 0);
    // hinge joints: knees bend backward, elbows bend forward
    hinges.clear();
    for (const s of ['左', '右']) {
      const add = (j, end, bendDir, max) => {
        const jb = byName.get(s + j), eb = byName.get(s + end); if (!jb || !eb) return;
        const d = wp(eb).sub(wp(jb)).normalize();
        hinges.set(jb, { axis: new V3().crossVectors(d, bendDir).normalize(), min: 0, max: max * DEG });
      };
      add('ひざ', '足首', FWD.clone().negate(), 165);
      add('ひじ', '手首', FWD, 150);
    }
    pins.clear(); undoStack.length = 0; redoStack.length = 0; selected = null;
    buildCollisionRig(); buildOverlay(); renderColls(); renderTree(); renderMorphs(); refreshFields(); frontCam();
    $('status').textContent = `${bones.length} bones · ${Object.keys(mesh.morphTargetDictionary).length} morphs`;
    speech.loaded(); if (vtuber) { enterVtuberPose(); overlay.visible = false; }
    if (OVERLAY) overlayModelReady();
  }, (e) => { if (e.total) $('status').textContent = `Loading… ${Math.round((e.loaded / e.total) * 100)}%`; },
  (err) => { $('status').textContent = 'Failed to load: ' + err; console.error(err); });
}
$('modelSel').onchange = (e) => load(e.target.value);

// ---------- overlay mode ----------
let overlayActive = false, overlayStarted = false, lastRender = 0, overlayCharacters = null;
function frameWaistUp() {
  const head = byName.get('頭'), waist = byName.get('上半身');
  if (!head || !waist) return frameFace();
  // Top of the whole model (ear tips) so nothing is cropped; margin covers idle sway.
  // Measured on the skinned (posed) vertices; the geometry's own bounding box is the bind pose.
  mesh.updateMatrixWorld(true);
  let top = -Infinity;
  const v = new V3(), count = mesh.geometry.attributes.position.count;
  for (let i = 0; i < count; i++) top = Math.max(top, mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld).y);
  const earTop = top + 0.4, bottom = wp(waist).y - 0.5;
  // Ears sit at 86% of the view height; the top strip stays clear for the speech bubble.
  const height = (earTop - bottom) / 0.86;
  const target = new V3(wp(head).x, bottom + height / 2, wp(head).z);
  // vertical view at distance d is 2·d·tan(fov/2)
  const dist = height / (2 * Math.tan((camera.fov / 2) * DEG));
  setCam(target.clone().addScaledVector(FWD, dist), target);
}
function overlayModelReady() {
  orbit.enabled = false;
  frameWaistUp();
  if (overlayStarted) return;
  overlayStarted = true;
  startOverlay({
    play: (bytes) => speech.play(bytes),
    setFace: (name) => setVtuberFace(name),
    setActive: (active) => { overlayActive = active; },
    isOverHer(x, y) {
      if (!mesh) return false;
      const r = renderer.domElement.getBoundingClientRect();
      ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      return ray.intersectObject(mesh, false).length > 0;
    },
    onPet(ev) {
      if (ev.type === 'start') {
        overlayPetting = true;
        petEnergy = Math.min(1, petEnergy + 0.45);
        petNod = Math.min(1, petNod + 0.65);
      } else if (ev.type === 'move') {
        petEnergy = Math.min(1, petEnergy + ev.dist * 0.006);
        petTilt = THREE.MathUtils.clamp(petTilt + ev.dx * 0.015, -1, 1);
        petNod = Math.min(1, petNod + ev.dist * 0.008);
      } else if (ev.type === 'end') {
        overlayPetting = false;
      }
    },
  }, overlayCharacters);
}
if (OVERLAY) document.body.classList.add('overlay');
switchTab(true);

renderer.setAnimationLoop((t) => {
  const now = t / 1000;
  if (OVERLAY) { // 30 fps while she reacts, talks, or is being petted; 10 fps idle
    const fps = overlayActive || speech.isActive() || overlayPetting || petEnergy > 0.01 ? 30 : 10;
    if (now - lastRender < 1 / fps - 0.002) return;
    lastRender = now;
  }
  const dt = lastFrame ? Math.min(0.1, Math.max(0, now - lastFrame)) : 1 / 60;
  lastFrame = now;
  if (mesh) { tickAnims(now); if (vtuber) { speech.tick(now); tickVtuberIdle(now, dt); } solveGrants(); updateOverlay(); }
  orbit.update(); renderer.render(scene, camera);
});
if (OVERLAY) loadCharacters().then((characters) => { overlayCharacters = characters; load(characters.current.model); });
else load($('modelSel').value);
