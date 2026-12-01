import { displayWidth } from '../../core/display-width.js';
import { STATUS_SYMBOLS, type ServiceState } from '../../core/shape.js';

export interface StatusRow {
  name: string;
  state: ServiceState;
  detail?: string;
}

export function formatStatusList(rows: readonly StatusRow[]): string {
  const labels = rows.map((row) => `${STATUS_SYMBOLS[row.state]} ${row.state}`);
  const labelWidth = Math.max(0, ...labels.map((label) => displayWidth(label)));
  const nameWidth = Math.max(0, ...rows.map((row) => displayWidth(row.name)));
  return rows.map((row, index) => {
    const label = labels[index] + ' '.repeat(labelWidth - displayWidth(labels[index]));
    const name = row.name + ' '.repeat(nameWidth - displayWidth(row.name));
    const cells = [label, name];
    if (row.detail) cells.push(row.detail);
    return cells.join('  ').trimEnd();
  }).join('\n');
}
