import * as THREE from 'three';
import { physToThree } from '../config';
import type { HeatmapMetric, PointInspectResult, SimResult } from '../types';

function turboColor(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t));
  const r = Math.max(0, Math.min(1, 0.1357 + x * (4.6154 + x * (-42.6603 + x * (132.1311 + x * (-152.9424 + x * 59.2864))))));
  const g = Math.max(0, Math.min(1, 0.0914 + x * (2.2641 + x * (14.0268 + x * (-72.212 + x * (98.9539 + x * -43.0956))))));
  const b = Math.max(0, Math.min(1, 0.1067 + x * (12.6419 + x * (-60.582 + x * (110.3628 + x * (-89.9031 + x * 27.3482))))));
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

/** Thang màu phân kỳ cho bản đồ hiệu B − A: âm (đỏ/cam) → 0 (xám trắng) → dương (xanh ngọc/lục) */
function divergingColor(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t));
  if (x < 0.5) {
    const u = x / 0.5;
    return [
      Math.round(220 + (240 - 220) * u),
      Math.round(38 + (240 - 38) * u),
      Math.round(38 + (240 - 38) * u),
    ];
  }
  const u = (x - 0.5) / 0.5;
  return [
    Math.round(240 - (240 - 16) * u),
    Math.round(240 - (240 - 185) * u),
    Math.round(240 - (240 - 129) * u),
  ];
}

const CATEGORICAL_RGB: [number, number, number][] = [
  [34, 211, 238],
  [249, 115, 22],
  [52, 211, 153],
  [167, 139, 250],
  [250, 204, 21],
  [244, 114, 182],
  [96, 165, 250],
  [251, 146, 60],
];

export const METRIC_DEFAULTS: Record<HeatmapMetric, { min: number; max: number; unit: string; label: string }> = {
  sinr: { min: -5, max: 30, unit: 'dB', label: 'SINR (dB)' },
  sinr_base: { min: -5, max: 25, unit: 'dB', label: 'SINR nền 3 cell trần (dB)' },
  sinr_rescue: { min: -5, max: 25, unit: 'dB', label: 'SINR sau cứu sóng (dB)' },
  rsrp: { min: -95, max: -45, unit: 'dBm', label: 'RSRP (dBm)' },
  throughput: { min: 0, max: 400, unit: 'Mbps', label: 'Thông lượng (Mbps)' },
  srv: { min: 0, max: 4, unit: '', label: 'Nút phục vụ' },
  beam: { min: 0, max: 6, unit: '', label: 'Beam B (0–6)' },
  diff: { min: -15, max: 15, unit: 'dB', label: 'Hiệu SINR (B − A)' },
};

export class HeatmapLayer {
  public readonly group = new THREE.Group();
  private mesh: THREE.Mesh | null = null;
  private texture: THREE.DataTexture | null = null;
  private rayGroup = new THREE.Group();
  private lastSizeKey = '';

  constructor(scene: THREE.Scene) {
    this.group.name = 'HeatmapLayer';
    this.rayGroup.name = 'InspectRays';
    this.group.add(this.rayGroup);
    scene.add(this.group);
  }

  public setVisible(v: boolean): void {
    if (this.mesh) this.mesh.visible = v;
  }

  public render(
    result: SimResult,
    metric: HeatmapMetric,
    minVal: number,
    maxVal: number,
    ueHeightM: number,
    visible: boolean,
    diffBaseA?: SimResult | null
  ): void {
    const { nx, ny, width, depth, inRack } = result;
    const data = new Uint8Array(nx * ny * 4);
    const span = Math.max(1e-6, maxVal - minVal);
    const canDiff =
      metric === 'diff' && diffBaseA && diffBaseA.nx === nx && diffBaseA.ny === ny;

    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const idx = iy * nx + ix;
        const p4 = idx * 4;
        if (inRack[idx]) {
          data[p4] = 15;
          data[p4 + 1] = 23;
          data[p4 + 2] = 42;
          data[p4 + 3] = 20;
          continue;
        }

        let rgb: [number, number, number];
        if (metric === 'srv') {
          const n = result.srvNode[idx];
          rgb = n >= 0 ? CATEGORICAL_RGB[n % CATEGORICAL_RGB.length] : [30, 41, 59];
        } else if (metric === 'beam') {
          const b = result.srvBeam[idx];
          rgb = b >= 0 ? CATEGORICAL_RGB[b % CATEGORICAL_RGB.length] : [30, 41, 59];
        } else if (canDiff && diffBaseA) {
          const delta = result.sinr[idx] - diffBaseA.sinr[idx];
          rgb = divergingColor((delta - minVal) / span);
        } else {
          const arr =
            metric === 'sinr_base'
              ? result.sinrBase ?? result.sinr
              : metric === 'sinr_rescue'
                ? result.sinrRescue ?? result.sinr
                : metric === 'sinr'
                  ? result.sinr
                  : metric === 'rsrp'
                    ? result.rsrp
                    : result.throughput;
          rgb = turboColor((arr[idx] - minVal) / span);
        }

        data[p4] = rgb[0];
        data[p4 + 1] = rgb[1];
        data[p4 + 2] = rgb[2];
        data[p4 + 3] = 205;
      }
    }

    if (this.texture) this.texture.dispose();
    this.texture = new THREE.DataTexture(data, nx, ny, THREE.RGBAFormat);
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.flipY = false;
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.needsUpdate = true;

    const sizeKey = `${width}x${depth}`;
    if (!this.mesh || sizeKey !== this.lastSizeKey) {
      if (this.mesh) {
        this.group.remove(this.mesh);
        this.mesh.geometry.dispose();
      }
      this.lastSizeKey = sizeKey;
      const geo = new THREE.PlaneGeometry(width, depth);
      geo.rotateX(-Math.PI / 2);
      const mat = new THREE.MeshBasicMaterial({
        map: this.texture,
        transparent: true,
        depthWrite: false,
      });
      this.mesh = new THREE.Mesh(geo, mat);
      this.mesh.renderOrder = 3;
      this.group.add(this.mesh);
    } else {
      const mat = this.mesh.material as THREE.MeshBasicMaterial;
      mat.map = this.texture;
      mat.needsUpdate = true;
    }

    this.mesh.position.set(width / 2, ueHeightM, depth / 2);
    this.mesh.visible = visible;
  }

  public showInspectRays(info: PointInspectResult | null): void {
    while (this.rayGroup.children.length) this.rayGroup.remove(this.rayGroup.children[0]);
    if (!info) return;

    const [mx, my, mz] = physToThree(info.x, info.y, info.z);
    const marker = new THREE.Mesh(
      new THREE.SphereGeometry(0.42, 16, 16),
      new THREE.MeshBasicMaterial({ color: 0xfacc15 })
    );
    marker.position.set(mx, my, mz);
    this.rayGroup.add(marker);

    for (let i = 0; i < info.rays.length; i++) {
      const ray = info.rays[i];
      const pts = ray.points.map(([x, y, z]) => new THREE.Vector3(...physToThree(x, y, z)));
      const color =
        i === 0 ? 0x22c55e : ray.nRackRef > 0 ? 0x38bdf8 : ray.nFloorRef > 0 ? 0xf59e0b : 0x94a3b8;
      this.rayGroup.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(pts),
          new THREE.LineBasicMaterial({ color, transparent: true, opacity: i === 0 ? 0.95 : 0.65 })
        )
      );
    }
  }
}

/** Xuất toàn bộ bản đồ nhiệt ra file CSV (x, y, RSRP, SINR, throughput, node, beam) */
export function exportHeatmapCsv(result: SimResult, scenarioName: string): void {
  const rows: string[] = ['x_m,y_m,rsrp_dbm,sinr_db,throughput_mbps,serving_node,serving_beam'];
  const { nx, ny, step, inRack, rsrp, sinr, throughput, srvNode, srvBeam, nodeIds } = result;
  for (let iy = 0; iy < ny; iy++) {
    const y = ((iy + 0.5) * step).toFixed(2);
    for (let ix = 0; ix < nx; ix++) {
      const idx = iy * nx + ix;
      if (inRack[idx]) continue;
      const x = ((ix + 0.5) * step).toFixed(2);
      const nId = srvNode[idx] >= 0 ? nodeIds[srvNode[idx]] ?? '' : '';
      rows.push(
        `${x},${y},${rsrp[idx].toFixed(2)},${sinr[idx].toFixed(2)},${throughput[idx].toFixed(2)},${nId},${srvBeam[idx]}`
      );
    }
  }
  const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `aislebeam-heatmap-${scenarioName}-${Date.now()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
