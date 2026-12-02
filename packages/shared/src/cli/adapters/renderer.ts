import { formatDataTable, formatDetailPanel, formatErrorBlock, formatGroupTree, formatHelp, formatPreview, formatProgressSummary, formatStatusList, isPreviewData, isTableData } from './layout/index.js';
import type { CliExitCode, CliResult } from '../core/result.js';
import type { Shape } from '../core/shape.js';
import type { HelpData, StatusRow } from './layout/index.js';

export type CliOutputFormat = 'table' | 'plain' | 'json' | 'yaml';

export interface CliRenderOptions {
  format: CliOutputFormat;
  quiet?: boolean;
  verbose?: boolean;
  debug?: boolean;
  width?: number;
  stringifyYaml?: (data: unknown) => string;
}

export interface CliStreams {
  stdout(text: string): void;
  stderr(text: string): void;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function plainRecordLine(record: Record<string, unknown>): string {
  return Object.values(record)
    .filter((value) => value !== null && value !== undefined)
    .map((value) => isPlainRecord(value) || Array.isArray(value) ? formatPlain(value).replace(/\n/g, ' ') : String(value))
    .join(' ');
}

function plainLines(data: unknown): string[] {
  if (data === undefined || data === null) return [];
  if (typeof data !== 'object') return [String(data)];
  if (Array.isArray(data)) {
    return data.flatMap((item) => isPlainRecord(item) ? [plainRecordLine(item)] : plainLines(item));
  }
  return Object.entries(data).flatMap(([key, value]) => {
    if (Array.isArray(value)) return plainLines(value);
    if (isPlainRecord(value)) return [`${key}:`, ...plainLines(value).map((line) => `  ${line}`)];
    return [`${key}: ${String(value)}`];
  });
}

function formatPlain(data: unknown): string {
  if (data === undefined || data === null) return '';
  if (typeof data === 'string') return data;
  return plainLines(data).join('\n');
}

function formatByShape(data: unknown, shape: Shape | undefined, options: CliRenderOptions): string {
  switch (shape?.kind) {
    case 'help': return formatHelp(data as HelpData, shape.brief === true);
    case 'status-list': return formatStatusList(data as StatusRow[]);
    case 'detail-panel': return formatDetailPanel(data as Record<string, unknown>, options.width);
    case 'preview': return formatPreview(data as Record<string, unknown> & { changes: unknown[] });
    case 'group-tree': return formatGroupTree(data);
    case 'progress-summary': return formatProgressSummary(data);
    case 'data-table':
    case 'error':
    default:
      if (isPreviewData(data)) return formatPreview(data);
      if (isTableData(data)) return formatDataTable(data, options.width);
      return formatPlain(data);
  }
}

export function renderCliResult(
  result: CliResult,
  options: CliRenderOptions,
  streams: CliStreams,
): CliExitCode {
  if (result.status === 'error') {
    const error = result.error;
    if (!error) throw new Error('CLI error result requires an error object.');
    if (options.format === 'json') {
      streams.stderr(JSON.stringify({
        error: {
          code: error.code,
          exit_code: error.exitCode,
          message: error.message,
          run: error.run,
          retryable: error.retryable,
          ...(error.details === undefined ? {} : { details: error.details }),
          ...(error.location === undefined ? {} : { location: error.location }),
          ...(error.context === undefined ? {} : { context: error.context }),
        },
      }) + '\n');
    } else {
      streams.stderr(formatErrorBlock(error, options.verbose === true || options.debug === true) + '\n');
    }
    return error.exitCode;
  }
  if (result.error) throw new Error('Successful CLI result cannot carry an error.');
  if (result.data !== undefined) {
    let output: string;
    switch (options.format) {
      case 'json': output = JSON.stringify(result.data); break;
      case 'yaml':
        if (!options.stringifyYaml) throw new Error('YAML renderer requires a serializer.');
        output = options.stringifyYaml(result.data);
        break;
      case 'plain': output = formatPlain(result.data); break;
      case 'table': output = formatByShape(result.data, result.shape, options); break;
      default: throw new Error('Unsupported CLI output format.');
    }
    if (output) streams.stdout(output.endsWith('\n') ? output : output + '\n');
  }
  if (!options.quiet && options.verbose && result.diagnostics?.length) {
    for (const message of result.diagnostics) streams.stderr(message + '\n');
  }
  return 0;
}
