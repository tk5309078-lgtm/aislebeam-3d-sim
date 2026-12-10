import { BUTLER_ANGLES_DEG, gainAisleBeam, makeFrame } from '../rf/pattern';
import type { CustomHfssPattern, SimResult, TaperMode } from '../types';

/**
 * Vẽ biểu đồ cực (Polar Radiation Pattern 2D) của 8 beam Butler theo thời gian thực,
 * highlight beam đang hoạt động (từ slot scheduler).
 */
export function drawPolarPatternChart(
  canvas: HTMLCanvasElement,
  taperMode: TaperMode,
  customPattern: CustomHfssPattern | null,
  activeBeams: Set<number>
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);

  const cx = W / 2;
  const cy = H - 14;
  const R = Math.min(W * 0.46, H - 24);

  // Nền bán nguyệt radar (-90° .. +90°)
  ctx.save();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
  ctx.lineWidth = 1;
  for (const frac of [0.33, 0.66, 1.0]) {
    ctx.beginPath();
    ctx.arc(cx, cy, R * frac, Math.PI, 0, false);
    ctx.stroke();
  }

  // Các tia chia góc -60°, -30°, 0°, +30°, +60°
  ctx.fillStyle = 'rgba(148, 163, 184, 0.7)';
  ctx.font = '10px ui-monospace, monospace';
  ctx.textAlign = 'center';
  for (const deg of [-60, -30, 0, 30, 60]) {
    const rad = ((deg - 90) * Math.PI) / 180;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(rad) * R, cy + Math.sin(rad) * R);
    ctx.stroke();
    const lx = cx + Math.cos(rad) * (R + 10);
    const ly = cy + Math.sin(rad) * (R + 10) + 3;
    ctx.fillText(`${deg > 0 ? '+' : ''}${deg}°`, lx, ly);
  }

  // Vẽ 8 búp sóng Butler (dải -10 dBi .. +18 dBi)
  const fr = makeFrame(90, 0);
  const minDb = -8;
  const maxDb = 18;

  for (let b = 0; b < 8; b++) {
    const isActive = activeBeams.has(b);
    ctx.beginPath();
    for (let deg = -88; deg <= 88; deg += 2) {
      const ph = (deg * Math.PI) / 180;
      // local vector: xl = cos(ph), yl = sin(ph), zl = 0 -> phys (fr.n*xl + fr.h*yl)
      const dx = Math.cos(ph) * fr.n.x + Math.sin(ph) * fr.h.x;
      const dy = Math.cos(ph) * fr.n.y + Math.sin(ph) * fr.h.y;
      const dz = Math.cos(ph) * fr.n.z + Math.sin(ph) * fr.h.z;

      const g = gainAisleBeam(dx, dy, dz, fr, b, taperMode, customPattern);
      const norm = Math.max(0, Math.min(1, (g - minDb) / (maxDb - minDb)));
      const rad = ((deg - 90) * Math.PI) / 180;
      const px = cx + Math.cos(rad) * norm * R;
      const py = cy + Math.sin(rad) * norm * R;
      if (deg === -88) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = isActive ? '#facc15' : 'rgba(34, 211, 238, 0.34)';
    ctx.lineWidth = isActive ? 2.2 : 1;
    ctx.stroke();
    if (isActive) {
      ctx.fillStyle = 'rgba(250, 204, 21, 0.16)';
      ctx.fill();
    }
  }

  // Nhãn các beam đang bật
  const activeTxt =
    activeBeams.size > 0
      ? 'Bật: ' +
        Array.from(activeBeams)
          .sort((a, b) => a - b)
          .map((b) => `B${b + 1}(${BUTLER_ANGLES_DEG[b]?.toFixed(0)}°)`)
          .join(' ')
      : '8 Beam Butler (±7.6°..±67.1°)';
  ctx.fillStyle = '#a5f3fc';
  ctx.textAlign = 'left';
  ctx.fillText(activeTxt, 6, 12);
  ctx.restore();
}

function buildSortedAisleSinr(res: SimResult): Float32Array {
  const vals: number[] = [];
  for (let i = 0; i < res.sinr.length; i++) {
    if (res.aisleMask[i]) vals.push(res.sinr[i]);
  }
  vals.sort((a, b) => a - b);
  return new Float32Array(vals);
}

/**
 * Vẽ biểu đồ CDF SINR (chuẩn báo cáo khoa học IEEE) cho kết quả hiện tại
 * và so sánh trực tiếp đường cong A (đối chứng) vs B (AisleBeam) nếu đã lưu.
 */
export function drawSinrCdfChart(
  canvas: HTMLCanvasElement,
  current: SimResult | null,
  snapA: { label: string; result: SimResult } | null,
  snapB: { label: string; result: SimResult } | null
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);

  const padL = 28;
  const padR = 8;
  const padT = 10;
  const padB = 18;
  const pw = W - padL - padR;
  const ph = H - padT - padB;

  const minX = -10;
  const maxX = 40;
  const xOf = (s: number) => padL + (Math.max(0, Math.min(1, (s - minX) / (maxX - minX)))) * pw;
  const yOf = (p: number) => padT + (1 - p) * ph;

  // Khung & lưới
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.18)';
  ctx.lineWidth = 1;
  ctx.strokeRect(padL, padT, pw, ph);

  // Vạch mốc SINR = 10 dB và CDF = 5%
  ctx.save();
  ctx.setLineDash([3, 3]);
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
  ctx.beginPath();
  ctx.moveTo(xOf(10), padT);
  ctx.lineTo(xOf(10), padT + ph);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
  ctx.beginPath();
  ctx.moveTo(padL, yOf(0.05));
  ctx.lineTo(padL + pw, yOf(0.05));
  ctx.stroke();
  ctx.restore();

  // Nhãn trục
  ctx.fillStyle = '#94a3b8';
  ctx.font = '9.5px ui-monospace, monospace';
  ctx.textAlign = 'center';
  for (const xVal of [-10, 0, 10, 20, 30, 40]) {
    ctx.fillText(`${xVal}`, xOf(xVal), H - 4);
  }
  ctx.textAlign = 'right';
  ctx.fillText('100%', padL - 3, padT + 7);
  ctx.fillText('50%', padL - 3, yOf(0.5) + 3);
  ctx.fillText('0%', padL - 3, padT + ph);

  const plotCurve = (res: SimResult, color: string, width = 2) => {
    const sorted = buildSortedAisleSinr(res);
    if (sorted.length < 2) return;
    ctx.beginPath();
    const step = Math.max(1, Math.floor(sorted.length / 80));
    for (let i = 0; i < sorted.length; i += step) {
      const px = xOf(sorted[i]);
      const py = yOf(i / (sorted.length - 1));
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.lineTo(xOf(sorted[sorted.length - 1]), yOf(1));
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  };

  if (snapA && snapB) {
    plotCurve(snapA.result, '#f97316', 1.8);
    plotCurve(snapB.result, '#22d3ee', 2.2);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#f97316';
    ctx.fillText('━ A', padL + 4, padT + 11);
    ctx.fillStyle = '#22d3ee';
    ctx.fillText('━ B', padL + 32, padT + 11);
  } else if (current) {
    plotCurve(current, '#22d3ee', 2.2);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#22d3ee';
    ctx.fillText('CDF SINR (dB)', padL + 4, padT + 11);
  }
}
