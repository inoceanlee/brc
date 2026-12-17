import { formatHelp, suggestNearest, type HelpData } from 'brc-shared';
import { isBrcSettingKey, parseSettingArgument } from '../config/settings.js';
import { COMMAND_FLAG_META, GLOBAL_FLAGS, normalizeGlobalOptions } from './options.js';
import { readProductVersion } from '../config/product.js';

export type CliCommandName =
  | 'help' | 'version' | 'setup' | 'start' | 'stop' | 'restart' | 'status'
  | 'logs' | 'config' | 'update' | 'uninstall' | 'clean' | 'diagnose' | 'completion';

export type DiagnoseTarget = 'startup' | 'lifecycle' | 'functions' | 'resources' | 'logs';

export interface DiagnosticLogFilter {
  since?: string;
  until?: string;
  source?: string;
  runId?: string;
  level?: 'debug' | 'info' | 'warn' | 'error';
  component?: 'cli' | 'relay' | 'agent' | 'traefik' | 'native';
  limit?: number;
}

export interface CliLogComponents {
  readonly components: readonly string[];
}

export const LOG_COMPONENTS = ['relay', 'agent', 'traefik', 'cli'] as const;
export const DIAGNOSE_TARGETS: readonly DiagnoseTarget[] = ['startup', 'lifecycle', 'functions', 'resources', 'logs'];

export class UsageError extends Error {
  readonly exitCode = 2;
  constructor(message: string, readonly run?: string) {
    super(message);
  }
}

export class AuthError extends Error {
  readonly exitCode = 3;
}

export class NotFoundError extends Error {
  readonly exitCode = 4;
}

export class ConflictError extends Error {
  readonly exitCode = 5;
}

export class CancelledError extends Error {
  readonly exitCode = 130;
}

export interface ParsedCommand {
  name: CliCommandName;
  args: string[];
  json: boolean;
  timing: boolean;
  quiet: boolean;
  verbose: boolean;
  noInput: boolean;
  includeStatus: boolean;
  output: 'table' | 'plain' | 'json' | 'yaml';
  debug: boolean;
  noColor: boolean;
  interactive: boolean;
  helpBrief: boolean;
  timeoutMs?: number;
  confirm?: string;
  offline: boolean;
  noTelemetry: boolean;
  preview: boolean;
  diagnose?: DiagnoseTarget;
  diagnoseFilter?: DiagnosticLogFilter;
  logComponent?: (typeof LOG_COMPONENTS)[number];
}

interface CommandSpec {
  name: CliCommandName;
  usage: string;
  summary: string;
  examples: readonly string[];
}

export const COMMAND_SPECS: readonly CommandSpec[] = [
  {
    name: 'help',
    usage: 'brc help [command]',
    summary: 'Show command help.',
    examples: ['brc help', 'brc help start'],
  },
  {
    name: 'version',
    usage: 'brc version [--json]',
    summary: 'Print the installed BRC version.',
    examples: ['brc version', 'brc version --json'],
  },
  {
    name: 'setup',
    usage: 'brc setup',
    summary: 'Initialize local configuration and Traefik.',
    examples: ['brc setup', 'BRC_ADMIN_PASSWORD=secret brc setup --no-input', 'brc setup --offline'],
  },
  {
    name: 'start',
    usage: 'brc start [--timing]',
    summary: 'Start Relay, Traefik, and Agent.',
    examples: ['brc start', 'brc start --timing', 'brc start --json'],
  },
  {
    name: 'stop',
    usage: 'brc stop',
    summary: 'Stop the managed services.',
    examples: ['brc stop', 'brc stop --json', 'brc stop --timeout 15s'],
  },
  {
    name: 'restart',
    usage: 'brc restart',
    summary: 'Restart the managed services.',
    examples: ['brc restart', 'brc restart --json', 'brc restart --timeout 2m'],
  },
  {
    name: 'status',
    usage: 'brc status [--json]',
    summary: 'Show managed service status.',
    examples: ['brc status', 'brc status --json'],
  },
  {
    name: 'logs',
    usage: 'brc logs [relay|agent|traefik|cli]',
    summary: 'Show recent logs for one component.',
    examples: ['brc logs', 'brc logs cli', 'brc logs relay --json'],
  },
  {
    name: 'config',
    usage: 'brc config <show|get|set|apply|path> [key] [value] [--json] [--preview]',
    summary: 'Show or update local settings.',
    examples: ['brc config show', 'brc config show --json', 'brc config set proxy.rate.average 20'],
  },
  {
    name: 'update',
    usage: 'brc update traefik [--preview]',
    summary: 'Update the managed Traefik binary.',
    examples: ['brc update traefik', 'brc update traefik --preview', 'brc update traefik --offline'],
  },
  {
    name: 'clean',
    usage: 'brc clean [--preview]',
    summary: 'Run safe cleanup of expired BRC data.',
    examples: ['brc clean', 'brc clean --preview', 'brc clean --json', 'brc clean --timeout 15s'],
  },
  {
    name: 'uninstall',
    usage: 'brc uninstall --confirm <data-root> [--yes]',
    summary: 'Stop services and remove BRC data and the global package.',
    examples: ['brc uninstall --confirm <data-root>', 'brc uninstall --confirm /path/to/BRC --yes'],
  },
  {
    name: 'diagnose',
    usage: 'brc diagnose <startup|lifecycle|functions|resources|logs> [--output <format>]',
    summary: 'Show startup and lifecycle timings, function timings, resource samples, or structured logs.',
    examples: ['brc diagnose startup', 'brc diagnose logs --level error --json', 'brc diagnose resources --plain'],
  },
  {
    name: 'completion',
    usage: 'brc completion <powershell|bash|zsh|fish>',
    summary: 'Generate shell command completion.',
    examples: ['brc completion powershell', 'brc completion bash', 'brc completion zsh'],
  },
];

const TOP_LEVEL_EXAMPLES = [
  'brc start',
  'brc status --json',
  'brc config show',
];

const GLOBAL_FLAG_TOKENS: readonly string[] = GLOBAL_FLAGS.map((flag) => flag.long.split(' ')[0]);

const DIAGNOSE_FILTER_FLAGS: readonly string[] = [
  '--since', '--until', '--source', '--run-id', '--level', '--component', '--limit',
];

interface ScannedArguments {
  readonly values: string[];
  readonly flags: string[];
  readonly unknown?: string;
}

function scanArguments(tokens: readonly string[], separatorIndex: number | undefined, acceptedFlags: readonly string[]): ScannedArguments {
  const values: string[] = [];
  const flags: string[] = [];
  let unknown: string | undefined;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const beforeSeparator = separatorIndex === undefined || index < separatorIndex;
    if (beforeSeparator && acceptedFlags.includes(token)) { flags.push(token); continue; }
    if (beforeSeparator && token.startsWith('-')) { unknown ??= token; continue; }
    values.push(token);
  }
  return { values, flags, unknown };
}

function unknownFlag(name: CliCommandName, token: string, extra: readonly string[] = []): UsageError {
  const candidates = [...extra, ...GLOBAL_FLAG_TOKENS].filter((candidate) => candidate !== token);
  const suggestion = suggestNearest(token, candidates);
  return new UsageError(`Unknown flag: ${token}.${suggestion ? ` Did you mean "${suggestion}"?` : ''} Run brc help ${name}.`);
}

const UNINSTALL_NOTE = [
  'pnpm remove -g @inoceanlee/brc removes only the package and keeps BRC data.',
  'Run brc uninstall --confirm <data-root> to stop services and remove BRC data and the global package.',
];

function docsUrl(): string {
  return `https://github.com/inoceanlee/brc/tree/v${readProductVersion()}`;
}

function unknownCommand(name: string): UsageError {
  const suggestion = suggestNearest(name, COMMAND_SPECS.map((spec) => spec.name));
  return new UsageError(`Unknown command: ${name}.${suggestion ? ` Did you mean "${suggestion}"?` : ''} Run brc help.`);
}

function specFor(name: CliCommandName): CommandSpec {
  const spec = COMMAND_SPECS.find((item) => item.name === name);
  if (!spec) throw new UsageError(`Unknown command: ${name}. Run brc help.`);
  return spec;
}

export function helpData(command?: CliCommandName, brief = false): HelpData {
  if (command) {
    const spec = specFor(command);
    const flags = (COMMAND_FLAG_META[command] ?? []).map((flag) => ({
      label: flag.short ? `${flag.short}, ${flag.name}` : flag.name,
      description: `${flag.summary} (default: ${flag.default}).`,
    }));
    return {
      summary: spec.summary,
      usage: spec.usage,
      examples: spec.examples,
      ...(flags.length ? { flags } : {}),
      guide: `Docs: ${docsUrl()}`,
    };
  }
  const commands = COMMAND_SPECS.map((spec) => ({
    label: spec.name,
    description: spec.summary,
  }));
  const flags = [
    { label: 'Global flags:', description: 'Options available on every command.' },
    ...GLOBAL_FLAGS.map((flag) => ({
      label: flag.short ? `${flag.short}, ${flag.long}` : flag.long,
      description: flag.description,
    })),
  ];
  const guide = [
    'Run brc help <command> for command-specific help and examples.',
    ...(brief ? [] : [`Docs: ${docsUrl()}`, '', ...UNINSTALL_NOTE]),
  ].join('\n');
  return {
    summary: 'BRC unified CLI for Relay, Traefik, and Agent.',
    usage: 'brc <command> [options]',
    examples: TOP_LEVEL_EXAMPLES,
    commands,
    flags,
    guide,
  };
}

export function helpText(command?: CliCommandName, brief = false): string {
  return formatHelp(helpData(command, brief), brief);
}

function stripGlobalFlags(argv: string[], separatorIndex?: number): { args: string[]; quiet: boolean; verbose: boolean; noInput: boolean } {
  const args: string[] = [];
  let quiet = false;
  let verbose = false;
  let noInput = false;
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    const afterSeparator = separatorIndex !== undefined && index >= separatorIndex;
    if (!afterSeparator) {
      if (value === '--quiet') { quiet = true; continue; }
      if (value === '--verbose') { verbose = true; continue; }
      if (value === '--no-input') { noInput = true; continue; }
    }
    args.push(value);
  }
  return { args, quiet, verbose, noInput };
}

function flagContext(argv: string[], separatorIndex?: number) {
  const { args, quiet, verbose, noInput } = stripGlobalFlags(argv, separatorIndex);
  return { args, quiet, verbose, noInput };
}

function parseConfigArgs(args: string[], separatorIndex?: number): { args: string[]; json: boolean } {
  const rest: string[] = [];
  const unknownFlags: string[] = [];
  let json = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    const beforeSeparator = separatorIndex === undefined || index < separatorIndex;
    if (beforeSeparator && token === '--json') { json = true; continue; }
    if (beforeSeparator && token.startsWith('-')) unknownFlags.push(token);
    rest.push(token);
  }
  const [subcommand, key, value] = rest;
  const validKey = key !== undefined && isBrcSettingKey(key);
  const shapeValid = (
    ((subcommand === 'show' || subcommand === 'apply' || subcommand === 'path') && rest.length === 1)
    || (subcommand === 'get' && rest.length === 2 && validKey)
    || (subcommand === 'set' && rest.length === 3 && validKey)
  );
  if (!shapeValid) {
    const subcommands = ['show', 'get', 'set', 'apply', 'path'];
    if (unknownFlags.length) throw unknownFlag('config', unknownFlags[0]);
    if (!subcommand) throw new UsageError(`Missing config subcommand. Expected: ${subcommands.join(', ')}.`);
    if (!subcommands.includes(subcommand)) {
      const suggestion = suggestNearest(subcommand, subcommands);
      throw new UsageError(`Unknown config subcommand "${subcommand}".${suggestion ? ` Did you mean "${suggestion}"?` : ''} Expected: ${subcommands.join(', ')}.`);
    }
    if ((subcommand === 'get' || subcommand === 'set') && key === undefined) {
      throw new UsageError(`Missing required <key> for brc config ${subcommand}.`);
    }
    if ((subcommand === 'get' || subcommand === 'set') && !validKey) {
      throw new UsageError(`Invalid setting key "${key}" for brc config ${subcommand}.`);
    }
    if (subcommand === 'set' && value === undefined) throw new UsageError(`Missing required <value> for brc config set ${key}.`);
    throw new UsageError(`Usage: ${specFor('config').usage}`);
  }
  if (subcommand === 'set') {
    try {
      parseSettingArgument(key as Parameters<typeof parseSettingArgument>[0], value as string);
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : String(error));
    }
  }
  return { args: rest, json };
}

/**
 * Single source of truth for command syntax. Both help output and argument
 * validation derive from the same specification so they cannot drift apart.
 */
function parseLegacyCommand(argv: string[], separatorIndex?: number, preview = false): ParsedCommand {
  const { args: stripped, quiet, verbose, noInput } = flagContext(argv, separatorIndex);
  const base: ParsedCommand = {
    name: 'help', args: [], json: false, timing: false, quiet, verbose, noInput, includeStatus: false,
    output: 'table', debug: false, noColor: false, interactive: false, offline: false, noTelemetry: false, preview: false,
    helpBrief: false,
  };
  if (stripped.length === 0) return { ...base, helpBrief: true };

  const [command, ...rest] = stripped;
  const restSeparator = separatorIndex === undefined ? undefined : Math.max(0, separatorIndex - 1);
  const leading = restSeparator === undefined ? rest : rest.slice(0, restSeparator);
  if (command === '-h') return { ...base, name: 'help', helpBrief: true };
  if (command === '--help') return { ...base, name: 'help' };
  if (command === '--version') return parseVersion(rest, base, restSeparator);

  const names = COMMAND_SPECS.map((spec) => spec.name);
  if (!names.includes(command as CliCommandName)) {
    throw unknownCommand(command);
  }
  const name = command as CliCommandName;
  if (name === 'version') return parseVersion(rest, base, restSeparator);
  if (name === 'help') {
    const scanned = scanArguments(rest, restSeparator, ['-h', '--help']);
    if (scanned.unknown) throw unknownFlag('help', scanned.unknown);
    if (scanned.flags.includes('-h')) return { ...base, name: 'help', helpBrief: true };
    if (scanned.flags.includes('--help')) return { ...base, name: 'help' };
    if (scanned.values.length === 0) return { ...base, name: 'help' };
    if (scanned.values.length !== 1 || !names.includes(scanned.values[0] as CliCommandName)) {
      const suggestion = scanned.values.length === 1 ? suggestNearest(scanned.values[0], names) : undefined;
      throw new UsageError(`Usage: ${specFor('help').usage}${suggestion ? `. Did you mean "${suggestion}"?` : ''}`);
    }
    return { ...base, name: 'help', args: [scanned.values[0]] };
  }
  if (leading.includes('-h')) return { ...base, name: 'help', args: [name], helpBrief: true };
  if (leading.includes('--help')) return { ...base, name: 'help', args: [name] };

  switch (name) {
    case 'setup':
    case 'stop':
    case 'restart':
    case 'clean': {
      const scanned = scanArguments(rest, restSeparator, []);
      if (scanned.unknown) throw unknownFlag(name, scanned.unknown);
      if (scanned.values.length !== 0) throw new UsageError(`The ${name} command does not accept extra arguments.`);
      return { ...base, name };
    }
    case 'start': {
      const scanned = scanArguments(rest, restSeparator, ['--timing']);
      if (scanned.unknown) throw unknownFlag('start', scanned.unknown, ['--timing']);
      if (scanned.values.length !== 0) throw new UsageError('The start command does not accept extra arguments. Use --timing to show stages.');
      return { ...base, name, timing: scanned.flags.includes('--timing'), args: rest };
    }
    case 'status': {
      const scanned = scanArguments(rest, restSeparator, ['--json']);
      if (scanned.unknown) throw unknownFlag('status', scanned.unknown, ['--json']);
      if (scanned.values.length !== 0) throw new UsageError(`Usage: ${specFor('status').usage}.`);
      return { ...base, name, json: scanned.flags.includes('--json'), args: rest };
    }
    case 'logs': {
      const scanned = scanArguments(rest, restSeparator, []);
      if (scanned.unknown) throw unknownFlag('logs', scanned.unknown);
      if (scanned.values.length > 1) throw new UsageError(`Usage: ${specFor('logs').usage}`);
      const component = scanned.values[0];
      if (component && !(LOG_COMPONENTS as readonly string[]).includes(component)) {
        const suggestion = suggestNearest(component, LOG_COMPONENTS);
        throw new UsageError(`logs component must be one of: ${LOG_COMPONENTS.join(', ')}.${suggestion ? ` Did you mean "${suggestion}"?` : ''}`);
      }
      return { ...base, name, args: rest, logComponent: component as ParsedCommand['logComponent'] };
    }
    case 'config': {
      const parsed = parseConfigArgs(rest, restSeparator);
      return { ...base, name, args: parsed.args, json: parsed.json };
    }
    case 'update': {
      const scanned = scanArguments(rest, restSeparator, []);
      if (scanned.unknown) throw unknownFlag('update', scanned.unknown);
      if (scanned.values.length !== 1 || scanned.values[0] !== 'traefik') {
        const suggestion = scanned.values.length === 1 ? suggestNearest(scanned.values[0], ['traefik']) : undefined;
        throw new UsageError(`Usage: ${specFor('update').usage}${suggestion ? `. Did you mean "${suggestion}"?` : ''}`);
      }
      return { ...base, name, args: rest };
    }
    case 'uninstall': {
      let confirm: string | undefined;
      for (let index = 0; index < rest.length; index += 1) {
        const token = rest[index];
        const beforeSeparator = restSeparator === undefined || index < restSeparator;
        if (!beforeSeparator) throw new UsageError(`Usage: ${specFor('uninstall').usage}`);
        if (token === '--yes' || token === '-y' || token === '--preview' || token === '-n') continue;
        if (token === '--confirm') {
          confirm = rest[++index];
          if (!confirm) throw new UsageError('--confirm requires the BRC data root path.');
          continue;
        }
        if (token.startsWith('-')) throw unknownFlag('uninstall', token, ['--confirm', '--yes', '-y']);
        throw new UsageError(`Usage: ${specFor('uninstall').usage}`);
      }
      if (!confirm && !preview) throw new UsageError('Uninstall requires --confirm <data-root>.');
      return { ...base, name, args: rest, confirm };
    }
    case 'completion': {
      const scanned = scanArguments(rest, restSeparator, []);
      if (scanned.unknown) throw unknownFlag('completion', scanned.unknown);
      if (scanned.values.length !== 1 || !['powershell', 'bash', 'zsh', 'fish'].includes(scanned.values[0])) {
        const suggestion = scanned.values.length === 1 ? suggestNearest(scanned.values[0], ['powershell', 'bash', 'zsh', 'fish']) : undefined;
        throw new UsageError(`Usage: ${specFor('completion').usage}${suggestion ? `. Did you mean "${suggestion}"?` : ''}`);
      }
      return { ...base, name, args: rest };
    }
    case 'diagnose': {
      const target = rest[0];
      if (!target || !DIAGNOSE_TARGETS.includes(target as DiagnoseTarget)) {
        if (target?.startsWith('-')) throw unknownFlag('diagnose', target, DIAGNOSE_FILTER_FLAGS);
        const suggestion = target ? suggestNearest(target, DIAGNOSE_TARGETS) : undefined;
        throw new UsageError(`Usage: ${specFor('diagnose').usage}${suggestion ? `. Did you mean "${suggestion}"?` : ''}`);
      }
      const diagnose = target as DiagnoseTarget;
      if (diagnose === 'logs') {
        const filterSeparator = restSeparator === undefined ? undefined : Math.max(0, restSeparator - 1);
        return {
          ...base,
          name,
          args: rest,
          json: false,
          diagnose,
          diagnoseFilter: parseDiagnosticLogFilter(rest.slice(1), filterSeparator),
        };
      }
      const scanned = scanArguments(rest.slice(1), restSeparator === undefined ? undefined : Math.max(0, restSeparator - 1), []);
      if (scanned.unknown) throw unknownFlag('diagnose', scanned.unknown, DIAGNOSE_FILTER_FLAGS);
      if (scanned.values.length !== 0) throw new UsageError(`Usage: ${specFor('diagnose').usage}`);
      return { ...base, name, args: rest, json: false, diagnose };
    }
    default:
      throw unknownCommand(name);
  }
}

function parseDiagnosticLogFilter(tokens: readonly string[], separatorIndex?: number): DiagnosticLogFilter {
  const filter: DiagnosticLogFilter = {};
  const levels = ['debug', 'info', 'warn', 'error'];
  const components = ['cli', 'relay', 'agent', 'traefik', 'native'];
  for (let index = 0; index < tokens.length; index++) {
    if (separatorIndex !== undefined && index >= separatorIndex) {
      throw new UsageError(`Usage: ${specFor('diagnose').usage}`);
    }
    const token = tokens[index];
    const assignment = /^(--[a-z-]+)=(.*)$/.exec(token);
    const flag = assignment?.[1] ?? token;
    const value = assignment?.[2] ?? tokens[++index];
    if (!value || value.startsWith('--')) throw new UsageError(`${flag} requires a value.`);
    switch (flag) {
      case '--since': filter.since = value; break;
      case '--until': filter.until = value; break;
      case '--source': filter.source = value; break;
      case '--run-id': filter.runId = value; break;
      case '--level':
        if (!levels.includes(value)) throw new UsageError('--level must be debug, info, warn, or error.');
        filter.level = value as DiagnosticLogFilter['level'];
        break;
      case '--component':
        if (!components.includes(value)) throw new UsageError('--component must be cli, relay, agent, traefik, or native.');
        filter.component = value as DiagnosticLogFilter['component'];
        break;
      case '--limit': {
        const limit = Number(value);
        if (!Number.isSafeInteger(limit) || limit <= 0) throw new UsageError('--limit must be a positive integer.');
        filter.limit = limit;
        break;
      }
      default: {
        const suggestion = suggestNearest(flag, DIAGNOSE_FILTER_FLAGS);
        throw new UsageError(`Unknown diagnose logs flag: ${flag}.${suggestion ? ` Did you mean "${suggestion}"?` : ''}`);
      }
    }
  }
  return filter;
}

function parseVersion(rest: string[], base: ParsedCommand, separatorIndex?: number): ParsedCommand {
  const scanned = scanArguments(rest, separatorIndex, ['--json']);
  if (scanned.unknown) throw unknownFlag('version', scanned.unknown, ['--json']);
  if (scanned.values.length !== 0) throw new UsageError(`Usage: ${specFor('version').usage}`);
  return { ...base, name: 'version', json: scanned.flags.includes('--json'), args: rest };
}

export function parseCommand(argv: string[]): ParsedCommand {
  const global = normalizeGlobalOptions(argv);
  const result = parseLegacyCommand(global.args, global.separatorIndex, global.preview);
  const json = global.output === 'json' || result.json;
  return {
    ...result,
    json,
    output: json ? 'json' : global.output,
    quiet: global.quiet,
    verbose: global.verbose,
    noInput: global.noInput,
    debug: global.debug,
    noColor: global.noColor,
    interactive: global.interactive,
    timeoutMs: global.timeoutMs,
    offline: global.offline,
    noTelemetry: global.noTelemetry,
    preview: global.preview,
    includeStatus: false,
    helpBrief: global.helpBrief || result.helpBrief,
  };
}
