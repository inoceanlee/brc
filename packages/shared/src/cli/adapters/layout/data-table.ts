import { displayWidth } from '../../core/display-width.js';

export function isTableData(data: unknown): data is Record<string, unknown>[] {
  return Array.isArray(data) && data.length > 0
    && data.every((item) => item !== null && typeof item === 'object' && !Array.isArray(item));
}

function padToWidth(text: string, width: number): string {
  return text + ' '.repeat(Math.max(0, width - displayWidth(text)));
}

function displayValue(item: unknown): string {
  if (item === undefined || item === null || item === '') return '-';
  return typeof item === 'object' ? JSON.stringify(item) : String(item);
}

function formatCards(rows: Record<string, unknown>[], keys: string[]): string {
  return rows.map((row) => {
    const title = keys[0] ? displayValue(row[keys[0]]) : '';
    const lines = [title];
    for (const key of keys.slice(1)) lines.push(`  ${key}: ${displayValue(row[key])}`);
    return lines.join('\n');
  }).join('\n\n');
}

export function formatDataTable(data: unknown, width = 80): string {
  if (!isTableData(data)) return displayValue(data);
  const rows = data;
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const values = rows.map((row) => keys.map((key) => displayValue(row[key])));
  const widths = keys.map((key, index) => Math.max(displayWidth(key), ...values.map((row) => displayWidth(row[index]))));
  const totalWidth = widths.reduce((sum, value) => sum + value, 0) + (keys.length - 1) * 2;
  if (totalWidth > width) return formatCards(rows, keys);
  const header = keys.map((key, index) => padToWidth(key, widths[index])).join('  ').trimEnd();
  const lines = values.map((row) => row.map((value, index) => padToWidth(value, widths[index])).join('  ').trimEnd());
  return [header, ...lines].join('\n');
}
