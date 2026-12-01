export type ShapeKind =
  | 'help'
  | 'status-list'
  | 'detail-panel'
  | 'data-table'
  | 'preview'
  | 'error'
  | 'group-tree'
  | 'progress-summary';

export interface HelpShape {
  kind: 'help';
  brief?: boolean;
}

export interface PlainShape {
  kind: Exclude<ShapeKind, 'help'>;
}

export type Shape = HelpShape | PlainShape;

export type ServiceState = 'running' | 'pairing' | 'degraded' | 'starting' | 'stopped';

export type StatusSymbol = Record<ServiceState, '✓' | '!' | '·' | '✗'>;

export const STATUS_SYMBOLS = {
  running: '✓',
  pairing: '!',
  degraded: '!',
  starting: '·',
  stopped: '✗',
} as const satisfies StatusSymbol;
