export type RobotLinkStatus = 'STABLE' | 'DEGRADED' | 'UNSTABLE';

export interface RobotTelemetry {
  throughput_mbps: number;
  packet_loss_pct: number;
  rssi_dbm: number;
  status: RobotLinkStatus;
  updated_at: number; // Unix timestamp (seconds or ms normalized to ms)
}

export interface BeamsTelemetry {
  ANT_1?: number;
  ANT_2?: number;
  ANT_3?: number;
  [key: string]: number | undefined;
}

export interface WarehouseKpiPayload {
  beams: BeamsTelemetry;
  robots: Record<string, RobotTelemetry>;
}

export type BridgeMode = 'demo' | 'firebase';

const STORAGE_URL_KEY = 'aislebeam_firebase_db_url';
const DEMO_ROBOT_IDS = ['Robot_01', 'Robot_02', 'Robot_03', 'Robot_04', 'Robot_05', 'Robot_06'];

/** Chuẩn hoá timestamp về milliseconds */
export function normalizeTsMs(ts: number | undefined): number {
  if (!ts || !Number.isFinite(ts)) return Date.now();
  return ts < 1e12 ? ts * 1000 : ts;
}

/** Phân loại trạng thái chuẩn: Green >=20 Mbps & <1% loss; Amber 5..20 or 1..10%; Red <5 or >10% */
export function classifyLinkStatus(tputMbps: number, lossPct: number): RobotLinkStatus {
  if (tputMbps < 5 || lossPct > 10) return 'UNSTABLE';
  if (tputMbps < 20 || lossPct >= 1) return 'DEGRADED';
  return 'STABLE';
}

export class FirebaseKpiBridge {
  private mode: BridgeMode = 'demo';
  private dbUrl: string = localStorage.getItem(STORAGE_URL_KEY) ?? '';
  private demoTimer: number | null = null;
  private unsubFirebase: (() => void) | null = null;
  private onData: (data: WarehouseKpiPayload) => void;
  private onStatus: (connected: boolean, label: string) => void;
  private demoTick = 0;
  private injectedFault: { robotId: string; type: 'drop' | 'loss' | 'timeout'; untilMs: number } | null = null;

  constructor(
    onData: (data: WarehouseKpiPayload) => void,
    onStatus: (connected: boolean, label: string) => void
  ) {
    this.onData = onData;
    this.onStatus = onStatus;
  }

  public getMode(): BridgeMode {
    return this.mode;
  }

  public getDatabaseUrl(): string {
    return this.dbUrl;
  }

  public setDatabaseUrl(url: string): void {
    this.dbUrl = url.trim().replace(/\/+$/, '');
    localStorage.setItem(STORAGE_URL_KEY, this.dbUrl);
  }

  /** Kích hoạt lỗi giả lập 5 giây ở Demo Mode để kiểm tra Alert Banner + Watchdog + Beep */
  public injectDemoFault(type: 'drop' | 'loss' | 'timeout' = 'drop'): void {
    const robotId = DEMO_ROBOT_IDS[Math.floor(Math.random() * DEMO_ROBOT_IDS.length)];
    this.injectedFault = { robotId, type, untilMs: Date.now() + 5000 };
  }

  public start(mode: BridgeMode): void {
    this.stop();
    this.mode = mode;
    if (mode === 'firebase') {
      void this.connectFirebase();
    } else {
      this.startDemoLoop();
    }
  }

  public stop(): void {
    if (this.demoTimer !== null) {
      window.clearInterval(this.demoTimer);
      this.demoTimer = null;
    }
    if (this.unsubFirebase) {
      this.unsubFirebase();
      this.unsubFirebase = null;
    }
  }

  private startDemoLoop(): void {
    this.onStatus(true, 'Demo Mode');
    const emit = () => {
      this.demoTick++;
      const nowMs = Date.now();
      const t = this.demoTick * 0.25;

      // 3 góc beam quét theo 8 hướng Butler (-67° .. +67°)
      const butler = [-67.1, -41.1, -23.2, -7.6, 7.6, 23.2, 41.1, 67.1];
      const beams: BeamsTelemetry = {
        ANT_1: butler[Math.floor(t) % 8],
        ANT_2: butler[(Math.floor(t * 0.8) + 3) % 8],
        ANT_3: butler[(Math.floor(t * 1.1) + 5) % 8],
      };

      const robots: Record<string, RobotTelemetry> = {};
      for (let i = 0; i < DEMO_ROBOT_IDS.length; i++) {
        const id = DEMO_ROBOT_IDS[i];
        let tput = 26 + Math.sin(t * 0.7 + i * 1.3) * 10 + (Math.random() - 0.5) * 3;
        let loss = Math.max(0, 0.2 + Math.sin(t * 0.4 + i) * 0.35);
        let rssi = -56 - Math.abs(Math.sin(t * 0.5 + i)) * 12;
        let updatedAt = nowMs;

        // Thỉnh thoảng tạo 1 robot DEGRADED tự nhiên để bảng telemetry sinh động
        if (i === 2 && Math.sin(t * 0.35) > 0.55) {
          tput = 11.4 + Math.random() * 4;
          loss = 2.8 + Math.random() * 2;
          rssi = -73;
        }

        // Lỗi giả lập theo nút Test Fault
        if (this.injectedFault && this.injectedFault.robotId === id && nowMs < this.injectedFault.untilMs) {
          if (this.injectedFault.type === 'drop') {
            tput = 2.1 + Math.random() * 1.2;
            loss = 4.5;
            rssi = -84;
          } else if (this.injectedFault.type === 'loss') {
            tput = 9.2;
            loss = 18.5 + Math.random() * 5;
            rssi = -81;
          } else {
            // Timeout: đóng băng updated_at lùi 3 giây
            updatedAt = nowMs - 3000;
          }
        }

        const status = classifyLinkStatus(tput, loss);
        robots[id] = {
          throughput_mbps: Number(Math.max(0, tput).toFixed(1)),
          packet_loss_pct: Number(Math.max(0, loss).toFixed(2)),
          rssi_dbm: Number(rssi.toFixed(1)),
          status,
          updated_at: updatedAt,
        };
      }

      this.onData({ beams, robots });
    };

    emit();
    this.demoTimer = window.setInterval(emit, 250);
  }

  private async connectFirebase(): Promise<void> {
    if (!this.dbUrl || !this.dbUrl.startsWith('https://')) {
      this.onStatus(false, 'Thiếu URL Firebase');
      return;
    }
    this.onStatus(false, 'Đang kết nối Firebase…');

    try {
      const appUrl = 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
      const dbUrlMod = 'https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js';
      const [{ initializeApp, getApps }, { getDatabase, ref, onValue }] = await Promise.all([
        import(/* @vite-ignore */ appUrl),
        import(/* @vite-ignore */ dbUrlMod),
      ]);

      const appName = `aislebeam-rtdb-${btoa(this.dbUrl).slice(0, 10)}`;
      const existing = getApps().find((a: { name: string }) => a.name === appName);
      const app = existing ?? initializeApp({ databaseURL: this.dbUrl }, appName);
      const db = getDatabase(app);
      const kpiRef = ref(db, '/warehouse_kpi');

      const unsub = onValue(
        kpiRef,
        (snapshot: { val: () => unknown }) => {
          const raw = (snapshot.val() ?? {}) as Partial<WarehouseKpiPayload>;
          const beams: BeamsTelemetry = raw.beams ?? {};
          const robots: Record<string, RobotTelemetry> = {};
          if (raw.robots && typeof raw.robots === 'object') {
            for (const [id, r] of Object.entries(raw.robots)) {
              if (!r) continue;
              const tput = Number(r.throughput_mbps ?? 0);
              const loss = Number(r.packet_loss_pct ?? 0);
              robots[id] = {
                throughput_mbps: tput,
                packet_loss_pct: loss,
                rssi_dbm: Number(r.rssi_dbm ?? -90),
                status: r.status ?? classifyLinkStatus(tput, loss),
                updated_at: normalizeTsMs(r.updated_at),
              };
            }
          }
          this.onStatus(true, 'Firebase Live');
          this.onData({ beams, robots });
        },
        (err: Error) => {
          this.onStatus(false, `Lỗi Firebase: ${err.message.slice(0, 28)}`);
        }
      );

      this.unsubFirebase = unsub;
    } catch (err) {
      this.onStatus(false, `Lỗi tải SDK: ${(err as Error).message.slice(0, 24)}`);
    }
  }
}
