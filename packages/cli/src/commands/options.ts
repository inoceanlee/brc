import { parseDurationMs, suggestNearest, type CliOutputFormat } from 'brc-shared';
import { UsageError } from './parser.js';

export interface GlobalFlagDefinition {
  readonly long: string;
  readonly short?: string;
  readonly description: string;
}

export const GLOBAL_FLAGS: readonly GlobalFlagDefinition[] = [
  { long: '--help', short: '-h', description: 'Show help.' },
  { long: '--quiet', short: '-q', description: 'Suppress progress output.' },
  { long: '--verbose', short: '-v', description: 'Include additional diagnostics.' },
  { long: '--debug', description: 'Include error stack details.' },
  { long: '--no-color', description: 'Disable terminal control sequences.' },
  { long: '--no-input', description: 'Never prompt.' },
  { long: '--interactive', description: 'Allow prompts in CI when stdin and stderr are TTYs.' },
  { long: '--output <table|plain|json|yaml>', short: '-o', description: 'Select the output format (default: table).' },
  { long: '--json', description: 'Output JSON data.' },
  { long: '--plain', description: 'Output headerless plain records.' },
  { long: '--timeout <duration>', description: 'Bound command waits (for example 1500ms, 15s, 2m).' },
  { long: '--offline', description: 'Prevent network release lookups and downloads.' },
  { long: '--no-telemetry', description: 'Set DO_NOT_TRACK=1 for managed child processes.' },
  { long: '--preview', description: 'Preview supported config and Traefik update changes.' },
  { long: '--yes', short: '-y', description: 'Confirm an unrecoverable operation.' },
];

export interface CommandFlagMeta {
  readonly name: string;
  readonly short?: string;
  readonly summary: string;
  readonly default: string;
}

export const COMMAND_FLAG_META: Readonly<Record<string, readonly CommandFlagMeta[]>> = {
  version: [
    { name: '--json', summary: 'Output JSON data.', default: 'off' },
  ],
  setup: [
    { name: '--no-input', summary: 'Never prompt for input.', default: 'off' },
    { name: '--offline', summary: 'Prevent network release lookups.', default: 'off' },
  ],
  start: [
    { name: '--timing', summary: 'Show stage timings.', default: 'off' },
    { name: '--json', summary: 'Output JSON data.', default: 'off' },
  ],
  stop: [
    { name: '--timeout <duration>', summary: 'Bound the wait for managed services.', default: 'none' },
    { name: '--json', summary: 'Output JSON data.', default: 'off' },
  ],
  restart: [
    { name: '--timeout <duration>', summary: 'Bound the wait for managed services.', default: 'none' },
    { name: '--json', summary: 'Output JSON data.', default: 'off' },
  ],
  status: [
    { name: '--json', summary: 'Output JSON data.', default: 'off' },
  ],
  logs: [
    { name: '--json', summary: 'Output JSON data.', default: 'off' },
  ],
  config: [
    { name: '--json', summary: 'Output JSON data.', default: 'off' },
    { name: '--preview', short: '-n', summary: 'Show changes without applying them.', default: 'off' },
  ],
  update: [
    { name: '--preview', short: '-n', summary: 'Show changes without applying them.', default: 'off' },
    { name: '--offline', summary: 'Prevent network release lookups.', default: 'off' },
  ],
  clean: [
    { name: '--preview', short: '-n', summary: 'Show changes without applying them.', default: 'off' },
    { name: '--json', summary: 'Output JSON data.', default: 'off' },
    { name: '--timeout <duration>', summary: 'Bound the wait for cleanup.', default: 'none' },
  ],
  uninstall: [
    { name: '--confirm <data-root>', summary: 'Confirm the BRC data root to remove.', default: 'required' },
    { name: '--yes', short: '-y', summary: 'Confirm the unrecoverable operation.', default: 'off' },
    { name: '--preview', short: '-n', summary: 'Show changes without applying them.', default: 'off' },
  ],
  diagnose: [
    { name: '--output <format>', short: '-o', summary: 'Select the output format.', default: 'table' },
    { name: '--level <level>', summary: 'Filter logs by level.', default: 'all' },
    { name: '--component <component>', summary: 'Filter logs by component.', default: 'all' },
    { name: '--limit <count>', summary: 'Limit the number of log rows.', default: 'all' },
    { name: '--since <duration>', summary: 'Show logs newer than this duration.', default: 'none' },
    { name: '--until <duration>', summary: 'Show logs older than this duration.', default: 'none' },
    { name: '--source <source>', summary: 'Filter logs by source.', default: 'all' },
    { name: '--run-id <id>', summary: 'Filter logs by run identifier.', default: 'none' },
  ],
};

export interface GlobalOptions {
  args: string[];
  separatorIndex?: number;
  helpBrief: boolean;
  output: CliOutputFormat;
  quiet: boolean;
  verbose: boolean;
  debug: boolean;
  noInput: boolean;
  interactive: boolean;
  noColor: boolean;
  offline: boolean;
  noTelemetry: boolean;
  preview: boolean;
  timeoutMs?: number;
}

const FORMATS: readonly string[] = ['table', 'plain', 'json', 'yaml'];

export function detectOutputFormat(argv: readonly string[]): CliOutputFormat | undefined {
  let format: CliOutputFormat | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '--') break;
    if (token === '--json') format = 'json';
    else if (token === '--plain') format = 'plain';
    else if (token === '--output' || token === '-o') {
      const value = argv[index + 1];
      if (value && FORMATS.includes(value)) {
        format = value as CliOutputFormat;
        index += 1;
      }
    } else if (token.startsWith('--output=')) {
      const value = token.slice(9);
      if (FORMATS.includes(value)) format = value as CliOutputFormat;
    } else if (/^-o[^-]/.test(token)) {
      const value = token.slice(2);
      if (FORMATS.includes(value)) format = value as CliOutputFormat;
    }
  }
  return format;
}

const BOOL_FLAGS = new Map<string, keyof GlobalOptions>([
  ['--quiet', 'quiet'], ['--verbose', 'verbose'], ['--debug', 'debug'],
  ['--no-input', 'noInput'], ['--interactive', 'interactive'],
  ['--no-color', 'noColor'], ['--offline', 'offline'],
  ['--no-telemetry', 'noTelemetry'], ['--preview', 'preview'],
]);
export function normalizeGlobalOptions(argv: readonly string[]): GlobalOptions {
  const result: GlobalOptions = {
    args: [], helpBrief: false, output: 'table', quiet: false, verbose: false,
    debug: false, noInput: false, interactive: false, noColor: false,
    offline: false, noTelemetry: false, preview: false,
  };
  let explicitFormat: string | undefined;
  let optionsEnded = false;
  const chooseFormat = (value: string): void => {
    if (!FORMATS.includes(value)) {
      const suggestion = suggestNearest(value, FORMATS);
      throw new UsageError('Output format must be table, json, yaml, or plain.' + (suggestion ? ` Did you mean "${suggestion}"?` : ''));
    }
    if (explicitFormat && explicitFormat !== value) throw new UsageError('Conflicting output formats.');
    explicitFormat = value;
    result.output = value as CliOutputFormat;
  };
  const setDuration = (value: string): void => {
    try {
      result.timeoutMs = parseDurationMs(value);
    } catch (error) {
      throw new UsageError('--timeout: ' + (error instanceof Error ? error.message : 'Invalid duration.'));
    }
  };
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (optionsEnded) { result.args.push(token); continue; }
    if (token === '--') {
      result.separatorIndex = result.args.length;
      optionsEnded = true;
      continue;
    }
    if (token === '--json') { chooseFormat('json'); continue; }
    if (token === '--plain') { chooseFormat('plain'); continue; }
    if (token === '--output' || token === '-o' || token === '--timeout') {
      const value = argv[++index];
      if (!value) throw new UsageError(token + ' requires a value.');
      if (token === '--timeout') setDuration(value); else chooseFormat(value);
      continue;
    }
    if (token.startsWith('--output=')) { chooseFormat(token.slice(9)); continue; }
    if (token.startsWith('--timeout=')) { setDuration(token.slice(10)); continue; }
    if (/^-o[^-]/.test(token)) { chooseFormat(token.slice(2)); continue; }
    const assignment = /^(--[\w-]+)=(true|false)$/.exec(token);
    const boolName = BOOL_FLAGS.get(assignment?.[1] ?? token);
    if (boolName) {
      (result as unknown as Record<string, unknown>)[boolName] = assignment ? assignment[2] === 'true' : true;
      continue;
    }
    if (/^-[a-zA-Z]{2,}$/.test(token)) {
      for (const flag of token.slice(1)) {
        if (flag === 'q') result.quiet = true;
        else if (flag === 'v') result.verbose = true;
        else if (flag === 'n') result.preview = true;
        else if (flag === 'y') result.args.push('--yes');
        else if (flag === 'h') { result.args.push('--help'); result.helpBrief = true; }
        else {
          const suggestion = suggestNearest('-' + flag, ['-h', '-q', '-v', '-n', '-y']);
          throw new UsageError('Unknown short flag: -' + flag + (suggestion ? `. Did you mean "${suggestion}"?` : ''));
        }
      }
      continue;
    }
    if (token === '-q') { result.quiet = true; continue; }
    if (token === '-v') { result.verbose = true; continue; }
    if (token === '-n') { result.preview = true; continue; }
    if (token === '-y') { result.args.push('--yes'); continue; }
    if (token === '-h') { result.args.push('--help'); result.helpBrief = true; continue; }
    result.args.push(token);
  }
  if (result.noInput) result.interactive = false;
  if (result.verbose) result.quiet = false;
  return result;
}
