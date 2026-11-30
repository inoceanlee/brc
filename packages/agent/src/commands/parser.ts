import { parseDurationMs, suggestNearest, type CliOutputFormat } from 'brc-shared';

export type AgentCommand = 'help' | 'version' | 'completion' | 'connect'
  | 'credentials logout' | 'service install' | 'service uninstall' | 'config allow-dir';

export interface AgentInvocation {
  command: AgentCommand;
  positionals: string[];
  format: CliOutputFormat;
  relay?: string;
  name?: string;
  deviceId?: string;
  allowDirectories: string[];
  tokenStdin: boolean;
  noBrowser: boolean;
  offline: boolean;
  preview: boolean;
  yes: boolean;
  noInput: boolean;
  interactive: boolean;
  quiet: boolean;
  verbose: boolean;
  debug: boolean;
  noColor: boolean;
  timeoutMs?: number;
  noTelemetry: boolean;
  confirm?: string;
}

export class AgentUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AgentUsageError';
  }
}

const BOOLEAN_OPTIONS = new Set([
  'help', 'version', 'json', 'plain', 'preview', 'yes', 'no-input',
  'interactive', 'quiet', 'verbose', 'debug', 'no-color',
  'offline', 'no-telemetry', 'no-browser', 'token-stdin',
]);
const VALUE_OPTIONS = new Set([
  'output', 'relay', 'name', 'device-id', 'allow-dir', 'timeout', 'confirm', 'brc-managed-id',
]);
const SHORT_OPTIONS: Record<string, string> = {
  h: 'help', n: 'preview', y: 'yes', q: 'quiet', v: 'verbose',
};
const COMMAND_NAMES = [
  'help', 'version', 'completion', 'connect',
  'credentials logout', 'service install', 'service uninstall', 'config allow-dir',
];
const FLAG_NAMES = [...BOOLEAN_OPTIONS, ...VALUE_OPTIONS].map((name) => '--' + name);
const SHORT_FLAG_NAMES = [...Object.keys(SHORT_OPTIONS).map((letter) => '-' + letter), '-o'];

function unknownCommand(parts: readonly string[]): AgentUsageError {
  const name = parts.join(' ');
  const suggestion = suggestNearest(name, COMMAND_NAMES);
  return new AgentUsageError(`Unknown command: ${name}.${suggestion ? ` Did you mean "${suggestion}"?` : ''} Run brc-agent help.`);
}

function parseTokens(argv: readonly string[]): { flags: Map<string, string[]>; positionals: string[] } {
  const flags = new Map<string, string[]>();
  const positionals: string[] = [];
  let positionalOnly = false;
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i];
    if (value === '--' && !positionalOnly) { positionalOnly = true; continue; }
    if (positionalOnly || !value.startsWith('-') || value === '-') { positionals.push(value); continue; }
    if (value.startsWith('--')) {
      const equals = value.indexOf('=');
      const name = value.slice(2, equals < 0 ? undefined : equals);
      if (name === 'token') throw new AgentUsageError('Credential values must not be passed as command arguments. Use BRC_TOKEN or --token-stdin.');
      if (name === 'logout' || name === 'install-service' || name === 'uninstall-service') {
        throw new AgentUsageError('Use the credentials or service subcommand instead of legacy mode flags.');
      }
      if (!BOOLEAN_OPTIONS.has(name) && !VALUE_OPTIONS.has(name)) {
        const suggestion = suggestNearest('--' + name, FLAG_NAMES);
        throw new AgentUsageError('Unknown option: --' + name + (suggestion ? `. Did you mean "${suggestion}"?` : ''));
      }
      if (BOOLEAN_OPTIONS.has(name) && equals >= 0) throw new AgentUsageError('Option --' + name + ' does not accept a value.');
      const parameter = BOOLEAN_OPTIONS.has(name) ? 'true' : equals >= 0 ? value.slice(equals + 1) : argv[++i];
      if (!parameter || (VALUE_OPTIONS.has(name) && parameter.startsWith('--'))) throw new AgentUsageError('Option --' + name + ' needs a value.');
      flags.set(name, [...(flags.get(name) ?? []), parameter]);
      continue;
    }
    const letters = value.slice(1);
    for (const letter of letters) {
      const name = SHORT_OPTIONS[letter];
      if (!name) {
        if (letter === 'o') {
          const parameter = letters.length > 1 ? letters.slice(1) : argv[++i];
          if (!parameter) throw new AgentUsageError('Option -o needs a format.');
          flags.set('output', [...(flags.get('output') ?? []), parameter]);
          break;
        }
        const suggestion = suggestNearest('-' + letter, SHORT_FLAG_NAMES);
        throw new AgentUsageError('Unknown option: -' + letter + (suggestion ? `. Did you mean "${suggestion}"?` : ''));
      }
      flags.set(name, ['true']);
    }
  }
  return { flags, positionals };
}

export function parseAgentInvocation(argv: readonly string[]): AgentInvocation {
  const { flags, positionals } = parseTokens(argv);
  const has = (key: string) => flags.has(key);
  const one = (key: string) => flags.get(key)?.at(-1);
  const formats = [one('output'), has('json') ? 'json' : undefined, has('plain') ? 'plain' : undefined].filter(Boolean);
  if (formats.some((item) => !['table', 'plain', 'json', 'yaml'].includes(item!))) throw new AgentUsageError('Output format must be table, plain, json, or yaml.');
  if (new Set(formats).size > 1) throw new AgentUsageError('Conflicting output formats.');
  let command: AgentCommand;
  const operands = [...positionals];
  const head = operands.shift();
  if (has('version')) command = 'version';
  else if (!head || head === 'help' || has('help')) command = 'help';
  else if (head === 'version') command = 'version';
  else if (head === 'completion') command = 'completion';
  else if (head === 'connect') command = 'connect';
  else if (head === 'credentials') {
    const subcommand = operands.shift();
    if (subcommand !== 'logout') throw unknownCommand(subcommand ? [head, subcommand] : [head]);
    command = 'credentials logout';
  } else if (head === 'service') {
    const subcommand = operands.shift();
    if (subcommand !== 'install' && subcommand !== 'uninstall') throw unknownCommand(subcommand ? [head, subcommand] : [head]);
    command = subcommand === 'install' ? 'service install' : 'service uninstall';
  } else if (head === 'config') {
    const subcommand = operands.shift();
    if (subcommand !== 'allow-dir') throw unknownCommand(subcommand ? [head, subcommand] : [head]);
    command = 'config allow-dir';
  } else throw unknownCommand([head]);
  if (!['completion', 'config allow-dir'].includes(command) && operands.length) throw new AgentUsageError('Unexpected argument: ' + operands[0]);
  const timeout = one('timeout');
  let timeoutMs: number | undefined;
  if (timeout !== undefined) {
    try {
      timeoutMs = parseDurationMs(timeout);
    } catch (error) {
      throw new AgentUsageError('--timeout: ' + (error instanceof Error ? error.message : 'Invalid duration.'));
    }
  }
  const allowDirectories = [...(flags.get('allow-dir') ?? []), ...(command === 'config allow-dir' ? operands : [])];
  if (command === 'config allow-dir' && allowDirectories.length === 0) throw new AgentUsageError('Provide a directory to allow.');
  if (has('token-stdin') && command !== 'connect') throw new AgentUsageError('--token-stdin is only valid for connect.');
  if (has('brc-managed-id') && command !== 'connect') throw new AgentUsageError('--brc-managed-id is only valid for connect.');
  return {
    command, positionals: operands, format: (formats[0] ?? 'plain') as CliOutputFormat,
    relay: one('relay'), name: one('name'), deviceId: one('device-id'),
    allowDirectories, tokenStdin: has('token-stdin'), noBrowser: has('no-browser'),
    offline: has('offline'), preview: has('preview'), yes: has('yes'),
    noInput: has('no-input'), interactive: has('interactive'), quiet: has('quiet'),
    verbose: has('verbose'), debug: has('debug'), noColor: has('no-color'), timeoutMs,
    noTelemetry: has('no-telemetry'), confirm: one('confirm'),
  };
}
