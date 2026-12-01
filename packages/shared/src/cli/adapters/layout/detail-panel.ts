import { displayWidth } from '../../core/display-width.js';

function displayValue(value: unknown): string {
  if (value === undefined || value === null || value === '') return '-';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function renderItem(item: unknown): string {
  if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
    return Object.values(item as Record<string, unknown>).map(displayValue).join(' ');
  }
  return displayValue(item);
}

export function formatDetailPanel(data: Record<string, unknown>, width = 80): string {
  const entries = Object.entries(data);
  const scalars = entries.filter(([, value]) => !Array.isArray(value));
  const lists = entries.filter(([, value]) => Array.isArray(value));
  const keyWidth = Math.max(0, ...scalars.map(([key]) => displayWidth(key)));
  const lines: string[] = [];
  for (const [key, value] of scalars) {
    const label = `${key}:`;
    const padded = label + ' '.repeat(Math.max(1, keyWidth + 1 - displayWidth(label)));
    const text = displayValue(value);
    if (displayWidth(padded) + displayWidth(text) > width) {
      lines.push(padded.trimEnd(), `  ${text}`);
    } else {
      lines.push(`${padded}${text}`);
    }
  }
  for (const [key, value] of lists) {
    const title = `${key.charAt(0).toUpperCase()}${key.slice(1)}:`;
    lines.push('', title, ...(value as unknown[]).map((item) => `  ${renderItem(item)}`));
  }
  return lines.join('\n');
}
