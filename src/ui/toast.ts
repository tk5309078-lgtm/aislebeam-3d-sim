/** Thông báo Toast kiểu high-tech thay cho alert() truyền thống */
export function showToast(message: string, kind: 'info' | 'success' | 'warn' = 'info'): void {
  let host = document.getElementById('toastHost');
  if (!host) {
    host = document.createElement('div');
    host.id = 'toastHost';
    host.className = 'toast-host';
    document.body.appendChild(host);
  }
  const el = document.createElement('div');
  el.className = `toast-item toast-${kind}`;
  el.textContent = message;
  host.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 250);
  }, 2800);
}

/** Bộ quay video WebM trực tiếp từ 3D canvas (dùng cho video vòng 1 & demo bán kết) */
export class CanvasVideoRecorder {
  private recorder: MediaRecorder | null = null;
  private chunks: BlobPart[] = [];
  private active = false;

  public isRecording(): boolean {
    return this.active;
  }

  public start(canvas: HTMLCanvasElement, onStop?: (ok: boolean) => void): boolean {
    if (this.active) return false;
    if (typeof MediaRecorder === 'undefined' || !canvas.captureStream) {
      showToast('Trình duyệt này chưa hỗ trợ quay video canvas.', 'warn');
      return false;
    }
    try {
      const stream = canvas.captureStream(30);
      const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : 'video/webm';
      this.chunks = [];
      this.recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_000_000 });
      this.recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) this.chunks.push(ev.data);
      };
      this.recorder.onstop = () => {
        this.active = false;
        const blob = new Blob(this.chunks, { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `aislebeam-demo-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.webm`;
        a.click();
        URL.revokeObjectURL(url);
        showToast('Đã lưu file video .webm!', 'success');
        onStop?.(true);
      };
      this.recorder.start();
      this.active = true;
      showToast('Đang quay video 3D (30 FPS)… Bấm lần nữa để dừng & tải về.', 'info');
      return true;
    } catch {
      showToast('Không thể khởi động trình quay video.', 'warn');
      return false;
    }
  }

  public stop(): void {
    if (this.recorder && this.active) {
      this.recorder.stop();
    }
  }
}
