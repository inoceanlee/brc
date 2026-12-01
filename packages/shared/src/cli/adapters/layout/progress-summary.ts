export function formatProgressSummary(data: unknown): string {
  const counts = data !== null && typeof data === 'object' && !Array.isArray(data)
    ? data as Record<string, unknown>
    : {};
  const count = (key: string): number => typeof counts[key] === 'number' ? counts[key] as number : 0;
  return `summary: ${count('success')} success, ${count('failure')} failure, ${count('skipped')} skipped, ${count('cancelled')} cancelled`;
}
