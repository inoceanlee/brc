import { displayWidth } from '../core/display-width.js';
import type { CliExitCode, CliResult } from '../core/result.js';

export type CliOutputFormat = 'table' | 'plain' | 'json' | 'yaml';

export interface CliRenderOptions {
  format: CliOutputFormat;
  quiet?: boolean;
  verbose?: boolean;
  width?: number;
  stringifyYaml?: (data: unknown) => string;
}

export interface CliStreams {
  stdout(text: string): void;
  stderr(text: string): void;
}

function formatPlain(data: unknown): string {
  if (data === undefined || data === null) return '';
  if (typeof data === 'string') return data;
  if (typeof data !== 'object') return String(data);
  if (Array.isArray(data)) return data.map(formatPlain).join('\n');
  return Object.entries(data).map(([key, value]) => {
    const rendered = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return key + ': ' + rendered;
  }).join('\n');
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

function formatTable(data: unknown, width = 80): string {
  if (!Array.isArray(data) || data.length === 0
    || !data.every((item) => item !== null && typeof item === 'object' && !Array.isArray(item))) {
    return formatPlain(data);
  }
  const rows = data as Record<string, unknown>[];
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const values = rows.map((row) => keys.map((key) => displayValue(row[key])));
  const widths = keys.map((key, index) => Math.max(displayWidth(key), ...values.map((row) => displayWidth(row[index]))));
  const totalWidth = widths.reduce((sum, value) => sum + value, 0) + (keys.length - 1) * 2;
  if (totalWidth > width) return formatCards(rows, keys);
  const header = keys.map((key, index) => padToWidth(key, widths[index])).join('  ').trimEnd();
  const lines = values.map((row) => row.map((value, index) => padToWidth(value, widths[index])).join('  ').trimEnd());
  return [header, ...lines].join('\n');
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
      const lines = [
        `error: ${error.message}`,
        `  --> ${error.location ?? error.code}`,
        `   | ${error.context ?? error.code}`,
        `help: ${error.run}`,
      ];
      const details = error.details;
      const detailStack = details && typeof details === 'object' && 'stack' in details && typeof details.stack === 'string'
        ? details.stack : '';
      if (options.verbose && detailStack) lines.push(detailStack);
      streams.stderr(lines.join('\n') + '\n');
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
      case 'table': output = formatTable(result.data, options.width); break;
      default: throw new Error('Unsupported CLI output format.');
    }
    if (output) streams.stdout(output.endsWith('\n') ? output : output + '\n');
  }
  if (!options.quiet && options.verbose && result.diagnostics?.length) {
    for (const message of result.diagnostics) streams.stderr(message + '\n');
  }
  return 0;
}
