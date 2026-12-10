import type { ProjectState } from '../types';

const MAX_HISTORY = 60;

export class UndoHistory {
  private past: string[] = [];
  private future: string[] = [];
  private current: string;

  constructor(initial: ProjectState) {
    this.current = JSON.stringify(initial);
  }

  push(state: ProjectState): void {
    const snap = JSON.stringify(state);
    if (snap === this.current) return;
    this.past.push(this.current);
    if (this.past.length > MAX_HISTORY) this.past.shift();
    this.current = snap;
    this.future = [];
  }

  canUndo(): boolean {
    return this.past.length > 0;
  }

  canRedo(): boolean {
    return this.future.length > 0;
  }

  undo(): ProjectState | null {
    if (!this.past.length) return null;
    this.future.push(this.current);
    this.current = this.past.pop()!;
    return JSON.parse(this.current) as ProjectState;
  }

  redo(): ProjectState | null {
    if (!this.future.length) return null;
    this.past.push(this.current);
    this.current = this.future.pop()!;
    return JSON.parse(this.current) as ProjectState;
  }

  reset(state: ProjectState): void {
    this.past = [];
    this.future = [];
    this.current = JSON.stringify(state);
  }
}

export function downloadProjectJson(state: ProjectState): void {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `aislebeam-project-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}
