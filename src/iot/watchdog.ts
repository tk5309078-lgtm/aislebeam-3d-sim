import { classifyLinkStatus, type RobotLinkStatus, type RobotTelemetry } from './firebaseBridge';

export interface ActiveFault {
  robotId: string;
  cause: string;
  timestampStr: string;
  throughputMbps: number;
  packetLossPct: number;
}

export interface AlertLogEntry {
  time: string;
  robotId: string;
  cause: string;
  detail: string;
}

export interface EvaluatedRobot {
  id: string;
  data: RobotTelemetry;
  effectiveStatus: RobotLinkStatus;
  faultCause: string | null;
  ageMs: number;
}

export class TelemetryWatchdog {
  private latestRobots: Record<string, RobotTelemetry> = {};
  private prevFaultState = new Map<string, string>();
  private alertHistory: AlertLogEntry[] = [];
  private muted = true; // mặc định tắt tiếng cho đến khi người dùng bật Unmute (tránh bị chặn autoplay)
  private audioCtx: AudioContext | null = null;
  private timer: number | null = null;
  private onUpdate: (
    evaluated: EvaluatedRobot[],
    activeFaults: ActiveFault[],
    history: AlertLogEntry[]
  ) => void;

  constructor(
    onUpdate: (evaluated: EvaluatedRobot[], activeFaults: ActiveFault[], history: AlertLogEntry[]) => void
  ) {
    this.onUpdate = onUpdate;
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(m: boolean): void {
    this.muted = m;
    if (!m && !this.audioCtx) {
      const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtor) this.audioCtx = new AudioCtor();
    }
  }

  public ingest(robots: Record<string, RobotTelemetry>): void {
    this.latestRobots = robots;
  }

  public clear(): void {
    this.latestRobots = {};
    this.prevFaultState.clear();
  }

  public clearHistory(): void {
    this.alertHistory = [];
    this.evaluate();
  }

  public start(): void {
    if (this.timer !== null) return;
    this.timer = window.setInterval(() => this.evaluate(), 500);
  }

  public stop(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  private playAlertBeep(): void {
    if (this.muted) return;
    try {
      if (!this.audioCtx) {
        const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtor) this.audioCtx = new AudioCtor();
      }
      if (!this.audioCtx) return;
      if (this.audioCtx.state === 'suspended') void this.audioCtx.resume();

      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(880, this.audioCtx.currentTime);
      osc.frequency.setValueAtTime(660, this.audioCtx.currentTime + 0.1);
      gain.gain.setValueAtTime(0.14, this.audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this.audioCtx.currentTime + 0.24);
      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start();
      osc.stop(this.audioCtx.currentTime + 0.25);
    } catch {
      // ignore audio context errors
    }
  }

  public evaluate(): void {
    const now = Date.now();
    const timeStr = new Date(now).toTimeString().slice(0, 8);
    const evaluated: EvaluatedRobot[] = [];
    const activeFaults: ActiveFault[] = [];
    let newIncidentTriggered = false;

    const ids = Object.keys(this.latestRobots).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    for (const id of ids) {
      const r = this.latestRobots[id];
      const ageMs = Math.max(0, now - r.updated_at);
      let cause: string | null = null;
      let effStatus: RobotLinkStatus = classifyLinkStatus(r.throughput_mbps, r.packet_loss_pct);

      if (ageMs > 1500) {
        effStatus = 'UNSTABLE';
        cause = 'Connection Timeout (>1.5s)';
      } else if (r.throughput_mbps < 5) {
        effStatus = 'UNSTABLE';
        cause = 'Throughput Drop (<5 Mbps)';
      } else if (r.packet_loss_pct > 10) {
        effStatus = 'UNSTABLE';
        cause = 'High Packet Loss (>10%)';
      } else if (r.status === 'UNSTABLE') {
        effStatus = 'UNSTABLE';
        cause = 'Link Unstable';
      }

      if (effStatus === 'UNSTABLE' && cause) {
        activeFaults.push({
          robotId: id,
          cause,
          timestampStr: timeStr,
          throughputMbps: r.throughput_mbps,
          packetLossPct: r.packet_loss_pct,
        });

        const prevCause = this.prevFaultState.get(id);
        if (prevCause !== cause) {
          this.prevFaultState.set(id, cause);
          newIncidentTriggered = true;
          this.alertHistory.unshift({
            time: timeStr,
            robotId: id,
            cause,
            detail: `${r.throughput_mbps.toFixed(1)} Mbps · Loss ${r.packet_loss_pct.toFixed(1)}%`,
          });
          if (this.alertHistory.length > 50) this.alertHistory.pop();
        }
      } else {
        this.prevFaultState.delete(id);
      }

      evaluated.push({ id, data: r, effectiveStatus: effStatus, faultCause: cause, ageMs });
    }

    if (newIncidentTriggered) {
      this.playAlertBeep();
    }

    this.onUpdate(evaluated, activeFaults, this.alertHistory);
  }
}
