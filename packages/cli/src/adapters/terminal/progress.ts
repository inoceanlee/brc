import { clearProgressLine, displayWidth, formatProgressSummary, PROGRESS_REFRESH_INTERVAL_MS, progressFrame } from 'brc-shared';
import type { TraefikProgressEvent } from '../traefik/manager.js';

const MAX_PENDING_STAGE_LINES = 64;

interface ProgressOutput {
  readonly isTTY?: boolean;
  write(text: string, callback?: (error?: Error | null) => void): unknown;
  on?(event: 'error', listener: (error: Error) => void): unknown;
  once?(event: 'drain', listener: () => void): unknown;
}

export interface TraefikProgressOptions {
  color?: boolean;
  enabled?: boolean;
}

export class TraefikProgress {
  private timer?: NodeJS.Timeout;
  private current?: TraefikProgressEvent;
  private percent?: number;
  private completed?: number;
  private total?: number;
  private frame = 0;
  private renderedWidth = 0;
  private failed = false;
  private interrupted = false;
  private blocked = false;
  private pending?: string;
  private readonly pendingLines: string[] = [];
  private inFlight = 0;
  private settled?: () => void;
  private successCount = 0;
  private failureCount = 0;
  private skippedCount = 0;
  private cancelledCount = 0;
  private stageTerminal = true;
  private finished = false;
  private readonly color: boolean;
  private readonly enabled: boolean;

  constructor(
    private readonly output: ProgressOutput = process.stderr,
    options: TraefikProgressOptions = {},
  ) {
    this.color = options.color ?? true;
    this.enabled = options.enabled ?? true;
    this.output.on?.('error', () => {
      this.failed = true;
      this.blocked = false;
      this.pending = undefined;
      this.pendingLines.length = 0;
      this.settled?.();
    });
  }

  report(event: TraefikProgressEvent): void {
    if (this.interrupted || this.finished || !this.enabled) return;
    const sameStage = this.current?.operation === event.operation && this.current.stage === event.stage;
    if (event.status === 'started') {
      if (!sameStage) {
        if (this.current && !this.stageTerminal) this.skippedCount += 1;
        this.stageTerminal = false;
        this.stop();
        this.current = event;
        this.percent = undefined;
        this.completed = undefined;
        this.total = undefined;
        if (!this.output.isTTY) {
          this.write(`Traefik ${event.operation}: ${event.stage}\n`);
          return;
        }
        this.timer = setInterval(() => this.render(), PROGRESS_REFRESH_INTERVAL_MS);
        this.timer.unref();
        this.render();
      }
      if (this.output.isTTY && event.completedBytes !== undefined && event.totalBytes !== undefined
        && Number.isSafeInteger(event.totalBytes) && event.totalBytes > 0
        && Number.isSafeInteger(event.completedBytes) && event.completedBytes >= 0 && event.completedBytes <= event.totalBytes) {
        const percent = Math.floor(event.completedBytes * 100 / event.totalBytes);
        this.percent = Math.max(this.percent ?? 0, percent);
        this.completed = Math.max(this.completed ?? 0, event.completedBytes);
        this.total = event.totalBytes;
      }
    } else if (sameStage) {
      if (this.output.isTTY && event.status === 'completed' && event.completedBytes !== undefined
        && event.totalBytes !== undefined && event.totalBytes > 0 && event.completedBytes === event.totalBytes) {
        this.percent = 100;
        this.completed = event.totalBytes;
        this.total = event.totalBytes;
        this.render();
      }
      if (event.status === 'completed') this.successCount += 1;
      if (event.status === 'failed') this.failureCount += 1;
      this.stageTerminal = true;
      this.stop();
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
      this.write(clearProgressLine(this.color, this.renderedWidth) + (this.color ? '' : '\r'));
      this.renderedWidth = 0;
    }
    this.current = undefined;
    this.percent = undefined;
    this.completed = undefined;
    this.total = undefined;
  }

  async stopAndWait(): Promise<void> {
    if (this.current && !this.stageTerminal) {
      this.cancelledCount += 1;
      this.stageTerminal = true;
    }
    this.interrupted = true;
    this.stop();
    if (this.failed || (!this.blocked && this.pending === undefined && this.pendingLines.length === 0 && this.inFlight === 0)) return;
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(finish, 250);
      const self = this;
      function finish() {
        clearTimeout(timeout);
        self.settled = undefined;
        resolve();
      }
      this.settled = () => {
        if (this.failed || (!this.blocked && this.pending === undefined && this.pendingLines.length === 0 && this.inFlight === 0)) finish();
      };
      this.settled();
    });
  }

  finish(): void {
    if (this.finished || !this.enabled) return;
    this.finished = true;
    this.interrupted = true;
    const total = this.successCount + this.failureCount + this.skippedCount + this.cancelledCount;
    this.stop();
    if (this.failed || total === 0) return;
    this.write(formatProgressSummary({
      success: this.successCount,
      failure: this.failureCount,
      skipped: this.skippedCount,
      cancelled: this.cancelledCount,
    }) + '\n');
  }

  private render(): void {
    if (!this.current) return;
    const spinner = progressFrame(this.frame++);
    const count = this.total === undefined ? '' : ` ${this.completed}/${this.total}`;
    const percent = this.percent === undefined ? '' : ` ${this.percent}%`;
    const line = `${spinner} Traefik ${this.current.operation}: ${this.current.stage}${count}${percent}`;
    this.write(`${clearProgressLine(this.color, this.renderedWidth)}${this.color ? '' : '\r'}${line}`);
    this.renderedWidth = displayWidth(line);
  }

  private write(text: string): void {
    if (this.failed) return;
    if (this.blocked) {
      if (this.output.isTTY) {
        this.pending = text;
      } else if (this.pendingLines.length < MAX_PENDING_STAGE_LINES) {
        this.pendingLines.push(text);
      } else {
        this.failed = true;
        this.pendingLines.length = 0;
        this.settled?.();
      }
      return;
    }
    try {
      this.inFlight++;
      const accepted = this.output.write(text, (error) => {
        this.inFlight--;
        if (error) {
          this.failed = true;
          this.pending = undefined;
          this.pendingLines.length = 0;
          this.blocked = false;
        }
        this.settled?.();
      });
      if (accepted === false && this.output.once) {
        this.blocked = true;
        this.output.once('drain', () => {
          this.blocked = false;
          const pending = this.pending;
          this.pending = undefined;
          if (pending !== undefined) this.write(pending);
          while (!this.blocked && !this.failed && this.pendingLines.length > 0) {
            this.write(this.pendingLines.shift()!);
          }
          this.settled?.();
        });
      }
    } catch {
      this.failed = true;
      this.inFlight = 0;
      this.pending = undefined;
      this.pendingLines.length = 0;
      this.blocked = false;
      this.settled?.();
    }
  }
}

export function installProgressInterruptHandler(progress: TraefikProgress): () => void {
  const interrupt = async () => {
    await progress.stopAndWait();
    process.removeListener('SIGINT', interrupt);
    if (process.platform === 'win32') process.exit(0xC000013A);
    process.kill(process.pid, 'SIGINT');
  };
  process.once('SIGINT', interrupt);
  return () => process.removeListener('SIGINT', interrupt);
}
