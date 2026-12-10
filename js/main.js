import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { WAREHOUSE } from './config.js';
import { buildWarehouse } from './warehouse.js';
import { buildAntennas } from './antennas.js';

const container = document.getElementById('viewport');

// 1. Renderer & Scene
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b1120);
scene.fog = new THREE.FogExp2(0x0b1120, 0.0042);

// 2. Camera & OrbitControls
const camera = new THREE.PerspectiveCamera(48, window.innerWidth / window.innerHeight, 0.2, 300);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.maxPolarAngle = Math.PI / 2 - 0.02;
controls.minDistance = 4;
controls.maxDistance = 135;

// 3. Ánh sáng
const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.9);
scene.add(hemiLight);

const dirLight = new THREE.DirectionalLight(0xffffff, 1.35);
dirLight.position.set(18, 42, -14);
dirLight.castShadow = true;
dirLight.shadow.mapSize.set(2048, 2048);
dirLight.shadow.camera.near = 5;
dirLight.shadow.camera.far = 110;
dirLight.shadow.camera.left = -45;
dirLight.shadow.camera.right = 45;
dirLight.shadow.camera.top = 45;
dirLight.shadow.camera.bottom = -45;
dirLight.shadow.bias = -0.0005;
scene.add(dirLight);

const fillLight = new THREE.DirectionalLight(0x38bdf8, 0.45);
fillLight.position.set(60, 18, 45);
scene.add(fillLight);

// 4. Dựng nhà kho & hệ thống anten
const warehouse = buildWarehouse(scene);
const antennas = buildAntennas(scene);

// 5. Camera presets & chuyển mượt
const CAMERA_PRESETS = {
  overview: {
    pos: new THREE.Vector3(-12, 26, -14),
    target: new THREE.Vector3(WAREHOUSE.width / 2, 3.5, WAREHOUSE.depth / 2),
  },
  top: {
    pos: new THREE.Vector3(WAREHOUSE.width / 2, 68, WAREHOUSE.depth / 2 + 0.1),
    target: new THREE.Vector3(WAREHOUSE.width / 2, 0, WAREHOUSE.depth / 2),
  },
  wall: {
    pos: new THREE.Vector3(30, 11.5, 16.2),
    target: new THREE.Vector3(30, 7.8, 0.3),
  },
  aisle: {
    pos: new THREE.Vector3(29.35, 3.2, 38.5),
    target: new THREE.Vector3(29.35, 5.5, 0.3),
  },
};

let camAnim = null;

function setCameraPreset(name, instant = false) {
  const preset = CAMERA_PRESETS[name];
  if (!preset) return;
  if (instant) {
    camera.position.copy(preset.pos);
    controls.target.copy(preset.target);
    controls.update();
    camAnim = null;
    return;
  }
  camAnim = {
    startPos: camera.position.clone(),
    endPos: preset.pos.clone(),
    startTarget: controls.target.clone(),
    endTarget: preset.target.clone(),
    t: 0,
  };
}

setCameraPreset('overview', true);

// 6. Trạng thái hiển thị & UI
const state = {
  mode: 'aislebeam', // 'aislebeam' | 'ceiling' | 'both'
  showBoresight: true,
  showWalls: true,
  showCargo: true,
  showLabels: true,
};

function applyVisibility() {
  const showAB = state.mode === 'aislebeam' || state.mode === 'both';
  const showSC = state.mode === 'ceiling' || state.mode === 'both';

  antennas.aislebeamGroup.visible = showAB;
  antennas.ceilingGroup.visible = showSC;
  antennas.boresightGroup.visible = showAB && state.showBoresight;

  warehouse.wallsGroup.visible = state.showWalls;
  warehouse.cargoGroup.visible = state.showCargo;
  warehouse.labelsGroup.visible = state.showLabels;

  antennas.labelsGroup.children.forEach((lbl) => {
    if (lbl.userData.groupType === 'aislebeam') {
      lbl.visible = state.showLabels && showAB;
    } else if (lbl.userData.groupType === 'ceiling') {
      lbl.visible = state.showLabels && showSC;
    }
  });
}

applyVisibility();

// Gắn sự kiện UI
document.querySelectorAll('#modeSwitch button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#modeSwitch button').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.mode = btn.dataset.mode;
    applyVisibility();
  });
});

document.querySelectorAll('.preset-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.preset-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    setCameraPreset(btn.dataset.cam);
  });
});

document.getElementById('chkBoresight').addEventListener('change', (e) => {
  state.showBoresight = e.target.checked;
  applyVisibility();
});

document.getElementById('chkWalls').addEventListener('change', (e) => {
  state.showWalls = e.target.checked;
  applyVisibility();
});

document.getElementById('chkCargo').addEventListener('change', (e) => {
  state.showCargo = e.target.checked;
  applyVisibility();
});

document.getElementById('chkLabels').addEventListener('change', (e) => {
  state.showLabels = e.target.checked;
  applyVisibility();
});

const btnTogglePanel = document.getElementById('btnTogglePanel');
const panelBody = document.getElementById('panelBody');
btnTogglePanel.addEventListener('click', () => {
  const collapsed = panelBody.classList.toggle('collapsed');
  btnTogglePanel.textContent = collapsed ? '+' : '−';
});

// Resize
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// 7. Vòng lặp render + đếm FPS
const fpsEl = document.getElementById('fpsCounter');
let frames = 0;
let lastFpsTime = performance.now();

let lastFrameTime = performance.now();

function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min((now - lastFrameTime) / 1000, 0.1);
  lastFrameTime = now;

  if (camAnim) {
    camAnim.t = Math.min(1, camAnim.t + dt / 0.6);
    const ease = 1 - Math.pow(1 - camAnim.t, 3);
    camera.position.lerpVectors(camAnim.startPos, camAnim.endPos, ease);
    controls.target.lerpVectors(camAnim.startTarget, camAnim.endTarget, ease);
    if (camAnim.t >= 1) camAnim = null;
  }

  controls.update();
  renderer.render(scene, camera);

  frames++;
  if (now - lastFpsTime >= 500) {
    const fps = Math.round((frames * 1000) / (now - lastFpsTime));
    fpsEl.textContent = `${fps} FPS`;
    frames = 0;
    lastFpsTime = now;
  }
}

requestAnimationFrame(animate);
