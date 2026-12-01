function previewValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '-';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function previewEntry(change: unknown): { action: string; text: string } {
  if (change === null || typeof change !== 'object' || Array.isArray(change)) {
    return { action: 'change', text: previewValue(change) };
  }
  const item = change as Record<string, unknown>;
  const action = typeof item.action === 'string' ? item.action : 'change';
  if (typeof item.target === 'string') return { action, text: item.target };
  if (typeof item.key === 'string') return { action, text: `${item.key}: ${previewValue(item.from)} -> ${previewValue(item.to)}` };
  return { action, text: previewValue(change) };
}

export function isPreviewData(data: unknown): data is Record<string, unknown> & { changes: unknown[] } {
  return data !== null && typeof data === 'object' && !Array.isArray(data)
    && (data as Record<string, unknown>).preview === true
    && Array.isArray((data as Record<string, unknown>).changes);
}

function summaryCounts(data: Record<string, unknown> & { changes: unknown[] }): string[] {
  const summary = data.summary;
  if (summary !== null && typeof summary === 'object' && !Array.isArray(summary)) {
    const entries = Object.entries(summary as Record<string, unknown>);
    if (entries.length) return entries.map(([action, count]) => `${action} ${previewValue(count)}`);
  }
  const counts = new Map<string, number>();
  for (const change of data.changes) {
    const { action } = previewEntry(change);
    counts.set(action, (counts.get(action) ?? 0) + 1);
  }
  return [...counts].map(([action, count]) => `${action} ${count}`);
}

export function formatPreview(data: Record<string, unknown> & { changes: unknown[] }): string {
  if (data.changes.length === 0 && typeof data.empty === 'string') return data.empty;
  const heading = typeof data.command === 'string'
    ? data.command
    : `${data.changes.length} change${data.changes.length === 1 ? '' : 's'}`;
  const lines = [`preview: ${heading}`];
  const summary = summaryCounts(data);
  if (summary.length) lines.push(`summary: ${summary.join(', ')}`);
  const groups = new Map<string, string[]>();
  for (const change of data.changes) {
    const { action, text } = previewEntry(change);
    groups.set(action, [...(groups.get(action) ?? []), text]);
  }
  for (const [action, entries] of groups) {
    lines.push(`${action}:`);
    for (const entry of entries) lines.push(`  - ${entry}`);
  }
  if (groups.size === 0) lines.push('No changes.');
  return lines.join('\n');
}
