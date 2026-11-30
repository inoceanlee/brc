/** Terminal progress primitives shared by the CLI and the release scripts. */
export const PROGRESS_FRAMES = ['|', '/', '-', '\\'] as const;

export const PROGRESS_REFRESH_INTERVAL_MS = 120;

export function progressFrame(index: number): string {
  return PROGRESS_FRAMES[Math.abs(index) % PROGRESS_FRAMES.length];
}

export function clearProgressLine(color: boolean, width = 0): string {
  if (color) return '\r\x1b[2K';
  const columns = Number.isFinite(width) ? Math.max(0, Math.trunc(width)) : 0;
  return '\r' + ' '.repeat(columns);
}

export function formatElapsed(elapsedMs: number): string {
  return (elapsedMs / 1000).toFixed(1) + 's';
}
