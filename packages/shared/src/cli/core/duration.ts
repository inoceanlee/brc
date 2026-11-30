const DURATION_PATTERN = /^(\d+)(ms|s|m)?$/;
const UNIT_FACTORS = { ms: 1, s: 1000, m: 60000 } as const;
const INVALID_DURATION = 'Invalid duration. Use a positive integer followed by ms, s, or m, for example 500ms, 15s, or 2m.';

export function parseDurationMs(value: string): number {
  const match = DURATION_PATTERN.exec(value);
  if (!match) throw new Error(INVALID_DURATION);
  const unit = (match[2] ?? 'ms') as keyof typeof UNIT_FACTORS;
  const milliseconds = Number(match[1]) * UNIT_FACTORS[unit];
  if (!Number.isSafeInteger(milliseconds) || milliseconds <= 0) throw new Error(INVALID_DURATION);
  return milliseconds;
}
