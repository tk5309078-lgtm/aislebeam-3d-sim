import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { ARRAY_SPEC, MATERIALS, N_BEAMS, threeToPhys } from './config';
import { downloadProjectJson, UndoHistory } from './editor/history';
import { createScenarioProject } from './presets/scenarios';
import {
  buildCustomPatternFromEntries,
  getDisplayBeamAngleDeg,
  loadBuiltinTamPattern,
  parseSingleHfssCsvEntry,
} from './rf/pattern';
import { AgvSystem } from './scene/agvSystem';
import { AntennaVisualManager } from './scene/antennaVisuals';
import { FirebaseKpiBridge, type BridgeMode } from './iot/firebaseBridge';
import { TelemetryWatchdog, type ActiveFault, type AlertLogEntry, type EvaluatedRobot } from './iot/watchdog';
import { exportHeatmapCsv, HeatmapLayer, METRIC_DEFAULTS } from './scene/heatmapLayer';
import { WarehouseSceneManager } from './scene/warehouseScene';
import { drawPolarPatternChart, drawSinrCdfChart } from './ui/charts';
import { AiChatbotController } from './ui/chatbot';
import { CanvasVideoRecorder, showToast } from './ui/toast';
import type {
  AntennaNode,
  CustomHfssPattern,
  HeatmapMetric,
  HfssCsvEntry,
  MaterialId,
  PatternSource,
  PointInspectResult,
  ProjectState,
  RescuePolicyMode,
  SavedSnapshot,
  ScenarioId,
  SceneBoxObject,
  SimResult,
  TaperMode,
} from './types';

// 1. State
let project: ProjectState = createScenarioProject('warehouse');
const history = new UndoHistory(project);

let selectedObjIds = new Set<string>();
let selectedAntIds = new Set<string>();
let primarySelection: { type: 'object' | 'antenna'; id: string } | null = null;
let clipboardEntity: { type: 'object' | 'antenna'; data: SceneBoxObject | AntennaNode } | null = null;

let activeTool: 'select' | 'inspect' | 'measure' = 'select';
let measurePts: [number, number, number][] = [];
let snapEnabled = true;

let currentSim: SimResult | null = null;
let snapA: SavedSnapshot | null = null;
let snapB: SavedSnapshot | null = null;

let currentMetric: HeatmapMetric = 'sinr';
let minColorVal = METRIC_DEFAULTS.sinr.min;
let maxColorVal = METRIC_DEFAULTS.sinr.max;
let agvPaused = false;
let agvSpeedScale = 1.0;
let autoOrbit = false;
let followAgv = false;
let quickAbStep: 'idle' | 'runA' | 'runB' = 'idle';
const videoRecorder = new CanvasVideoRecorder();

const polarCanvas = document.getElementById('polarCanvas') as HTMLCanvasElement;
const cdfCanvas = document.getElementById('cdfCanvas') as HTMLCanvasElement;

const layers = {
  heatmap: true,
  beams: true,
  agv: true,
  boresight: true,
  walls: true,
  cargo: true,
  labels: true,
};

// 2. Three.js setup
const container = document.getElementById('viewport')!;
const renderer = new THREE.WebGLRenderer({
  antialias: true,
  preserveDrawingBuffer: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.localClippingEnabled = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b1120);
scene.fog = new THREE.FogExp2(0x0b1120, 0.0022);

const camera = new THREE.PerspectiveCamera(48, window.innerWidth / window.innerHeight, 0.3, 900);
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.enableDamping = true;
orbit.dampingFactor = 0.06;
orbit.maxPolarAngle = Math.PI / 2 - 0.02;
orbit.minDistance = 4;
orbit.maxDistance = 520;

const transform = new TransformControls(camera, renderer.domElement);
transform.setMode('translate');
transform.setTranslationSnap(0.5);
scene.add(transform.getHelper());

transform.addEventListener('dragging-changed', (ev) => {
  orbit.enabled = !ev.value;
  if (!ev.value && primarySelection) {
    syncFromGizmo();
    commitState(true);
  }
});

scene.add(new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.95));
const dirLight = new THREE.DirectionalLight(0xffffff, 1.3);
dirLight.position.set(40, 85, -30);
dirLight.castShadow = true;
dirLight.shadow.mapSize.set(2048, 2048);
dirLight.shadow.camera.left = -160;
dirLight.shadow.camera.right = 160;
dirLight.shadow.camera.top = 160;
dirLight.shadow.camera.bottom = -160;
scene.add(dirLight);
const fillLight = new THREE.DirectionalLight(0x38bdf8, 0.4);
fillLight.position.set(160, 40, 120);
scene.add(fillLight);

// 3. Scene Managers
const warehouseMgr = new WarehouseSceneManager(scene);
const antennaMgr = new AntennaVisualManager(scene);
const heatmapMgr = new HeatmapLayer(scene);
const agvMgr = new AgvSystem(scene);

// 4. Web Worker
const simWorker = new Worker(new URL('./rf/simWorker.ts', import.meta.url), { type: 'module' });
let simRunning = false;
let simQueued = false;
const simStatusEl = document.getElementById('simStatus')!;

function requestSimulation(): void {
  if (simRunning) {
    simQueued = true;
    return;
  }
  simRunning = true;
  simQueued = false;
  simStatusEl.textContent = 'Đang tính…';
  simWorker.postMessage({
    type: 'simulate',
    warehouse: project.warehouse,
    objects: project.objects,
    antennas: project.antennas,
    params: project.simParams,
  });
}

simWorker.onmessage = (ev: MessageEvent) => {
  const msg = ev.data;
  if (msg.type === 'simulate_done') {
    simRunning = false;
    currentSim = msg.result as SimResult;
    simStatusEl.textContent = `${currentSim.kpi.computeMs} ms`;
    refreshHeatmap();
    updateKpiUI(currentSim);

    // Tự động hoàn tất chuỗi So sánh nhanh A/B 1-click
    if (quickAbStep === 'runA') {
      snapA = { label: currentSim.kpi.modeLabel, result: currentSim };
      renderAbTable();
      quickAbStep = 'runB';
      setAntennaMode('aislebeam');
    } else if (quickAbStep === 'runB') {
      snapB = { label: currentSim.kpi.modeLabel, result: currentSim };
      renderAbTable();
      quickAbStep = 'idle';
      showToast('Đã hoàn tất so sánh A/B! Bấm "Bản đồ B−A" để xem độ chênh.', 'success');
    }

    drawSinrCdfChart(cdfCanvas, currentSim, snapA, snapB);
    if (simQueued) requestSimulation();
  } else if (msg.type === 'inspect_done') {
    const info = msg.result as PointInspectResult;
    heatmapMgr.showInspectRays(info);
    updateInspectUI(info);
  }
};

// 5. Dynamic Camera Presets for any scenario size
let camAnim: {
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  startTarget: THREE.Vector3;
  endTarget: THREE.Vector3;
  t: number;
} | null = null;

function getCameraPreset(name: string): { pos: THREE.Vector3; target: THREE.Vector3 } {
  const { width: W, depth: D, height: H } = project.warehouse;
  const cx = W / 2;
  const cz = D / 2;
  const span = Math.max(W, D);

  if (name === 'plan') {
    return {
      pos: new THREE.Vector3(cx, span * 1.18, cz + 0.1),
      target: new THREE.Vector3(cx, 0, cz),
    };
  }
  if (name === 'front') {
    return {
      pos: new THREE.Vector3(cx, H * 0.75, -span * 0.7),
      target: new THREE.Vector3(cx, H * 0.45, cz),
    };
  }
  if (name === 'side') {
    return {
      pos: new THREE.Vector3(-span * 0.65, H * 0.8, cz),
      target: new THREE.Vector3(cx, H * 0.45, cz),
    };
  }
  if (name === 'wall') {
    if (project.scenario === 'warehouse') {
      return { pos: new THREE.Vector3(30, 11.5, 16.2), target: new THREE.Vector3(30, 7.8, 0.3) };
    }
    return { pos: new THREE.Vector3(cx, H * 0.9, cz + D * 0.3), target: new THREE.Vector3(cx, H * 0.6, cz) };
  }
  if (name === 'aisle') {
    if (project.scenario === 'port') {
      return { pos: new THREE.Vector3(10, 16, 65.5), target: new THREE.Vector3(240, 8, 65.5) };
    }
    if (project.scenario === 'factory') {
      return { pos: new THREE.Vector3(4, 6.5, 24), target: new THREE.Vector3(90, 5.5, 24) };
    }
    return { pos: new THREE.Vector3(29.35, 3.2, 38.5), target: new THREE.Vector3(29.35, 5.5, 0.3) };
  }
  // overview
  return {
    pos: new THREE.Vector3(-W * 0.2, span * 0.46, -D * 0.35),
    target: new THREE.Vector3(cx, H * 0.3, cz),
  };
}

function setCameraPreset(name: string, instant = false): void {
  const p = getCameraPreset(name);
  if (instant) {
    camera.position.copy(p.pos);
    orbit.target.copy(p.target);
    orbit.update();
    camAnim = null;
  } else {
    camAnim = {
      startPos: camera.position.clone(),
      endPos: p.pos.clone(),
      startTarget: orbit.target.clone(),
      endTarget: p.target.clone(),
      t: 0,
    };
  }
}

// 6. Sync Scene & Gizmo
function snapVal(v: number): number {
  return snapEnabled ? Math.round(v * 2) / 2 : Number(v.toFixed(2));
}

function attachGizmo(): void {
  transform.detach();
  if (!primarySelection || activeTool !== 'select') return;
  if (primarySelection.type === 'object') {
    const h = warehouseMgr.objectHandles.get(primarySelection.id);
    if (h) transform.attach(h);
  } else {
    const h = antennaMgr.handles.get(primarySelection.id);
    if (h) transform.attach(h.group);
  }
}

function syncFromGizmo(): void {
  if (!primarySelection) return;
  if (primarySelection.type === 'object') {
    const obj = project.objects.find((o) => o.id === primarySelection!.id);
    const h = warehouseMgr.objectHandles.get(primarySelection.id);
    if (obj && h) {
      const [px, py, pz] = threeToPhys(h.position.x, h.position.y, h.position.z);
      const dx = snapVal(px) - obj.x;
      const dy = snapVal(py) - obj.y;
      for (const id of selectedObjIds) {
        const o = project.objects.find((x) => x.id === id);
        if (o) {
          o.x = Math.max(0.5, Math.min(project.warehouse.width - 0.5, Number((o.x + dx).toFixed(2))));
          o.y = Math.max(0.5, Math.min(project.warehouse.depth - 0.5, Number((o.y + dy).toFixed(2))));
        }
      }
      obj.z = Math.max(0, snapVal(pz - obj.height / 2));
    }
  } else {
    const ant = project.antennas.find((a) => a.id === primarySelection!.id);
    const h = antennaMgr.handles.get(primarySelection.id);
    if (ant && h) {
      const [px, py, pz] = threeToPhys(h.group.position.x, h.group.position.y, h.group.position.z);
      ant.x = snapVal(Math.max(0.2, Math.min(project.warehouse.width - 0.2, px)));
      ant.y = snapVal(Math.max(0.2, Math.min(project.warehouse.depth - 0.2, py)));
      ant.z = snapVal(Math.max(1.0, Math.min(project.warehouse.height + 5, pz)));
    }
  }
}

function rebuildScene(runSim = false): void {
  const { width, depth, height, outdoor } = project.warehouse;
  scene.fog = new THREE.FogExp2(0x0b1120, outdoor ? 0.0009 : 0.0032);

  warehouseMgr.rebuildEnvironment(project.scenario, width, depth, height, outdoor);
  warehouseMgr.setShowCargo(layers.cargo);
  warehouseMgr.wallsGroup.visible = layers.walls;
  warehouseMgr.labelsGroup.visible = layers.labels;
  warehouseMgr.rebuildObjects(project.objects, selectedObjIds);

  antennaMgr.setOptions({
    showBeams: layers.beams,
    showBoresight: layers.boresight,
    showLabels: layers.labels,
    taperMode: project.simParams.taperMode,
    outdoor,
    roofHeight: height,
    customPattern: project.simParams.useCustomPattern ? project.simParams.customPattern : null,
    rescueMode: project.simParams.rescueMode,
  });
  antennaMgr.rebuild(project.antennas, selectedAntIds);

  agvMgr.setVisible(layers.agv);
  heatmapMgr.setVisible(layers.heatmap);
  attachGizmo();
  renderPropertyInspector();
  updateScenarioChrome();

  if (runSim) requestSimulation();
}

function commitState(runSim = true): void {
  history.push(project);
  rebuildScene(runSim);
}

const rescueCardEl = document.getElementById('rescueCard')!;
const patternNoticeEl = document.getElementById('patternNoticeBadge')!;

function isUsingRealTamPattern(): boolean {
  return (
    project.simParams.useCustomPattern &&
    project.simParams.patternSource !== 'uniform' &&
    project.simParams.patternSource !== 'taperB'
  );
}

function updatePatternNotice(): void {
  const src = project.simParams.patternSource;
  if (src === 'tam_sau_il') {
    patternNoticeEl.className = 'pattern-notice';
    patternNoticeEl.innerHTML =
      '⚠ Pattern tạm <b>TAM-g2-v4e (sau-IL)</b> · đã gồm IL Butler + 2,7 dB ngoài Butler · elevation chưa phải pattern thật';
  } else if (src === 'tam_truoc_il') {
    patternNoticeEl.className = 'pattern-notice';
    patternNoticeEl.innerHTML =
      '⚠ Pattern tạm <b>TAM-g2-v4e (trước-IL)</b> · cộng 6,0 dB hao tổng ước tính (Butler ~3,3 + ngoài 2,7 dB) · elevation chưa phải pattern thật';
  } else if (src === 'custom_csv') {
    patternNoticeEl.className = 'pattern-notice';
    patternNoticeEl.innerHTML =
      '📡 Đang dùng <b>CSV HFSS tự chọn</b> (bước 1°/5°) · elevation chưa phải pattern thật';
  } else {
    patternNoticeEl.className = 'pattern-notice theory';
    patternNoticeEl.innerHTML =
      `ℹ Pattern <b>lý thuyết 7 beam B (${src === 'taperB' ? 'Taper B' : 'Đều'})</b> · hao mạch ${project.simParams.circuitLossDb.toFixed(1)} dB`;
  }
}

function syncRescueControlsUI(): void {
  const cfg = agvMgr.rescueEngine.getConfig();
  (document.getElementById('selRescuePolicy') as HTMLSelectElement).value = cfg.policy;
  (document.getElementById('inpAlertDelay') as HTMLInputElement).value = String(cfg.alertDelayS);
  (document.getElementById('inpPosAge') as HTMLInputElement).value = String(cfg.maxPosAgeS);
  const btnLost = document.getElementById('btnTrackerLost')!;
  btnLost.classList.toggle('active', cfg.trackerLost);
  btnLost.textContent = cfg.trackerLost
    ? '⚠ Mất tracker (>5s): BẬT (đã nhả beam)'
    : '⚠ Mất tracker (>5s): TẮT';
  document.querySelectorAll('[data-rack-pen]').forEach((b) => {
    const pen = Number((b as HTMLElement).dataset.rackPen);
    b.classList.toggle('accent-mini', Math.abs(project.simParams.rackPenetrationDb - pen) < 0.1);
  });
  (document.getElementById('inpRackPen') as HTMLInputElement).value = String(project.simParams.rackPenetrationDb);
}

function updateScenarioChrome(): void {
  const { width, depth, height } = project.warehouse;
  const sub =
    project.scenario === 'warehouse'
      ? `Nhà kho ${width}×${depth}×${height} m · 30 AGV`
      : project.scenario === 'rescue'
        ? `Kho cứu sóng ${width}×${depth}×${height} m · 3 cell + 3 AB nghỉ`
        : project.scenario === 'factory'
          ? `Phân xưởng ${width}×${depth}×${height} m · 20 AMR`
          : `Cảng ${width}×${depth} m (ngoài trời) · 20 Xe`;
  document.getElementById('brandSub')!.textContent = sub;
  document.getElementById('btnBaselineMode')!.textContent =
    project.scenario === 'port' ? 'Macro (1)' : 'Cell trần';
  document.getElementById('lblVehTitle')!.textContent =
    project.scenario === 'port'
      ? '20 Xe đầu kéo & Beam Steering'
      : project.scenario === 'factory'
        ? '20 AMR & Beam Steering'
        : project.scenario === 'rescue'
          ? '30 AGV & Cứu sóng MCU'
          : '30 AGV & Beam Steering';
  document.getElementById('lblKpiVeh')!.textContent =
    project.scenario === 'port'
      ? 'Tput 5% (20 Xe)'
      : project.scenario === 'factory'
        ? 'Tput 5% (20 AMR)'
        : 'Tput 5% (30 AGV)';

  rescueCardEl.classList.toggle('hidden', project.scenario !== 'rescue');
  syncRescueControlsUI();
  updatePatternNotice();

  const selTaperEl = document.getElementById('selTaper') as HTMLSelectElement;
  selTaperEl.value = project.simParams.patternSource;

  document.querySelectorAll('#scenarioSwitch button').forEach((b) => {
    b.classList.toggle('active', (b as HTMLElement).dataset.scenario === project.scenario);
  });
  document.querySelectorAll('#modeSwitch button').forEach((b) => {
    b.classList.toggle('active', (b as HTMLElement).dataset.mode === project.activeAntennaMode);
  });

  const gridSel = document.getElementById('selGridStep') as HTMLSelectElement;
  gridSel.value = String(project.simParams.gridStepM);
}

const builtinTamCache: Partial<
  Record<'sau-IL' | 'truoc-IL', { entries: HfssCsvEntry[]; pattern: CustomHfssPattern }>
> = {};

async function applyPatternSource(src: PatternSource, runSim = true): Promise<void> {
  project.simParams.patternSource = src;
  if (src === 'tam_sau_il' || src === 'tam_truoc_il') {
    const variant = src === 'tam_sau_il' ? 'sau-IL' : 'truoc-IL';
    project.simParams.circuitLossDb =
      variant === 'sau-IL' ? ARRAY_SPEC.externalLossOutsideButlerDb : ARRAY_SPEC.lossBeforeButlerDb;
    try {
      let data = builtinTamCache[variant];
      if (!data) {
        data = await loadBuiltinTamPattern(variant);
        builtinTamCache[variant] = data;
      }
      hfssEntries = data.entries.slice();
      project.simParams.customPattern = data.pattern;
      project.simParams.useCustomPattern = true;
      renderHfssList();
    } catch (err) {
      showToast(`Không nạp được TAM-g2-v4e (${variant}): ${(err as Error).message}. Dùng lý thuyết 7B.`, 'warn');
      project.simParams.patternSource = 'taperB';
      project.simParams.useCustomPattern = false;
      project.simParams.taperMode = 'taperB';
      project.simParams.circuitLossDb = ARRAY_SPEC.circuitLossTaperBDb;
    }
  } else if (src === 'custom_csv') {
    if (!project.simParams.customPattern) {
      showToast('Chưa nạp CSV HFSS. Hãy bấm nút "📡 HFSS" để tải 1–7 file CSV.', 'warn');
      selTaper.value = project.simParams.taperMode;
      return;
    }
    project.simParams.useCustomPattern = true;
  } else {
    project.simParams.useCustomPattern = false;
    project.simParams.taperMode = src as TaperMode;
    project.simParams.circuitLossDb =
      src === 'taperB' ? ARRAY_SPEC.circuitLossTaperBDb : ARRAY_SPEC.circuitLossUniformDb;
  }
  updatePatternNotice();
  selTaper.value = project.simParams.patternSource;
  if (runSim) commitState(true);
  else rebuildScene(false);
}

function switchScenario(sc: ScenarioId): void {
  const prevSrc = project.simParams.patternSource;
  const prevCustom = project.simParams.customPattern;
  const prevUseCustom = project.simParams.useCustomPattern;
  const prevLoss = project.simParams.circuitLossDb;
  const prevTaper = project.simParams.taperMode;

  project = createScenarioProject(sc);
  // Giữ lại pattern đang chọn (mặc định TAM-g2-v4e sau-IL) khi chuyển kịch bản
  project.simParams.patternSource = prevSrc;
  project.simParams.customPattern = prevCustom ?? builtinTamCache['sau-IL']?.pattern ?? null;
  project.simParams.useCustomPattern = prevCustom ? prevUseCustom : project.simParams.customPattern !== null;
  project.simParams.taperMode = prevTaper;
  if (prevCustom || prevSrc === 'taperB' || prevSrc === 'uniform') {
    project.simParams.circuitLossDb = prevLoss;
  }

  history.reset(project);
  selectedObjIds.clear();
  selectedAntIds.clear();
  primarySelection = null;
  snapA = null;
  snapB = null;
  renderAbTable();
  measurePts = [];
  warehouseMgr.showMeasure(null, null);
  heatmapMgr.showInspectRays(null);
  agvMgr.configure(sc, project.simParams.vehicleCount, project.simParams.ueHeightM);
  if (sc === 'rescue') {
    agvMgr.rescueEngine.reset();
    setMetric('sinr_base');
  } else if (currentMetric === 'sinr_base' || currentMetric === 'sinr_rescue') {
    setMetric('sinr');
  }

  const rngCut = document.getElementById('rngCutZ') as HTMLInputElement;
  rngCut.max = String(project.warehouse.height + 5);
  rngCut.value = rngCut.max;
  warehouseMgr.setCutHeight(100);
  document.getElementById('lblCutZ')!.textContent = 'Tắt';

  const needsBootTam = !project.simParams.customPattern && (prevSrc === 'tam_sau_il' || prevSrc === 'tam_truoc_il');
  rebuildScene(!needsBootTam);
  setCameraPreset('overview', true);
  if (needsBootTam) {
    void applyPatternSource(prevSrc, true);
  }
}

// 7. Pointer interaction (Select / Multi-select / Inspect / Measure)
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let downPos = { x: 0, y: 0 };

renderer.domElement.addEventListener('pointerdown', (e) => {
  downPos = { x: e.clientX, y: e.clientY };
});

renderer.domElement.addEventListener('pointerup', (e) => {
  if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 5) return;
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);

  // Measure distance tool
  if (activeTool === 'measure') {
    const hits = raycaster.intersectObject(warehouseMgr.floorMesh);
    if (hits.length > 0) {
      const [px, py] = threeToPhys(hits[0].point.x, hits[0].point.y, hits[0].point.z);
      if (measurePts.length >= 2) measurePts = [];
      measurePts.push([snapVal(px), snapVal(py), 0]);
      warehouseMgr.showMeasure(measurePts[0] ?? null, measurePts[1] ?? null);
    }
    return;
  }

  // Inspect ray tool (or Shift+Click)
  if (activeTool === 'inspect' || e.shiftKey) {
    const hits = raycaster.intersectObject(warehouseMgr.floorMesh);
    if (hits.length > 0) {
      const [px, py] = threeToPhys(hits[0].point.x, hits[0].point.y, hits[0].point.z);
      simWorker.postMessage({
        type: 'inspect',
        x: px,
        y: py,
        warehouse: project.warehouse,
        objects: project.objects,
        antennas: project.antennas,
        params: project.simParams,
      });
    }
    return;
  }

  // Select / Multi-select (Ctrl+Click)
  const hits = raycaster.intersectObjects([antennaMgr.root, warehouseMgr.objectsGroup], true);
  let found: { type: 'object' | 'antenna'; id: string } | null = null;
  for (const h of hits) {
    let cur: THREE.Object3D | null = h.object;
    while (cur) {
      if (cur.userData?.entityType && cur.userData?.entityId) {
        found = { type: cur.userData.entityType, id: cur.userData.entityId };
        break;
      }
      cur = cur.parent;
    }
    if (found) break;
  }

  if (!e.ctrlKey && !e.metaKey) {
    selectedObjIds.clear();
    selectedAntIds.clear();
  }
  if (found) {
    if (found.type === 'object') {
      if (selectedObjIds.has(found.id) && (e.ctrlKey || e.metaKey)) selectedObjIds.delete(found.id);
      else selectedObjIds.add(found.id);
    } else {
      if (selectedAntIds.has(found.id) && (e.ctrlKey || e.metaKey)) selectedAntIds.delete(found.id);
      else selectedAntIds.add(found.id);
    }
    primarySelection = found;
  } else if (!e.ctrlKey && !e.metaKey) {
    primarySelection = null;
  }
  rebuildScene(false);
});

// 8. Property Inspector
const propEl = document.getElementById('propContent')!;
const selCountEl = document.getElementById('selCountBadge')!;

function renderPropertyInspector(): void {
  const totalSel = selectedObjIds.size + selectedAntIds.size;
  selCountEl.textContent = `${totalSel} chọn`;

  if (!primarySelection || totalSel === 0) {
    propEl.innerHTML =
      '<p class="hint">Click kệ/máy/container hoặc anten để chỉnh thuộc tính. Giữ <b>Ctrl+Click</b> để chọn nhiều.</p>';
    return;
  }

  if (primarySelection.type === 'object') {
    const obj = project.objects.find((o) => o.id === primarySelection!.id);
    if (!obj) return;
    const matOptions = Object.values(MATERIALS)
      .map((m) => `<option value="${m.id}" ${m.id === obj.material ? 'selected' : ''}>${m.name}</option>`)
      .join('');

    propEl.innerHTML = `
      <div class="prop-grid">
        <div class="prop-field full"><label>Tên</label><input id="pName" value="${obj.name}" /></div>
        <div class="prop-field"><label>X (m)</label><input id="pX" type="number" step="0.5" value="${obj.x}" /></div>
        <div class="prop-field"><label>Y (m)</label><input id="pY" type="number" step="0.5" value="${obj.y}" /></div>
        <div class="prop-field"><label>Rộng X</label><input id="pW" type="number" step="0.2" value="${obj.width}" /></div>
        <div class="prop-field"><label>Dài Y</label><input id="pD" type="number" step="0.5" value="${obj.depth}" /></div>
        <div class="prop-field"><label>Cao Z</label><input id="pH" type="number" step="0.5" value="${obj.height}" /></div>
        <div class="prop-field"><label>Xoay (°)</label><input id="pRot" type="number" step="15" value="${obj.rotZDeg}" /></div>
        <div class="prop-field full"><label>Vật liệu</label><select id="pMat">${matOptions}</select></div>
        <div class="prop-field"><label>Xuyên (dB)</label><input id="pPen" type="number" step="1" value="${obj.penetrationDb}" /></div>
        <div class="prop-field"><label>Phản xạ</label><input id="pRef" type="number" step="1" value="${obj.reflectionDb}" /></div>
      </div>
    `;
    const bind = (id: string, fn: (val: string) => void) => {
      document.getElementById(id)?.addEventListener('change', (e) => {
        fn((e.target as HTMLInputElement | HTMLSelectElement).value);
        commitState(true);
      });
    };
    bind('pName', (v) => (obj.name = v));
    bind('pX', (v) => (obj.x = Number(v)));
    bind('pY', (v) => (obj.y = Number(v)));
    bind('pW', (v) => (obj.width = Math.max(0.2, Number(v))));
    bind('pD', (v) => (obj.depth = Math.max(0.2, Number(v))));
    bind('pH', (v) => (obj.height = Math.max(0.5, Number(v))));
    bind('pRot', (v) => (obj.rotZDeg = Number(v)));
    bind('pMat', (v) => {
      const m = MATERIALS[v as MaterialId];
      if (m) {
        obj.material = m.id;
        obj.penetrationDb = m.penetrationDb;
        obj.reflectionDb = m.reflectionDb;
      }
    });
    bind('pPen', (v) => (obj.penetrationDb = Number(v)));
    bind('pRef', (v) => (obj.reflectionDb = Number(v)));
  } else {
    const ant = project.antennas.find((a) => a.id === primarySelection!.id);
    if (!ant) return;
    const beamOpts =
      ant.type === 'aislebeam'
        ? `<option value="-1" ${ant.activeBeam === -1 ? 'selected' : ''}>Tự động theo slot</option>` +
          Array.from({ length: N_BEAMS }, (_, i) => {
            const deg = getDisplayBeamAngleDeg(i, isUsingRealTamPattern());
            const port = ARRAY_SPEC.butlerPorts[i] ?? '';
            return `<option value="${i}" ${ant.activeBeam === i ? 'selected' : ''}>Beam ${i + 1} · ${port} (${deg > 0 ? '+' : ''}${deg.toFixed(0)}°)</option>`;
          }).join('')
        : `<option value="0">${ant.type === 'macro' ? 'Macro Sector 120°' : 'Omni trần (g_ceil)'}</option>`;

    propEl.innerHTML = `
      <div class="prop-grid">
        <div class="prop-field full"><label>Anten</label><input id="aName" value="${ant.name}" /></div>
        <div class="prop-field"><label>X (m)</label><input id="aX" type="number" step="0.5" value="${ant.x}" /></div>
        <div class="prop-field"><label>Y (m)</label><input id="aY" type="number" step="0.5" value="${ant.y}" /></div>
        <div class="prop-field"><label>Cao Z</label><input id="aZ" type="number" step="0.5" value="${ant.z}" /></div>
        <div class="prop-field"><label>P_T (dBm)</label><input id="aPt" type="number" step="1" value="${ant.txPowerDbm}" /></div>
        <div class="prop-field"><label>Azimuth°</label><input id="aAz" type="number" step="5" value="${ant.azimuthDeg}" /></div>
        <div class="prop-field"><label>Tilt°</label><input id="aTilt" type="number" step="1" value="${ant.downtiltDeg}" /></div>
        <div class="prop-field full"><label>Beam đang bật</label><select id="aBeam">${beamOpts}</select></div>
      </div>
    `;
    const bind = (id: string, fn: (val: string) => void, resim = true) => {
      document.getElementById(id)?.addEventListener('change', (e) => {
        fn((e.target as HTMLInputElement | HTMLSelectElement).value);
        commitState(resim);
      });
    };
    bind('aName', (v) => (ant.name = v), false);
    bind('aX', (v) => (ant.x = Number(v)));
    bind('aY', (v) => (ant.y = Number(v)));
    bind('aZ', (v) => (ant.z = Number(v)));
    bind('aPt', (v) => (ant.txPowerDbm = Number(v)));
    bind('aAz', (v) => (ant.azimuthDeg = Number(v)));
    bind('aTilt', (v) => (ant.downtiltDeg = Number(v)));
    bind('aBeam', (v) => (ant.activeBeam = Number(v)), false);
  }
}

// 9. KPI, A/B Compare & Inspect UI
function updateKpiUI(res: SimResult): void {
  const { kpi } = res;
  document.getElementById('kpiMode')!.textContent = kpi.modeLabel;
  const covEl = document.getElementById('kpiCov10')!;
  covEl.textContent = `${kpi.covSinr10Pct.toFixed(1)}%`;
  covEl.className = `kpi-val ${kpi.covSinr10Pct >= 88 ? 'good' : kpi.covSinr10Pct >= 75 ? 'warn' : 'bad'}`;

  const p5El = document.getElementById('kpiSinrP5')!;
  p5El.textContent = `${kpi.sinrP5Db.toFixed(1)} dB`;
  p5El.className = `kpi-val ${kpi.sinrP5Db >= 5 ? 'good' : kpi.sinrP5Db >= 0.5 ? 'warn' : 'bad'}`;

  document.getElementById('kpiSinrMed')!.textContent = `${kpi.sinrMedDb.toFixed(1)} dB`;

  const agvEl = document.getElementById('kpiAgvTput')!;
  agvEl.textContent = `${kpi.tputP5Agv30Mbps.toFixed(1)} Mbps`;
  agvEl.className = `kpi-val ${kpi.tputP5Agv30Mbps >= 5 ? 'good' : 'bad'}`;

  document.getElementById('kpiFoot')!.textContent =
    `Đạt ≥ 5 Mbps: ${kpi.agv30PctGe5Mbps.toFixed(1)}% · Lưới ${res.step} m (${res.nx}×${res.ny}) · ${kpi.computeMs} ms`;
}

function renderAbTable(): void {
  const el = document.getElementById('abTable')!;
  if (!snapA && !snapB) {
    el.innerHTML =
      '<span class="hint">Chạy 1 phương án (VD Cell trần/Macro) → <b>Lưu A</b>; đổi sang AisleBeam → <b>Lưu B</b> để so sánh.</span>';
    return;
  }
  const fmt = (v: number | undefined, unit: string) => (v === undefined ? '—' : `${v.toFixed(1)}${unit}`);
  const deltaCell = (a: number | undefined, b: number | undefined, unit: string) => {
    if (a === undefined || b === undefined) return '—';
    const d = b - a;
    const cls = d >= 0 ? 'delta-pos' : 'delta-neg';
    return `<span class="${cls}">${d >= 0 ? '+' : ''}${d.toFixed(1)}${unit}</span>`;
  };
  const ka = snapA?.result.kpi;
  const kb = snapB?.result.kpi;
  el.innerHTML = `
    <table>
      <thead><tr><th>KPI</th><th>A</th><th>B</th><th>B − A</th></tr></thead>
      <tbody>
        <tr><td>Phủ &gt;10dB</td><td>${fmt(ka?.covSinr10Pct, '%')}</td><td>${fmt(kb?.covSinr10Pct, '%')}</td><td>${deltaCell(ka?.covSinr10Pct, kb?.covSinr10Pct, '%')}</td></tr>
        <tr><td>SINR 5%</td><td>${fmt(ka?.sinrP5Db, ' dB')}</td><td>${fmt(kb?.sinrP5Db, ' dB')}</td><td>${deltaCell(ka?.sinrP5Db, kb?.sinrP5Db, ' dB')}</td></tr>
        <tr><td>Tput 5%</td><td>${fmt(ka?.tputP5Agv30Mbps, '')}</td><td>${fmt(kb?.tputP5Agv30Mbps, '')}</td><td>${deltaCell(ka?.tputP5Agv30Mbps, kb?.tputP5Agv30Mbps, '')}</td></tr>
      </tbody>
    </table>
    <div class="kpi-foot">A: ${snapA?.label ?? '—'} · B: ${snapB?.label ?? '—'}</div>
  `;
}

function updateInspectUI(info: PointInspectResult): void {
  const box = document.getElementById('inspectBox')!;
  const rayRows = info.rays
    .slice(0, 4)
    .map(
      (r, idx) =>
        `<div class="mono">#${idx + 1} ${r.nodeId} B${r.beamIdx + 1}: <b>${r.rxPowerDbm.toFixed(1)} dBm</b> (xuyên ${r.nPen}, dội ${r.nRackRef + r.nFloorRef})</div>`
    )
    .join('');

  box.innerHTML = `
    <div class="inspect-grid">
      <div>Điểm: <b class="mono">(${info.x.toFixed(1)}, ${info.y.toFixed(1)})</b></div>
      <div>Nút: <b>${info.servingNodeId}</b> (B${info.servingBeamIdx + 1})</div>
      <div>RSRP: <b class="mono">${info.rsrpDbm.toFixed(1)} dBm</b></div>
      <div>SINR: <b class="mono">${info.sinrDb.toFixed(1)} dB</b></div>
      <div>Tput: <b class="mono">${info.throughputMbps.toFixed(1)} Mbps</b></div>
      <div>Tia: <b>${info.rays.length}</b></div>
    </div>
    <div style="border-top:1px solid rgba(148,163,184,0.2);padding-top:3px">${rayRows}</div>
  `;
}

// 10. Event Wiring
document.querySelectorAll('#scenarioSwitch button').forEach((btn) => {
  btn.addEventListener('click', () => {
    switchScenario((btn as HTMLElement).dataset.scenario as ScenarioId);
  });
});

function setAntennaMode(mode: 'aislebeam' | 'baseline' | 'both'): void {
  project.activeAntennaMode = mode;
  for (const a of project.antennas) {
    const isBase = a.type === 'ceiling' || a.type === 'macro';
    a.enabled =
      mode === 'both' || (mode === 'aislebeam' && a.type === 'aislebeam') || (mode === 'baseline' && isBase);
  }
  commitState(true);
}

document.querySelectorAll('#modeSwitch button').forEach((btn) => {
  btn.addEventListener('click', () => {
    setAntennaMode((btn as HTMLElement).dataset.mode as 'aislebeam' | 'baseline' | 'both');
  });
});

document.getElementById('btnRunSim')!.addEventListener('click', () => requestSimulation());

const selTaper = document.getElementById('selTaper') as HTMLSelectElement;
selTaper.addEventListener('change', () => {
  void applyPatternSource(selTaper.value as PatternSource, true);
});

const fileHfss = document.getElementById('fileHfssCsv') as HTMLInputElement;
const hfssModal = document.getElementById('hfssModal')!;
const hfssListEl = document.getElementById('hfssList')!;
const hfssSummaryEl = document.getElementById('hfssSummary')!;
let hfssEntries: HfssCsvEntry[] = [];

function renderHfssList(): void {
  const validCount = hfssEntries.filter((e) => e.valid).length;
  const errCount = hfssEntries.length - validCount;
  hfssSummaryEl.textContent = `${validCount} file hợp lệ (tối đa ${N_BEAMS} beam) · ${errCount} file lỗi`;

  const opt = selTaper.querySelector('option[value="custom_csv"]');
  if (opt) {
    opt.textContent =
      validCount === 0
        ? 'CSV HFSS tự chọn (chưa nạp)'
        : validCount === 1
          ? 'CSV HFSS (1 file xoay 7 beam)'
          : `CSV HFSS (${Math.min(N_BEAMS, validCount)}/${N_BEAMS} beam)`;
  }

  if (hfssEntries.length === 0) {
    hfssListEl.innerHTML =
      `<p class="hint">Chưa có file CSV nào. Bấm <b>+ Chọn file CSV</b> để tải 1 file đơn hoặc nhóm tối đa ${N_BEAMS} file beam từ HFSS.</p>`;
    return;
  }

  let beamNum = 0;
  hfssListEl.innerHTML = hfssEntries
    .map((e) => {
      if (e.valid) {
        beamNum++;
        const port = ARRAY_SPEC.butlerPorts[beamNum - 1] ?? '';
        const tag = beamNum <= N_BEAMS ? `B${beamNum - 1} (${port})` : `Dư (>${N_BEAMS})`;
        return `
          <div class="hfss-row">
            <div class="hfss-info">
              <div class="hfss-name"><span class="beam-badge">${tag}</span>${e.name}</div>
              <div class="hfss-meta mono">Peak: ${e.peakGainDb.toFixed(1)} dBi · ${e.sampleCount} điểm góc (bước ${e.azStepDeg}°)</div>
            </div>
            <button class="tool-btn danger" data-del-hfss="${e.id}" title="Xoá file này">✕</button>
          </div>
        `;
      }
      return `
        <div class="hfss-row invalid">
          <div class="hfss-info">
            <div class="hfss-name"><span class="beam-badge err">Lỗi</span>${e.name}</div>
            <div class="hfss-err">${e.error ?? 'Định dạng không hợp lệ'}</div>
          </div>
          <button class="tool-btn danger" data-del-hfss="${e.id}" title="Xoá file lỗi">✕</button>
        </div>
      `;
    })
    .join('');

  hfssListEl.querySelectorAll('[data-del-hfss]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = (btn as HTMLElement).dataset.delHfss!;
      hfssEntries = hfssEntries.filter((x) => x.id !== id);
      syncHfssToProject(false);
      renderHfssList();
    });
  });
}

function syncHfssToProject(runSim: boolean): void {
  const pat = buildCustomPatternFromEntries(hfssEntries);
  project.simParams.customPattern = pat;
  if (!pat) {
    project.simParams.useCustomPattern = false;
    project.simParams.patternSource = project.simParams.taperMode;
    selTaper.value = project.simParams.taperMode;
    updatePatternNotice();
  }
  if (runSim) commitState(true);
}

document.getElementById('btnLoadHfss')!.addEventListener('click', () => {
  renderHfssList();
  hfssModal.classList.remove('hidden');
});
document.getElementById('btnCloseHfss')!.addEventListener('click', () => {
  hfssModal.classList.add('hidden');
});
document.getElementById('btnPickHfssFiles')!.addEventListener('click', () => fileHfss.click());

document.getElementById('btnClearHfssErrors')!.addEventListener('click', () => {
  hfssEntries = hfssEntries.filter((e) => e.valid);
  renderHfssList();
});

document.getElementById('btnClearHfssAll')!.addEventListener('click', () => {
  hfssEntries = [];
  syncHfssToProject(true);
  renderHfssList();
});

document.getElementById('btnApplyHfss')!.addEventListener('click', () => {
  const pat = buildCustomPatternFromEntries(hfssEntries);
  if (!pat) {
    alert('Chưa có file CSV hợp lệ nào. Hãy xoá file lỗi và tải lại file CSV pattern từ HFSS.');
    return;
  }
  project.simParams.customPattern = pat;
  project.simParams.useCustomPattern = true;
  project.simParams.patternSource = 'custom_csv';
  selTaper.value = 'custom_csv';
  updatePatternNotice();
  hfssModal.classList.add('hidden');
  commitState(true);
});

fileHfss.addEventListener('change', async () => {
  const files = Array.from(fileHfss.files ?? []);
  if (!files.length) return;
  // Sắp xếp tự nhiên theo tên (beam1, beam2, ..., beam8)
  files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  for (const f of files) {
    const text = await f.text();
    hfssEntries.push(parseSingleHfssCsvEntry(text, f.name));
  }
  renderHfssList();
  fileHfss.value = '';
});

function setTool(t: 'select' | 'inspect' | 'measure'): void {
  activeTool = t;
  document.getElementById('toolSelect')!.classList.toggle('active', t === 'select');
  document.getElementById('toolInspect')!.classList.toggle('active', t === 'inspect');
  document.getElementById('toolMeasure')!.classList.toggle('active', t === 'measure');
  if (t !== 'measure') {
    measurePts = [];
    warehouseMgr.showMeasure(null, null);
  }
  attachGizmo();
}

document.getElementById('toolSelect')!.addEventListener('click', () => setTool('select'));
document.getElementById('toolInspect')!.addEventListener('click', () => setTool('inspect'));
document.getElementById('toolMeasure')!.addEventListener('click', () => setTool('measure'));

// Object library dropdown
const selAddObj = document.getElementById('selAddObj') as HTMLSelectElement;
selAddObj.addEventListener('change', () => {
  const kind = selAddObj.value;
  selAddObj.value = '';
  if (!kind) return;
  const cx = snapVal(project.warehouse.width / 2);
  const cy = snapVal(project.warehouse.depth / 2);

  if (kind === 'aislebeam' || kind === 'ceiling') {
    const id = `${kind === 'aislebeam' ? 'AB' : 'SC'}-${project.antennas.length + 1}`;
    project.antennas.push({
      id,
      name: `${kind === 'aislebeam' ? 'AisleBeam' : 'Small Cell'} ${project.antennas.length + 1}`,
      type: kind,
      enabled: true,
      x: cx,
      y: kind === 'aislebeam' ? 0.5 : cy,
      z: Math.min(project.warehouse.height - 0.5, 9.5),
      azimuthDeg: 90,
      downtiltDeg: kind === 'aislebeam' ? 25 : 90,
      txPowerDbm: 20,
      activeBeam: kind === 'aislebeam' ? -1 : 0,
    });
    selectedObjIds.clear();
    selectedAntIds = new Set([id]);
    primarySelection = { type: 'antenna', id };
  } else {
    const id = `${kind}-${Date.now().toString(36)}`;
    const presets: Record<string, Partial<SceneBoxObject>> = {
      rack: { name: 'Kệ mới', kind: 'rack', width: 1.2, depth: 12, height: 8, material: 'rack', penetrationDb: 12, reflectionDb: 6 },
      machine: { name: 'Máy CNC', kind: 'machine', width: 3, depth: 2, height: 2.5, material: 'steel', penetrationDb: 32, reflectionDb: 4 },
      container: { name: 'Container 40ft', kind: 'container', width: 12.2, depth: 2.44, height: 2.59, material: 'steel', penetrationDb: 35, reflectionDb: 4 },
      column: { name: 'Cột thép', kind: 'column', width: 0.5, depth: 0.5, height: project.warehouse.height, material: 'steel', penetrationDb: 35, reflectionDb: 3 },
      wall: { name: 'Tường bê tông', kind: 'wall', width: 12, depth: 0.3, height: 6, material: 'concrete', penetrationDb: 18, reflectionDb: 8 },
    };
    const base = presets[kind] ?? presets.rack;
    project.objects.push({
      id,
      name: base.name!,
      kind: base.kind!,
      x: cx,
      y: cy,
      z: 0,
      width: base.width!,
      depth: base.depth!,
      height: base.height!,
      rotZDeg: 0,
      material: base.material!,
      penetrationDb: base.penetrationDb!,
      reflectionDb: base.reflectionDb!,
    });
    selectedAntIds.clear();
    selectedObjIds = new Set([id]);
    primarySelection = { type: 'object', id };
  }
  commitState(true);
});

function rotateSelected(): void {
  if (!primarySelection) return;
  for (const id of selectedObjIds) {
    const o = project.objects.find((x) => x.id === id);
    if (o) o.rotZDeg = (o.rotZDeg + 90) % 360;
  }
  for (const id of selectedAntIds) {
    const a = project.antennas.find((x) => x.id === id);
    if (a) a.azimuthDeg = (a.azimuthDeg + 90) % 360;
  }
  commitState(true);
}

function duplicateSelected(): void {
  if (!primarySelection) return;
  if (primarySelection.type === 'object') {
    const o = project.objects.find((x) => x.id === primarySelection!.id);
    if (!o) return;
    const copy: SceneBoxObject = { ...o, id: `obj-${Date.now().toString(36)}`, name: `${o.name} (copy)`, x: o.x + 4.5 };
    project.objects.push(copy);
    selectedObjIds = new Set([copy.id]);
    primarySelection = { type: 'object', id: copy.id };
  } else {
    const a = project.antennas.find((x) => x.id === primarySelection!.id);
    if (!a) return;
    const copy: AntennaNode = { ...a, id: `${a.id}-c`, name: `${a.name} (copy)`, x: a.x + 6 };
    project.antennas.push(copy);
    selectedAntIds = new Set([copy.id]);
    primarySelection = { type: 'antenna', id: copy.id };
  }
  commitState(true);
}

function arraySelected(): void {
  if (!primarySelection) {
    alert('Hãy chọn 1 đối tượng hoặc anten trước khi dùng Nhân mảng.');
    return;
  }
  const countStr = prompt('Số bản sao muốn tạo thêm (1–20):', '3');
  if (!countStr) return;
  const count = Math.max(1, Math.min(20, parseInt(countStr, 10) || 0));
  const dx = Number(prompt('Khoảng cách dX (m):', '4.5')) || 0;
  const dy = Number(prompt('Khoảng cách dY (m):', '0')) || 0;

  if (primarySelection.type === 'object') {
    const o = project.objects.find((x) => x.id === primarySelection!.id);
    if (!o) return;
    for (let i = 1; i <= count; i++) {
      project.objects.push({
        ...o,
        id: `arr-${Date.now().toString(36)}-${i}`,
        name: `${o.name} #${i}`,
        x: snapVal(o.x + dx * i),
        y: snapVal(o.y + dy * i),
      });
    }
  } else {
    const a = project.antennas.find((x) => x.id === primarySelection!.id);
    if (!a) return;
    for (let i = 1; i <= count; i++) {
      project.antennas.push({
        ...a,
        id: `${a.id}-${i}`,
        name: `${a.name} #${i}`,
        x: snapVal(a.x + dx * i),
        y: snapVal(a.y + dy * i),
      });
    }
  }
  commitState(true);
}

function deleteSelected(): void {
  if (selectedObjIds.size === 0 && selectedAntIds.size === 0) return;
  project.objects = project.objects.filter((o) => !selectedObjIds.has(o.id));
  project.antennas = project.antennas.filter((a) => !selectedAntIds.has(a.id));
  selectedObjIds.clear();
  selectedAntIds.clear();
  primarySelection = null;
  commitState(true);
}

document.getElementById('btnRotate')!.addEventListener('click', rotateSelected);
document.getElementById('btnDuplicate')!.addEventListener('click', duplicateSelected);
document.getElementById('btnArray')!.addEventListener('click', arraySelected);
document.getElementById('btnDelete')!.addEventListener('click', deleteSelected);

document.getElementById('btnUndo')!.addEventListener('click', () => {
  const prev = history.undo();
  if (prev) {
    project = prev;
    selectedObjIds.clear();
    selectedAntIds.clear();
    primarySelection = null;
    rebuildScene(true);
  }
});

document.getElementById('btnRedo')!.addEventListener('click', () => {
  const next = history.redo();
  if (next) {
    project = next;
    selectedObjIds.clear();
    selectedAntIds.clear();
    primarySelection = null;
    rebuildScene(true);
  }
});

document.getElementById('chkSnap')!.addEventListener('change', (e) => {
  snapEnabled = (e.target as HTMLInputElement).checked;
  transform.setTranslationSnap(snapEnabled ? 0.5 : null);
});

// Save/Load JSON, PNG, CSV & Pro Cinema controls
document.getElementById('btnSaveJson')!.addEventListener('click', () => {
  downloadProjectJson(project);
  showToast('Đã lưu dự án .json', 'success');
});

const btnAutoOrbit = document.getElementById('btnAutoOrbit')!;
btnAutoOrbit.addEventListener('click', () => {
  autoOrbit = !autoOrbit;
  if (autoOrbit) followAgv = false;
  btnAutoOrbit.classList.toggle('active', autoOrbit);
  document.getElementById('btnFollowAgv')!.classList.toggle('active', followAgv);
  orbit.autoRotate = autoOrbit;
  orbit.autoRotateSpeed = 1.1;
  showToast(autoOrbit ? 'Bật chế độ tự quay Cinema' : 'Tắt tự quay');
});

const btnFollowAgv = document.getElementById('btnFollowAgv')!;
btnFollowAgv.addEventListener('click', () => {
  followAgv = !followAgv;
  if (followAgv) {
    autoOrbit = false;
    orbit.autoRotate = false;
    btnAutoOrbit.classList.remove('active');
  }
  btnFollowAgv.classList.toggle('active', followAgv);
  showToast(followAgv ? 'Đang bám camera theo xe #1' : 'Đã trả camera tự do');
});

const btnRecordVideo = document.getElementById('btnRecordVideo')!;
btnRecordVideo.addEventListener('click', () => {
  if (videoRecorder.isRecording()) {
    videoRecorder.stop();
    btnRecordVideo.classList.remove('recording');
    btnRecordVideo.textContent = '🔴 Quay';
  } else {
    const ok = videoRecorder.start(renderer.domElement, () => {
      btnRecordVideo.classList.remove('recording');
      btnRecordVideo.textContent = '🔴 Quay';
    });
    if (ok) {
      btnRecordVideo.classList.add('recording');
      btnRecordVideo.textContent = '⏹ Dừng';
    }
  }
});

const btnRestoreUi = document.getElementById('btnRestoreUi')!;
function toggleCleanUi(): void {
  const hidden = document.body.classList.toggle('ui-hidden');
  btnRestoreUi.classList.toggle('hidden', !hidden);
}
document.getElementById('btnHideUi')!.addEventListener('click', toggleCleanUi);
btnRestoreUi.addEventListener('click', toggleCleanUi);

document.getElementById('btnQuickAB')!.addEventListener('click', () => {
  quickAbStep = 'runA';
  showToast('Đang chạy so sánh A (Đối chứng) → B (AisleBeam)…', 'info');
  setAntennaMode('baseline');
});
const fileInput = document.getElementById('fileLoadJson') as HTMLInputElement;
document.getElementById('btnLoadJson')!.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', async () => {
  const f = fileInput.files?.[0];
  if (!f) return;
  try {
    const parsed = JSON.parse(await f.text()) as ProjectState;
    if (!parsed.objects || !parsed.antennas) throw new Error('JSON không đúng định dạng dự án.');
    project = parsed;
    selectedObjIds.clear();
    selectedAntIds.clear();
    primarySelection = null;
    history.reset(project);
    agvMgr.configure(project.scenario, project.simParams.vehicleCount, project.simParams.ueHeightM);
    rebuildScene(true);
    setCameraPreset('overview', true);
  } catch (err) {
    alert(`Lỗi mở file: ${(err as Error).message}`);
  }
  fileInput.value = '';
});

document.getElementById('btnExportPng')!.addEventListener('click', () => {
  renderer.render(scene, camera);
  const a = document.createElement('a');
  a.href = renderer.domElement.toDataURL('image/png');
  a.download = `aislebeam-${project.scenario}-${project.activeAntennaMode}-${Date.now()}.png`;
  a.click();
  showToast('Đã xuất ảnh PNG chất lượng cao!', 'success');
});

document.getElementById('btnExportCsv')!.addEventListener('click', () => {
  if (!currentSim) return;
  exportHeatmapCsv(currentSim, `${project.scenario}-${project.activeAntennaMode}`);
  showToast('Đã xuất file CSV bản đồ nhiệt!', 'success');
});

// Views & Cut Height
document.querySelectorAll('.view-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.view-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    setCameraPreset((btn as HTMLElement).dataset.cam!);
  });
});

const rngCutZ = document.getElementById('rngCutZ') as HTMLInputElement;
const lblCutZ = document.getElementById('lblCutZ')!;
rngCutZ.addEventListener('input', () => {
  const val = Number(rngCutZ.value);
  const max = Number(rngCutZ.max);
  if (val >= max - 0.1) {
    warehouseMgr.setCutHeight(100);
    lblCutZ.textContent = 'Tắt';
  } else {
    warehouseMgr.setCutHeight(val);
    lblCutZ.textContent = `${val.toFixed(1)} m`;
  }
});

// Layers
const bindLayer = (id: string, key: keyof typeof layers) => {
  document.getElementById(id)!.addEventListener('change', (e) => {
    layers[key] = (e.target as HTMLInputElement).checked;
    rebuildScene(false);
  });
};
bindLayer('chkHeatmap', 'heatmap');
bindLayer('chkBeams', 'beams');
bindLayer('chkAgv', 'agv');
bindLayer('chkBoresight', 'boresight');
bindLayer('chkWalls', 'walls');
bindLayer('chkCargo', 'cargo');
bindLayer('chkLabels', 'labels');

document.getElementById('inpRackPen')!.addEventListener('change', (e) => {
  project.simParams.rackPenetrationDb = Number((e.target as HTMLInputElement).value) || 12;
  commitState(true);
});

document.getElementById('selGridStep')!.addEventListener('change', (e) => {
  project.simParams.gridStepM = Number((e.target as HTMLSelectElement).value) || 0.5;
  commitState(true);
});

// Heatmap metric & A/B Diff
const inpMin = document.getElementById('inpMinVal') as HTMLInputElement;
const inpMax = document.getElementById('inpMaxVal') as HTMLInputElement;
const lblUnit = document.getElementById('lblUnit')!;
const colorbarEl = document.getElementById('colorbarEl')!;
const selMetric = document.getElementById('selMetric') as HTMLSelectElement;

function refreshHeatmap(): void {
  if (!currentSim) return;
  const targetRes = currentMetric === 'diff' && snapB ? snapB.result : currentSim;
  colorbarEl.classList.toggle('diverging', currentMetric === 'diff');
  heatmapMgr.render(
    targetRes,
    currentMetric,
    minColorVal,
    maxColorVal,
    project.simParams.ueHeightM,
    layers.heatmap,
    snapA?.result ?? null
  );
}

function setMetric(m: HeatmapMetric): void {
  currentMetric = m;
  selMetric.value = m;
  const def = METRIC_DEFAULTS[m];
  minColorVal = def.min;
  maxColorVal = def.max;
  inpMin.value = String(def.min);
  inpMax.value = String(def.max);
  lblUnit.textContent = def.unit;
  refreshHeatmap();
}

selMetric.addEventListener('change', () => setMetric(selMetric.value as HeatmapMetric));
inpMin.addEventListener('change', () => {
  minColorVal = Number(inpMin.value);
  refreshHeatmap();
});
inpMax.addEventListener('change', () => {
  maxColorVal = Number(inpMax.value);
  refreshHeatmap();
});

document.getElementById('btnSaveA')!.addEventListener('click', () => {
  if (!currentSim) return;
  snapA = { label: currentSim.kpi.modeLabel, result: currentSim };
  renderAbTable();
  drawSinrCdfChart(cdfCanvas, currentSim, snapA, snapB);
  showToast(`Đã lưu Phương án A: ${snapA.label}`, 'success');
});

document.getElementById('btnSaveB')!.addEventListener('click', () => {
  if (!currentSim) return;
  snapB = { label: currentSim.kpi.modeLabel, result: currentSim };
  renderAbTable();
  drawSinrCdfChart(cdfCanvas, currentSim, snapA, snapB);
  showToast(`Đã lưu Phương án B: ${snapB.label}`, 'success');
});

document.getElementById('btnShowDiff')!.addEventListener('click', () => {
  if (!snapA || !snapB) {
    showToast('Hãy bấm "⚡ So sánh nhanh" hoặc lưu A & B trước!', 'warn');
    return;
  }
  setMetric('diff');
  showToast('Đang hiển thị bản đồ hiệu SINR (B − A)', 'info');
});

// AGV controls
const btnAgvPlay = document.getElementById('btnAgvPlay')!;
btnAgvPlay.addEventListener('click', () => {
  agvPaused = !agvPaused;
  btnAgvPlay.textContent = agvPaused ? '▶' : '⏸';
});
const rngSpeed = document.getElementById('rngSpeed') as HTMLInputElement;
const lblSpeed = document.getElementById('lblSpeed')!;
rngSpeed.addEventListener('input', () => {
  agvSpeedScale = Number(rngSpeed.value);
  lblSpeed.textContent = `${agvSpeedScale.toFixed(1)}×`;
});

// Rescue Mode (MCU T-016) controls
document.getElementById('selRescuePolicy')!.addEventListener('change', (e) => {
  const policy = (e.target as HTMLSelectElement).value as RescuePolicyMode;
  agvMgr.rescueEngine.setConfig({
    policy,
    alertDelayS: policy === 'final' ? 5.0 : 1.0,
  });
  agvMgr.rescueEngine.reset();
  syncRescueControlsUI();
  showToast(
    policy === 'final'
      ? 'Đã bật chính sách Mức 2 (FINAL ≥4 Mbps, trễ 5s)'
      : 'Đã bật chính sách Mức 1 (T-016 cơ bản, trễ 1s)',
    'info'
  );
});
document.getElementById('inpAlertDelay')!.addEventListener('change', (e) => {
  const val = Math.max(0, Math.min(15, Number((e.target as HTMLInputElement).value) || 0));
  agvMgr.rescueEngine.setConfig({ alertDelayS: val });
});
document.getElementById('inpPosAge')!.addEventListener('change', (e) => {
  const val = Math.max(0, Math.min(5, Number((e.target as HTMLInputElement).value) || 0));
  agvMgr.rescueEngine.setConfig({ maxPosAgeS: val });
});
document.querySelectorAll('[data-rack-pen]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const pen = Number((btn as HTMLElement).dataset.rackPen);
    project.simParams.rackPenetrationDb = pen;
    agvMgr.rescueEngine.reset();
    syncRescueControlsUI();
    commitState(true);
    showToast(`Đã đổi xuyên kệ = ${pen} dB & reset thống kê cứu sóng`, 'info');
  });
});
document.getElementById('btnHeatmapBase')!.addEventListener('click', () => {
  setMetric('sinr_base');
  showToast('Đang hiện Heatmap SINR nền (3 cell trần)', 'info');
});
document.getElementById('btnHeatmapRescue')!.addEventListener('click', () => {
  setMetric('sinr_rescue');
  showToast('Đang hiện Heatmap SINR sau cứu sóng', 'info');
});
document.getElementById('btnTrackerLost')!.addEventListener('click', () => {
  const next = !agvMgr.rescueEngine.getConfig().trackerLost;
  agvMgr.rescueEngine.setConfig({ trackerLost: next });
  syncRescueControlsUI();
  showToast(
    next
      ? '⚠ Đã giả lập mất tracker (>5s): toàn bộ beam AisleBeam nhả về nghỉ!'
      : 'Đã khôi phục tracker — MCU cứu sóng hoạt động lại.',
    next ? 'warn' : 'success'
  );
});

// 10b. Live IoT Firebase Bridge + 500ms Watchdog + Alert Banner
let iotActive = false;
let latestLiveBeamIndices = new Set<number>();
let latestEvaluatedRobots: EvaluatedRobot[] = [];

const alertBannerEl = document.getElementById('alertBanner')!;
const alertBannerTextEl = document.getElementById('alertBannerText')!;
const btnBannerMute = document.getElementById('btnBannerMute')!;
const btnLiveIot = document.getElementById('btnLiveIot')!;
const iotStatusBadge = document.getElementById('iotStatusBadge')!;
const btnToggleIot = document.getElementById('btnToggleIot')!;
const btnMuteBeep = document.getElementById('btnMuteBeep')!;
const liveRobotTableEl = document.getElementById('liveRobotTable')!;
const alertHistoryListEl = document.getElementById('alertHistoryList')!;
const firebaseModal = document.getElementById('firebaseModal')!;
const inpFirebaseUrl = document.getElementById('inpFirebaseUrl') as HTMLInputElement;
const selIotMode = document.getElementById('selIotMode') as HTMLSelectElement;
const selBeepMode = document.getElementById('selBeepMode') as HTMLSelectElement;
const fbModalStatus = document.getElementById('fbModalStatus')!;

function renderLiveTelemetryUI(
  evaluated: EvaluatedRobot[],
  activeFaults: ActiveFault[],
  alertHist: AlertLogEntry[]
): void {
  latestEvaluatedRobots = evaluated;
  agvMgr.setLiveTelemetry(iotActive, evaluated);

  // 1. Instant Red Alert Banner
  if (iotActive && activeFaults.length > 0) {
    const f = activeFaults[0];
    const extra = activeFaults.length > 1 ? ` (+${activeFaults.length - 1} robot khác)` : '';
    alertBannerTextEl.textContent = `🚨 [${f.timestampStr}] ${f.robotId}: ${f.cause} (${f.throughputMbps.toFixed(1)} Mbps · Loss ${f.packetLossPct.toFixed(1)}%)${extra}`;
    alertBannerEl.classList.remove('hidden');
    document.body.classList.add('has-alert');
  } else {
    alertBannerEl.classList.add('hidden');
    document.body.classList.remove('has-alert');
  }

  // 2. Live Robot Telemetry Table
  if (!iotActive || evaluated.length === 0) {
    liveRobotTableEl.innerHTML =
      '<span class="hint">Bấm <b>▶ Bật Demo</b> hoặc <b>☁️ Live IoT</b> để theo dõi Throughput, Packet Loss &amp; Watchdog thời gian thực.</span>';
  } else {
    const rows = evaluated
      .map(
        (r) => `
          <tr>
            <td><b>${r.id}</b></td>
            <td class="mono">${r.data.throughput_mbps.toFixed(1)}</td>
            <td class="mono">${r.data.packet_loss_pct.toFixed(1)}%</td>
            <td><span class="st-pill st-${r.effectiveStatus}">${r.faultCause?.includes('Timeout') ? 'OFFLINE' : r.effectiveStatus}</span></td>
          </tr>`
      )
      .join('');
    liveRobotTableEl.innerHTML = `
      <table>
        <thead><tr><th>Robot</th><th>Mbps</th><th>Loss</th><th>Trạng thái</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  }

  // 3. Scrollable Alert History
  if (alertHist.length === 0) {
    alertHistoryListEl.innerHTML = '<span class="hint">Chưa có sự cố nào.</span>';
  } else {
    alertHistoryListEl.innerHTML = alertHist
      .map(
        (a) =>
          `<div class="alert-log-row"><b class="mono">[${a.time}]</b> <b>${a.robotId}</b> · ${a.cause}<div class="muted mono">${a.detail}</div></div>`
      )
      .join('');
  }
}

const watchdog = new TelemetryWatchdog(renderLiveTelemetryUI);

const firebaseBridge = new FirebaseKpiBridge(
  (payload) => {
    // Cập nhật góc xoay 3 anten tường từ /warehouse_kpi/beams
    const liveBeams = new Set<number>();
    const mapPairs: [string, string][] = [
      ['ANT_1', 'AB-1'],
      ['ANT_2', 'AB-2'],
      ['ANT_3', 'AB-3'],
    ];
    for (const [fbKey, nodeId] of mapPairs) {
      const deg = payload.beams[fbKey];
      if (typeof deg === 'number' && Number.isFinite(deg)) {
        liveBeams.add(antennaMgr.applyLiveBeamAngle(nodeId, deg));
      }
    }
    latestLiveBeamIndices = liveBeams;

    // Nạp dữ liệu robot vào Watchdog 500ms
    watchdog.ingest(payload.robots);
  },
  (connected, label) => {
    iotStatusBadge.textContent = label;
    fbModalStatus.textContent = label;
    btnLiveIot.classList.toggle('connected', connected && iotActive);
  }
);

inpFirebaseUrl.value = firebaseBridge.getDatabaseUrl();

function updateBeepButtons(): void {
  const m = watchdog.isMuted();
  btnMuteBeep.textContent = m ? '🔇 Còi: Tắt' : '🔊 Còi: Bật';
  btnBannerMute.textContent = m ? '🔇 Bật còi' : '🔊 Tắt còi';
  selBeepMode.value = m ? 'muted' : 'unmuted';
}

function startLiveIot(mode: BridgeMode): void {
  iotActive = true;
  btnToggleIot.textContent = '⏹ Tắt IoT';
  watchdog.start();
  firebaseBridge.start(mode);
  showToast(mode === 'firebase' ? 'Đang kết nối Firebase Realtime DB…' : 'Đã bật Live IoT (Demo Mode)', 'success');
}

function stopLiveIot(): void {
  iotActive = false;
  btnToggleIot.textContent = '▶ Bật Demo';
  firebaseBridge.stop();
  watchdog.stop();
  watchdog.clear();
  latestLiveBeamIndices.clear();
  agvMgr.setLiveTelemetry(false, []);
  iotStatusBadge.textContent = 'Tắt';
  fbModalStatus.textContent = 'Đã ngắt kết nối';
  btnLiveIot.classList.remove('connected');
  renderLiveTelemetryUI([], [], []);
  showToast('Đã tắt chế độ giám sát Live IoT', 'info');
}

btnLiveIot.addEventListener('click', () => {
  inpFirebaseUrl.value = firebaseBridge.getDatabaseUrl();
  selIotMode.value = firebaseBridge.getMode();
  updateBeepButtons();
  firebaseModal.classList.remove('hidden');
});
document.getElementById('btnCloseFirebase')!.addEventListener('click', () => {
  firebaseModal.classList.add('hidden');
});
document.getElementById('btnConnectIot')!.addEventListener('click', () => {
  firebaseBridge.setDatabaseUrl(inpFirebaseUrl.value);
  watchdog.setMuted(selBeepMode.value === 'muted');
  updateBeepButtons();
  startLiveIot(selIotMode.value as BridgeMode);
  firebaseModal.classList.add('hidden');
});
document.getElementById('btnDisconnectIot')!.addEventListener('click', () => {
  stopLiveIot();
  firebaseModal.classList.add('hidden');
});

btnToggleIot.addEventListener('click', () => {
  if (iotActive) stopLiveIot();
  else startLiveIot(firebaseBridge.getDatabaseUrl() ? 'firebase' : 'demo');
});

const toggleMute = () => {
  watchdog.setMuted(!watchdog.isMuted());
  updateBeepButtons();
  showToast(watchdog.isMuted() ? 'Đã tắt còi cảnh báo' : 'Đã bật còi cảnh báo Web Audio');
};
btnMuteBeep.addEventListener('click', toggleMute);
btnBannerMute.addEventListener('click', toggleMute);

document.getElementById('btnTestFault')!.addEventListener('click', () => {
  if (!iotActive) startLiveIot('demo');
  firebaseBridge.injectDemoFault('drop');
  showToast('Đang giả lập lỗi rớt Throughput (<5 Mbps) trong 5 giây…', 'warn');
});
document.getElementById('btnFaultDrop')!.addEventListener('click', () => {
  if (!iotActive) startLiveIot('demo');
  firebaseBridge.injectDemoFault('drop');
  firebaseModal.classList.add('hidden');
});
document.getElementById('btnFaultLoss')!.addEventListener('click', () => {
  if (!iotActive) startLiveIot('demo');
  firebaseBridge.injectDemoFault('loss');
  firebaseModal.classList.add('hidden');
});
document.getElementById('btnFaultTimeout')!.addEventListener('click', () => {
  if (!iotActive) startLiveIot('demo');
  firebaseBridge.injectDemoFault('timeout');
  firebaseModal.classList.add('hidden');
});
document.getElementById('btnClearAlerts')!.addEventListener('click', () => watchdog.clearHistory());

// 10c. Khởi tạo AI Chatbot Co-Pilot tích hợp Gemini + điều khiển 3D trực tiếp
new AiChatbotController(
  () => ({
    project,
    currentSim,
    snapA,
    snapB,
    iotActive,
    liveRobots: latestEvaluatedRobots,
  }),
  {
    switchScenario: (sc) => switchScenario(sc),
    setAntennaMode: (m) => setAntennaMode(m),
    runQuickAB: () => document.getElementById('btnQuickAB')!.click(),
    setCameraPreset: (name) => setCameraPreset(name),
    toggleAutoOrbit: (on) => {
      if (on === undefined || on !== autoOrbit) btnAutoOrbit.click();
    },
    toggleFollowAgv: (on) => {
      if (on === undefined || on !== followAgv) btnFollowAgv.click();
    },
    toggleLiveIot: (on) => {
      if (on === true && !iotActive) startLiveIot('demo');
      else if (on === false && iotActive) stopLiveIot();
    },
    injectFault: () => document.getElementById('btnTestFault')!.click(),
  }
);

// Keyboard shortcuts
window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement)?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

  if (e.ctrlKey && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    document.getElementById('btnUndo')!.click();
  } else if (e.ctrlKey && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    document.getElementById('btnRedo')!.click();
  } else if (e.ctrlKey && e.key.toLowerCase() === 'c' && primarySelection) {
    const src =
      primarySelection.type === 'object'
        ? project.objects.find((o) => o.id === primarySelection!.id)
        : project.antennas.find((a) => a.id === primarySelection!.id);
    if (src) clipboardEntity = { type: primarySelection.type, data: structuredClone(src) };
  } else if (e.ctrlKey && e.key.toLowerCase() === 'v' && clipboardEntity) {
    if (clipboardEntity.type === 'object') {
      const o = clipboardEntity.data as SceneBoxObject;
      const copy: SceneBoxObject = { ...o, id: `obj-${Date.now().toString(36)}`, x: o.x + 2, y: o.y + 2 };
      project.objects.push(copy);
      selectedObjIds = new Set([copy.id]);
      primarySelection = { type: 'object', id: copy.id };
    } else {
      const a = clipboardEntity.data as AntennaNode;
      const copy: AntennaNode = { ...a, id: `${a.id}-p`, x: a.x + 3 };
      project.antennas.push(copy);
      selectedAntIds = new Set([copy.id]);
      primarySelection = { type: 'antenna', id: copy.id };
    }
    commitState(true);
  } else if (e.key.toLowerCase() === 'm') {
    setTool('select');
  } else if (e.key.toLowerCase() === 'h') {
    toggleCleanUi();
  } else if (e.key.toLowerCase() === 'r') {
    rotateSelected();
  } else if (e.key === 'Delete' || e.key === 'Backspace') {
    deleteSelected();
  }
});

// Resize & topbar height sync
const topbarEl = document.querySelector('.topbar') as HTMLElement | null;
if (topbarEl) {
  const syncTopbarHeight = () => {
    document.documentElement.style.setProperty('--topbar-h', `${Math.ceil(topbarEl.getBoundingClientRect().height)}px`);
  };
  syncTopbarHeight();
  new ResizeObserver(syncTopbarHeight).observe(topbarEl);
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// 11. Boot
switchScenario('warehouse');

const fpsEl = document.getElementById('fpsCounter')!;
const agvPct5El = document.getElementById('agvPct5')!;
const agvAvgSinrEl = document.getElementById('agvAvgSinr')!;
const agvSchedEl = document.getElementById('agvSched')!;

let frames = 0;
let lastFpsTime = performance.now();
let lastFrame = performance.now();
let uiThrottle = 0;

const rescueLostPctEl = document.getElementById('rescueLostPct')!;
const rescueP5TputEl = document.getElementById('rescueP5Tput')!;
const rescueUnder4PctEl = document.getElementById('rescueUnder4Pct')!;
const rescueFifoEl = document.getElementById('rescueFifo')!;
const rescueCountsEl = document.getElementById('rescueCounts')!;
const rescueNodesBoxEl = document.getElementById('rescueNodesBox')!;

function animate(now: number): void {
  requestAnimationFrame(animate);
  const dt = Math.min((now - lastFrame) / 1000, 0.1);
  lastFrame = now;

  if (followAgv) {
    const chase = agvMgr.getFollowCamera();
    if (chase) {
      camera.position.lerp(chase.pos, Math.min(1, dt * 3.5));
      orbit.target.lerp(chase.target, Math.min(1, dt * 4.5));
    }
  } else if (camAnim) {
    camAnim.t = Math.min(1, camAnim.t + dt / 0.55);
    const ease = 1 - Math.pow(1 - camAnim.t, 3);
    camera.position.lerpVectors(camAnim.startPos, camAnim.endPos, ease);
    orbit.target.lerpVectors(camAnim.startTarget, camAnim.endTarget, ease);
    if (camAnim.t >= 1) camAnim = null;
  }

  warehouseMgr.updateAnimations(dt * agvSpeedScale, agvPaused);
  const useRealTam = isUsingRealTamPattern();
  const agvStats = agvMgr.update(
    dt,
    agvSpeedScale,
    agvPaused,
    project.antennas,
    currentSim,
    antennaMgr,
    useRealTam
  );
  uiThrottle += dt;
  if (uiThrottle >= 0.2) {
    uiThrottle = 0;
    agvPct5El.textContent = `${agvStats.pctGe5Mbps.toFixed(0)}%`;
    agvAvgSinrEl.textContent = `${agvStats.avgSinrDb.toFixed(1)} dB`;
    agvSchedEl.textContent = `Slot #${agvStats.slotIndex}: ${agvStats.scheduledText}`;
    if (agvStats.rescueStats && project.scenario === 'rescue') {
      const rs = agvStats.rescueStats;
      rescueLostPctEl.textContent = `${rs.lostTimePct.toFixed(1)}%`;
      rescueP5TputEl.textContent = `${rs.p5TputMbps.toFixed(2)} Mbps`;
      rescueUnder4PctEl.textContent = `${rs.pctUnder4Mbps.toFixed(1)}%`;
      rescueFifoEl.textContent = String(rs.fifoCount);
      rescueCountsEl.textContent =
        `Bình thường: ${rs.counts.normal} · Mất: ${rs.counts.lost} · Chờ: ${rs.counts.queued} · Cứu: ${rs.counts.rescued}`;
      rescueNodesBoxEl.textContent = rs.nodes
        .map((n) => {
          const active = n.activeSlots
            .map((s) => `B${s.beamIdx}(${s.butlerPort}, ${s.robotCount}xe${s.attDb > 0 ? `, -${s.attDb}dB` : ''})`)
            .join('+');
          return `N${n.nodeIdx + 1}: ${active || 'nghỉ'}`;
        })
        .join(' · ');
    }
    drawPolarPatternChart(
      polarCanvas,
      project.simParams.taperMode,
      project.simParams.useCustomPattern ? project.simParams.customPattern : null,
      iotActive && latestLiveBeamIndices.size > 0 ? latestLiveBeamIndices : agvStats.activeBeams
    );
  }

  orbit.update();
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
