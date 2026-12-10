import type { EvaluatedRobot } from '../iot/watchdog';
import type { ProjectState, SavedSnapshot, ScenarioId, SimResult } from '../types';

const DEFAULT_PROXY_URL =
  'https://script.google.com/macros/s/AKfycby3_n3PcynlJVqYIh2bFXkM5Eih6_kioaJrzcW2GwVjJdK91N17S6dyEvxXf7FAPvwRYw/exec';
const STORAGE_KEY_API = 'aislebeam_gemini_custom_key';
const STORAGE_KEY_MODEL = 'aislebeam_gemini_model';

export interface ChatbotContextSnapshot {
  project: ProjectState;
  currentSim: SimResult | null;
  snapA: SavedSnapshot | null;
  snapB: SavedSnapshot | null;
  iotActive: boolean;
  liveRobots: EvaluatedRobot[];
}

export interface ChatbotActions {
  switchScenario: (sc: ScenarioId) => void;
  setAntennaMode: (mode: 'aislebeam' | 'baseline' | 'both') => void;
  runQuickAB: () => void;
  setCameraPreset: (name: string) => void;
  toggleAutoOrbit: (on?: boolean) => void;
  toggleFollowAgv: (on?: boolean) => void;
  toggleLiveIot: (on?: boolean) => void;
  injectFault: () => void;
}

interface ChatTurn {
  role: 'user' | 'model';
  text: string;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Định dạng markdown gọn (in đậm, code inline, xuống dòng, bullet) */
function renderMiniMarkdown(text: string): string {
  const safe = escapeHtml(text);
  return safe
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code class="chat-code">$1</code>')
    .replace(/^\s*[-*]\s+(.+)$/gm, '• $1')
    .replace(/\n/g, '<br/>');
}

export class AiChatbotController {
  private history: ChatTurn[] = [];
  private busy = false;
  private customKey: string = localStorage.getItem(STORAGE_KEY_API) ?? '';
  private model: string = localStorage.getItem(STORAGE_KEY_MODEL) ?? 'gemini-2.5-flash';

  private drawerEl: HTMLElement;
  private msgListEl: HTMLElement;
  private inputEl: HTMLInputElement;
  private sendBtn: HTMLButtonElement;
  private statusEl: HTMLElement;
  private settingsPanel: HTMLElement;
  private keyInput: HTMLInputElement;
  private modelSelect: HTMLSelectElement;

  private getContext: () => ChatbotContextSnapshot;
  private actions: ChatbotActions;

  constructor(getContext: () => ChatbotContextSnapshot, actions: ChatbotActions) {
    this.getContext = getContext;
    this.actions = actions;

    this.drawerEl = document.getElementById('aiChatDrawer')!;
    this.msgListEl = document.getElementById('aiChatMessages')!;
    this.inputEl = document.getElementById('aiChatInput') as HTMLInputElement;
    this.sendBtn = document.getElementById('aiChatSend') as HTMLButtonElement;
    this.statusEl = document.getElementById('aiChatStatus')!;
    this.settingsPanel = document.getElementById('aiChatSettings')!;
    this.keyInput = document.getElementById('inpAiKey') as HTMLInputElement;
    this.modelSelect = document.getElementById('selAiModel') as HTMLSelectElement;

    this.keyInput.value = this.customKey;
    this.modelSelect.value = this.model;
    this.wireEvents();
    this.appendMessage(
      'model',
      'Xin chào! Mình là **Trợ lý AI AisleBeam5G**. Mình đọc trực tiếp thông số mô phỏng 3D, bảng KPI, và trạng thái Robot Live.\n\nBạn có thể hỏi phân tích kết quả RF, tối ưu góc chúc/vị trí anten, hoặc ra lệnh trực tiếp như *"chuyển sang phân xưởng"*, *"so sánh A/B"*, *"bật tự quay"*!'
    );
  }

  public toggle(open?: boolean): void {
    const isHidden = this.drawerEl.classList.contains('hidden');
    const nextOpen = open !== undefined ? open : isHidden;
    this.drawerEl.classList.toggle('hidden', !nextOpen);
    if (nextOpen) this.inputEl.focus();
  }

  private wireEvents(): void {
    document.getElementById('btnOpenAiChat')!.addEventListener('click', () => this.toggle());
    document.getElementById('btnAiFab')!.addEventListener('click', () => this.toggle());
    document.getElementById('btnCloseAiChat')!.addEventListener('click', () => this.toggle(false));

    document.getElementById('btnAiSettings')!.addEventListener('click', () => {
      this.settingsPanel.classList.toggle('hidden');
    });

    document.getElementById('btnAiSaveCfg')!.addEventListener('click', () => {
      this.customKey = this.keyInput.value.trim();
      this.model = this.modelSelect.value;
      localStorage.setItem(STORAGE_KEY_API, this.customKey);
      localStorage.setItem(STORAGE_KEY_MODEL, this.model);
      this.settingsPanel.classList.add('hidden');
      this.statusEl.textContent = this.customKey ? `API riêng (${this.model})` : `Trạm nhóm (${this.model})`;
    });

    document.getElementById('btnAiClear')!.addEventListener('click', () => {
      this.history = [];
      this.msgListEl.innerHTML = '';
      this.appendMessage('model', 'Đã bắt đầu cuộc trò chuyện mới. Bạn cần mình hỗ trợ gì?');
    });

    this.sendBtn.addEventListener('click', () => void this.handleSend());
    this.inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void this.handleSend();
      }
    });

    document.querySelectorAll('[data-ai-prompt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const prompt = (btn as HTMLElement).dataset.aiPrompt!;
        this.inputEl.value = prompt;
        void this.handleSend();
      });
    });
  }

  private appendMessage(role: 'user' | 'model', text: string, actionNote?: string): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = `chat-msg chat-${role}`;
    wrap.innerHTML =
      `<div class="chat-bubble">${renderMiniMarkdown(text)}</div>` +
      (actionNote ? `<div class="chat-action-pill">⚡ ${escapeHtml(actionNote)}</div>` : '');
    this.msgListEl.appendChild(wrap);
    this.msgListEl.scrollTop = this.msgListEl.scrollHeight;
    return wrap;
  }

  /** Thực thi nhanh lệnh điều khiển 3D nếu người dùng yêu cầu */
  private tryLocalAction(userText: string): string | null {
    const q = userText.toLowerCase();
    if (q.includes('phân xưởng') && (q.includes('chuyển') || q.includes('mở') || q.includes('xem'))) {
      this.actions.switchScenario('factory');
      return 'Đã chuyển sang mô hình Phân xưởng (96×48×12 m)';
    }
    if (q.includes('cảng') && (q.includes('chuyển') || q.includes('mở') || q.includes('xem'))) {
      this.actions.switchScenario('port');
      return 'Đã chuyển sang mô hình Cảng (300×200 m)';
    }
    if (q.includes('nhà kho') && (q.includes('chuyển') || q.includes('mở') || q.includes('về'))) {
      this.actions.switchScenario('warehouse');
      return 'Đã chuyển về mô hình Nhà kho (60×40×10 m)';
    }
    if (q.includes('so sánh') && (q.includes('a/b') || q.includes('cell') || q.includes('macro') || q.includes('nhanh'))) {
      this.actions.runQuickAB();
      return 'Đang chạy tự động So sánh nhanh A (Đối chứng) vs B (AisleBeam)';
    }
    if (q.includes('bật cell trần') || q.includes('chuyển sang cell trần')) {
      this.actions.setAntennaMode('baseline');
      return 'Đã chuyển sang chế độ Đối chứng (Cell trần / Macro)';
    }
    if (q.includes('bật aislebeam') || q.includes('chuyển sang aislebeam')) {
      this.actions.setAntennaMode('aislebeam');
      return 'Đã chuyển sang chế độ AisleBeam';
    }
    if (q.includes('tự quay') || q.includes('cinema')) {
      this.actions.toggleAutoOrbit(true);
      return 'Đã bật chế độ Tự quay Cinema';
    }
    if (q.includes('theo xe') || q.includes('bám theo agv') || q.includes('theo agv')) {
      this.actions.toggleFollowAgv(true);
      return 'Đã bật camera bám theo xe #1';
    }
    if (q.includes('mặt bằng')) {
      this.actions.setCameraPreset('plan');
      return 'Đã chuyển sang góc nhìn Mặt bằng 2D';
    }
    if (q.includes('test lỗi') || q.includes('giả lập lỗi')) {
      this.actions.injectFault();
      return 'Đã kích hoạt giả lập lỗi Robot (5 giây)';
    }
    if (q.includes('bật live iot') || q.includes('bật demo iot')) {
      this.actions.toggleLiveIot(true);
      return 'Đã bật giám sát Robot Live IoT';
    }
    return null;
  }

  private buildSystemPrompt(): string {
    const snap = this.getContext();
    const { project, currentSim, snapA, snapB, iotActive, liveRobots } = snap;
    const kpi = currentSim?.kpi;
    const enabledAnts = project.antennas.filter((a) => a.enabled);
    const faults = liveRobots.filter((r) => r.effectiveStatus === 'UNSTABLE');

    const lines = [
      'Bạn là Trợ lý Kỹ sư RF & IoT tích hợp trong phần mềm 3D AisleBeam5G Studio (dự án REV WIC 2026: mảng 2×8, 3.8 GHz, 100 MHz, Butler 8×8, 8 beam ±7.6/±23.2/±41.1/±67.1°, taper B [0.8,0.8,1,1,1,1,0.8,0.8]).',
      'Trả lời ngắn gọn, chính xác, bằng tiếng Việt, bám sát số liệu hiện tại bên dưới (KHÔNG bịa số):',
      `- Kịch bản hiện tại: ${project.name} (${project.warehouse.width}×${project.warehouse.depth}×${project.warehouse.height} m, ngoài trời: ${project.warehouse.outdoor ? 'có' : 'không'})`,
      `- Chế độ anten: ${project.activeAntennaMode} (${enabledAnts.length} nút đang bật: ${enabledAnts.map((a) => `${a.id}@(${a.x},${a.y},${a.z}m, tilt=${a.downtiltDeg}°)`).join(', ')})`,
      `- Thông số kênh: xuyên kệ ${project.simParams.rackPenetrationDb} dB, lưới ${project.simParams.gridStepM} m, taper=${project.simParams.useCustomPattern ? 'CSV HFSS' : project.simParams.taperMode} (loss ${project.simParams.circuitLossDb} dB)`,
    ];

    if (kpi) {
      lines.push(
        `- KPI hiện tại (${kpi.modeLabel}): Phủ SINR>10 dB = ${kpi.covSinr10Pct.toFixed(1)}%, SINR 5% = ${kpi.sinrP5Db.toFixed(1)} dB, SINR trung vị = ${kpi.sinrMedDb.toFixed(1)} dB, Tput 5% (${kpi.vehicleCount} xe) = ${kpi.tputP5Agv30Mbps.toFixed(1)} Mbps, đạt ≥5 Mbps = ${kpi.agv30PctGe5Mbps.toFixed(1)}%.`
      );
    }
    if (snapA && snapB) {
      lines.push(
        `- So sánh A/B: A (${snapA.label}) phủ ${snapA.result.kpi.covSinr10Pct.toFixed(1)}% / SINR5% ${snapA.result.kpi.sinrP5Db.toFixed(1)} dB vs B (${snapB.label}) phủ ${snapB.result.kpi.covSinr10Pct.toFixed(1)}% / SINR5% ${snapB.result.kpi.sinrP5Db.toFixed(1)} dB.`
      );
    }
    if (iotActive) {
      lines.push(
        `- Live IoT Telemetry: đang giám sát ${liveRobots.length} robot, có ${faults.length} lỗi (${faults.map((f) => `${f.id}: ${f.faultCause}`).join('; ') || 'tất cả ổn định'}).`
      );
    }
    return lines.join('\n');
  }

  /** Phản hồi cục bộ khi không có mạng / hết quota Gemini */
  private buildOfflineFallback(userText: string): string {
    const snap = this.getContext();
    const kpi = snap.currentSim?.kpi;
    const q = userText.toLowerCase();

    if (q.includes('robot') || q.includes('iot') || q.includes('lỗi')) {
      if (!snap.iotActive) {
        return 'Chế độ **Live IoT** đang tắt. Bạn bấm **▶ Bật Demo** hoặc **☁️ Live IoT** để bắt đầu theo dõi Throughput, Packet Loss và Watchdog 500 ms.';
      }
      const bad = snap.liveRobots.filter((r) => r.effectiveStatus === 'UNSTABLE');
      return bad.length
        ? `Đang có **${bad.length} robot gặp sự cố**: ${bad.map((b) => `**${b.id}** (${b.faultCause}, ${b.data.throughput_mbps.toFixed(1)} Mbps)`).join('; ')}.`
        : `Tất cả **${snap.liveRobots.length} robot** đang hoạt động ổn định (không có cảnh báo Watchdog).`;
    }

    if (kpi) {
      return (
        `**Phân tích nhanh (${kpi.modeLabel}):**\n` +
        `- Phủ SINR > 10 dB: **${kpi.covSinr10Pct.toFixed(1)}%** (mục tiêu > 85%)\n` +
        `- SINR 5% xấu nhất: **${kpi.sinrP5Db.toFixed(1)} dB** (trung vị **${kpi.sinrMedDb.toFixed(1)} dB**)\n` +
        `- Thông lượng 5% (${kpi.vehicleCount} xe): **${kpi.tputP5Agv30Mbps.toFixed(1)} Mbps** (${kpi.agv30PctGe5Mbps.toFixed(1)}% đạt ≥ 5 Mbps)\n` +
        `*(Hiện không gọi được Gemini online — đang trả lời bằng bộ phân tích cục bộ.)*`
      );
    }
    return 'Mình đang ở chế độ cục bộ. Bạn có thể bấm **▶ Mô phỏng** để tính KPI hoặc thử các lệnh nhanh như *"chuyển sang phân xưởng"*, *"so sánh A/B"*.';
  }

  private async callGemini(userText: string): Promise<string> {
    const contents = [
      ...this.history.slice(-10).map((t) => ({ role: t.role, parts: [{ text: t.text }] })),
      { role: 'user', parts: [{ text: userText }] },
    ];
    const body = {
      systemInstruction: { parts: [{ text: this.buildSystemPrompt() }] },
      contents,
      generationConfig: { temperature: 0.45, maxOutputTokens: 700 },
    };

    // 1. Dùng API Key riêng nếu người dùng nhập trong ⚙︎
    if (this.customKey) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent?key=${encodeURIComponent(this.customKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      const txt = json?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (txt) return txt;
      throw new Error(json?.error?.message ?? `HTTP ${res.status}`);
    }

    // 2. Dùng trạm Google Apps Script miễn phí chung của nhóm AisleBeam5G
    const res = await fetch(DEFAULT_PROXY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        app: 'aislebeam-tracker',
        op: 'generate',
        model: this.model,
        body,
      }),
    });
    const wrapped = await res.json();
    const txt = wrapped?.data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (txt) return txt;
    throw new Error(wrapped?.error?.message ?? wrapped?.data?.error?.message ?? 'Không nhận được phản hồi Gemini');
  }

  private async handleSend(): Promise<void> {
    const text = this.inputEl.value.trim();
    if (!text || this.busy) return;
    this.inputEl.value = '';
    this.busy = true;
    this.sendBtn.disabled = true;

    this.appendMessage('user', text);
    const actionNote = this.tryLocalAction(text);

    const typingEl = this.appendMessage('model', 'Đang suy nghĩ…');
    this.statusEl.textContent = 'Đang gọi AI…';

    try {
      const reply = await this.callGemini(text);
      typingEl.remove();
      this.appendMessage('model', reply, actionNote ?? undefined);
      this.history.push({ role: 'user', text }, { role: 'model', text: reply });
      this.statusEl.textContent = this.customKey ? `API riêng (${this.model})` : `Gemini (${this.model})`;
    } catch {
      typingEl.remove();
      const fallback = this.buildOfflineFallback(text);
      this.appendMessage('model', fallback, actionNote ?? undefined);
      this.statusEl.textContent = 'Chế độ cục bộ';
    } finally {
      this.busy = false;
      this.sendBtn.disabled = false;
      this.inputEl.focus();
    }
  }
}
