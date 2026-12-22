import { loadCharacters, startOverlay } from './overlay.js';
import { createOverlayAudio } from './overlay-audio.js';
import { expressionParameters, prepareLive2DSettings } from './live2d-model.js';

const status = document.getElementById('modelStatus');
let app, model, active = false;
const audio = createOverlayAudio();
const pixel = new Uint8Array(4);

async function readJSON(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
  return response.json();
}

try {
  const characters = await loadCharacters('live2d');
  const character = characters.current;
  document.title = `${character.name} — overlay`;
  let face = 'Neutral', faces = {};
  let petting = false, petEnergy = 0, petTilt = 0, petNod = 0;
  startOverlay({
    play: (bytes) => audio.play(bytes),
    setFace: (name) => { face = name; },
    setActive: (value) => { active = value; },
    isOverHer(x, y) {
      if (!model || !app) return false;
      const rect = app.view.getBoundingClientRect();
      const px = Math.floor((x - rect.left) * app.view.width / rect.width);
      const py = app.view.height - 1 - Math.floor((y - rect.top) * app.view.height / rect.height);
      if (px < 0 || py < 0 || px >= app.view.width || py >= app.view.height) return false;
      // Read one rendered pixel so the transparent space remains click-through.
      const gl = app.renderer.gl;
      gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      return pixel[3] > 24;
    },
    onPet(ev) {
      if (ev.type === 'start') {
        petting = true;
        petEnergy = Math.min(1, petEnergy + 0.45);
        petNod = Math.min(1, petNod + 0.65);
      } else if (ev.type === 'move') {
        petEnergy = Math.min(1, petEnergy + ev.dist * 0.006);
        petTilt = Math.max(-1, Math.min(1, petTilt + ev.dx * 0.015));
        petNod = Math.min(1, petNod + ev.dist * 0.008);
      } else if (ev.type === 'end') {
        petting = false;
      }
    },
  }, characters);

  const view = document.getElementById('view');
  if (!window.PIXI?.live2d || !window.Live2DCubismCore) throw new Error('Live2D runtime is unavailable');
  app = new PIXI.Application({
    resizeTo: view, backgroundAlpha: 0, antialias: true,
    resolution: Math.min(devicePixelRatio || 1, 2), autoDensity: true,
    preserveDrawingBuffer: true,
  });
  view.append(app.view);
  const url = new URL(character.model, location.href).href;
  const source = await readJSON(url);
  faces = Object.fromEntries(await Promise.all(Object.entries(character.faces).map(async ([name, group]) => {
    const file = source.FileReferences.Motions[group]?.[0]?.File;
    if (!file) throw new Error(`Missing ${name} expression`);
    return [name, expressionParameters(await readJSON(new URL(file, url)))];
  })));
  const settings = prepareLive2DSettings(source, character, url);
  model = await PIXI.live2d.Live2DModel.from(settings, { autoInteract: false, autoUpdate: false });
  app.stage.addChild(model);
  const internal = model.internalModel;
  const core = internal.coreModel;
  // Wait for the standing pose before framing, so the bind pose's outstretched arms
  // do not determine her size or flash while the idle motion is loading.
  await model.motion('Idle', 0, PIXI.live2d.MotionPriority.FORCE);
  model.update(500);
  const parameters = new Set(core.getModel().parameters.ids);
  const setParameter = (id, value) => { if (parameters.has(id)) core.setParameterValueById(id, value); };
  let elapsed = 0, blinkAt = 3 + Math.random() * 2;
  const currentFace = { ...faces.Neutral };
  internal.on('beforeModelUpdate', () => {
    const dt = Math.min(app.ticker.elapsedMS / 1000, 0.1);
    elapsed += dt;
    petEnergy = Math.max(0, petEnergy - dt * (petting ? 0.15 : 0.65));
    petTilt *= Math.exp(-dt * 5);
    petNod *= Math.exp(-dt * 6);
    const blinkTime = elapsed - blinkAt;
    const blink = blinkTime < 0 ? 1 : Math.min(1, Math.abs(blinkTime - 0.09) / 0.09);
    if (blinkTime > 0.18) blinkAt = elapsed + 3 + Math.random() * 3;
    const baseFace = faces[face] || faces.Neutral;
    const smileFace = faces.Smile || baseFace;
    const ids = new Set([...Object.keys(baseFace), ...Object.keys(smileFace)]);
    for (const id of ids) {
      const baseVal = baseFace[id] ?? 0;
      const smileVal = smileFace[id] ?? baseVal;
      const value = baseVal + (smileVal - baseVal) * petEnergy;
      currentFace[id] = (currentFace[id] ?? core.getParameterValueById(id)) +
        (value - (currentFace[id] ?? core.getParameterValueById(id))) * (1 - Math.exp(-dt * 12));
      setParameter(id, currentFace[id]);
    }
    if (petEnergy > 0.005 || Math.abs(petTilt) > 0.005 || petNod > 0.005) {
      const addParam = (id, delta) => { if (parameters.has(id)) core.setParameterValueById(id, core.getParameterValueById(id) + delta); };
      addParam('ParamAngleX', petTilt * 10);
      addParam('ParamAngleY', -(petEnergy * 6 + petNod * 5));
      addParam('ParamAngleZ', petTilt * 12);
      addParam('ParamCheek', petEnergy * 0.6);
    }
    for (const id of ['ParamEyeLOpen', 'ParamEyeROpen']) setParameter(id, (currentFace[id] ?? 1) * blink);
    setParameter('ParamMouthOpenY', audio.mouth(dt));
  });

  // Fit the visible art, excluding unused space around the model's large canvas.
  let bounds;
  function fit() {
    if (!bounds) {
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (let i = 0; i < core.getDrawableCount(); i++) {
        if (core.getDrawableOpacity(i) < 0.05) continue;
        const vertices = internal.getDrawableVertices(i);
        for (let j = 0; j < vertices.length; j += 2) {
          const point = internal.localTransform.apply(new PIXI.Point(vertices[j], vertices[j + 1]));
          left = Math.min(left, point.x); right = Math.max(right, point.x);
          top = Math.min(top, point.y); bottom = Math.max(bottom, point.y);
        }
      }
      bounds = { left, top, width: right - left, height: bottom - top };
    }
    const w = view.clientWidth || innerWidth, h = view.clientHeight || innerHeight;
    const headroom = Math.min(80, h * 0.17);
    const scale = Math.min((w - 64) / bounds.width, (h - headroom - 8) / bounds.height);
    model.scale.set(scale);
    model.position.set((w - bounds.width * scale) / 2 - bounds.left * scale,
      h - 8 - (bounds.top + bounds.height) * scale);
  }
  fit();
  addEventListener('resize', fit);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => { app.resize(); fit(); }).observe(view);
  app.ticker.maxFPS = 30;
  app.ticker.add(() => {
    app.ticker.maxFPS = active || audio.isActive() || petting || petEnergy > 0.01 ? 30 : 15;
    model.update(Math.min(app.ticker.elapsedMS, 100));
  }, undefined, PIXI.UPDATE_PRIORITY.HIGH);
  status.hidden = true;
  status.textContent = `${character.name} ready`;
  addEventListener('pagehide', () => { audio.stop(); app.destroy(true, { children: true, texture: true, baseTexture: true }); });
} catch (error) {
  console.error('Live2D overlay:', error);
  status.replaceChildren(document.createTextNode(`Could not load character: ${error.message}`));
  const retry = document.createElement('button');
  retry.textContent = 'Retry';
  retry.onclick = () => location.reload();
  status.append(retry);
  status.hidden = false;
}
