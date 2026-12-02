import { displayWidth } from '../../core/display-width.js';
import { displayValue } from './value.js';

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
  const keyWidth = Math.max(0, ...scalars.map(([key]) => displayWidth(`${key}:`)));
  const lines: string[] = [];
  for (const [key, value] of scalars) {
    const label = `${key}:`;
    const padded = `${' '.repeat(keyWidth - displayWidth(label))}${label} `;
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
