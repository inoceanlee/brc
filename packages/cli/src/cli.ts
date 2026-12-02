#!/usr/bin/env node
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createDiagnosticsRuntime, createManagedLog, DiagnosticSession, FunctionTiming, installFunctionProbe, clearEarlyProbe, NodeResourceSampler, TraceRecorder, FileSettingsLock, SqliteDiagnosticsStore, cliSuccess, cliFailure, renderCliResult, diagnosticsRetentionConfig, resolveDiagnosticsDbPath, resolvePublicUrl, snapshotStaleAfterMs, type CliExitCode, type CliResult, type DiagnosticSnapshot, type StatusRow, type TraceSummary } from 'brc-shared';
import { lstat, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { readProductVersion } from './config/product.js';
import { diagnosticLogResult, functionDiagnosticResult, readDiagnosticLogs, readFunctionDiagnostics, readLatestLifecycle, readLatestStartup, readResourceDiagnostics, resourceDiagnosticResult, startupDiagnosticResult } from './commands/diagnostics.js';
import { COMMAND_SPECS, helpData, parseCommand, UsageError, type CliCommandName, type ParsedCommand } from './commands/parser.js';
import { detectOutputFormat } from './commands/options.js';
import { installCancellationHandlers, SIGNAL_EXIT_CODES } from './commands/signals.js';
import { completionScript } from './commands/completion.js';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { runConfigCommand } from './commands/config.js';
import { requestAdministrator } from './commands/setup.js';
import { resolveBrcPaths, type BrcPaths } from './config/paths.js';
import { SettingsManager } from './config/manager.js';
import { readSettings } from './config/reader.js';
import type { BrcSettings } from './config/settings.js';
import { LifecycleLock } from './adapters/storage/lock.js';
import { LockStore } from './adapters/storage/lock-store.js';
import { ProcessManager, type ProcessInspector } from './adapters/process/controller.js';
import { inspectProcess } from './adapters/process/identity.js';
import { ManagedProcessResourceSampler } from './adapters/process/resources.js';
import { ServiceManager } from './core/lifecycle/workflow.js';
import { createDefaultServices } from './adapters/process/specs.js';
import { startRejection, shouldWriteTraefikConfig } from './core/lifecycle/policy.js';
import { cleanRuntime, type CleanupReport } from './adapters/storage/cleanup.js';
import { assertNoLegacyIdentity, runEntryMigration, type LegacyIdentityCandidate } from './adapters/storage/migration.js';
import { createMaintenanceCommands } from './commands/maintenance.js';
import { confirmBrcUninstall } from './adapters/storage/uninstall.js';
import { readManagedLog } from './adapters/storage/logs.js';
import { TraefikManager } from './adapters/traefik/manager.js';
import { runManagedTraefikService } from './adapters/traefik/runtime.js';
import { RelayDatabase } from './adapters/storage/relay-database.js';
import type { ServiceStatus } from './core/lifecycle/ports.js';
import { TraefikProgress } from './adapters/terminal/progress.js';

async function createProcessDiagnostics(
  component: 'cli' | 'traefik',
  instanceId: string,
  settings: Readonly<BrcSettings>,
  paths: BrcPaths,
  enabled = settings.diagnostics.enabled,
) {
  const functions = enabled ? new FunctionTiming() : undefined;
  if (functions) {
    for (const url of [
      new URL('./diagnostics-manifest.json', import.meta.url),
      new URL('./diagnostics-manifest.json', import.meta.resolve('brc-shared')),
    ]) {
      try {
        const manifest = JSON.parse(await readFile(url, 'utf8')) as {
          functions?: Array<{ id: string; name: string; file: string; line: number; kind: 'sync' | 'async' }>;
        };
        for (const entry of manifest.functions ?? []) functions.register(entry.id, entry);
      } catch { }
    }
  }
  const store = enabled ? new SqliteDiagnosticsStore({
    databasePath: resolveDiagnosticsDbPath(paths.data, process.env),
    config: diagnosticsRetentionConfig(settings),
    staleAfterMs: snapshotStaleAfterMs(settings.diagnostics.functionSnapshotMs),
  }) : undefined;
  const probe = functions ? installFunctionProbe(functions) : undefined;
  if (!probe) clearEarlyProbe();
  const resources = functions ? new NodeResourceSampler({ intervalMs: settings.diagnostics.resourceSampleMs }) : undefined;
  const session = functions && resources && store ? new DiagnosticSession({
    service: component, instanceId, store: store.snapshots, functions, resources,
    snapshotIntervalMs: settings.diagnostics.functionSnapshotMs,
  }) : undefined;
  const runtime = createDiagnosticsRuntime({
    enabled, component, instanceId, functions, resources, session, log: store?.log,
  });
  return {
    ...runtime,
    ...(store ? { snapshots: store.snapshots } : {}),
    recordTrace: store ? (summary: TraceSummary) => store.recordTrace(summary) : () => 0,
    async stop() {
      try { await runtime.stop(); } finally { probe?.uninstall(); store?.close(); }
    },
  };
}

export type CliLogComponent = 'relay' | 'agent' | 'traefik' | 'cli';
type CommandResult = number | void | CliResult;

function statusRows(statuses: readonly ServiceStatus[]): StatusRow[] {
  return statuses.map(({ name, state, detail }) => ({ name, state, detail }));
}

export function serviceStatusResult(statuses: readonly ServiceStatus[]): CliResult<StatusRow[]> {
  const degraded = statuses.filter((status) => status.state === 'degraded');
  if (degraded.length) {
    const reasons = degraded.map((status) => `${status.name}: ${status.detail}`).join('; ');
    return cliFailure({
      code: 'SERVICE_DEGRADED',
      exitCode: 1,
      message: `One or more services are degraded: ${reasons}`,
      run: 'brc status',
      retryable: true,
    }, undefined, { kind: 'error' });
  }
  return cliSuccess(statusRows(statuses), undefined, { kind: 'status-list' });
}

export interface LogGroup {
  group: string;
  lines: string[];
}

export function logsResult(groups: readonly LogGroup[]): CliResult<LogGroup[]> {
  return cliSuccess([...groups], undefined, { kind: 'group-tree' });
}

export function completionResult(shell?: string): CliResult<string> {
  return cliSuccess(completionScript(shell as 'powershell' | 'bash' | 'zsh' | 'fish'), undefined, { kind: 'group-tree' });
}

const READ_ONLY_CONFIG_ACTIONS = new Set(['show', 'get', 'path']);

function isReadOnlyCommand(parsed: ParsedCommand | undefined): boolean {
  if (!parsed) return true;
  if (parsed.preview) return true;
  switch (parsed.name) {
    case 'help':
    case 'version':
    case 'status':
    case 'logs':
    case 'diagnose':
    case 'completion':
      return true;
    case 'config':
      return READ_ONLY_CONFIG_ACTIONS.has(parsed.args[0]);
    default:
      return false;
  }
}

export interface CliDependencies {
  paths: BrcPaths;
  commands: {
    setup: (signal?: AbortSignal) => Promise<CommandResult>;
    start: (signal?: AbortSignal) => Promise<CommandResult>;
    stop: (signal?: AbortSignal) => Promise<CommandResult>;
    restart: (signal?: AbortSignal) => Promise<CommandResult>;
    status: () => Promise<CommandResult>;
    logs: (component?: CliLogComponent) => Promise<CommandResult>;
    config: (args: string[], options: { json: boolean; preview?: boolean; signal?: AbortSignal }) => Promise<CommandResult>;
    updateTraefik: (signal?: AbortSignal) => Promise<CommandResult>;
    uninstall: (options: { yes: boolean; confirm?: string; structuredOutput?: boolean; signal?: AbortSignal }, clean: () => Promise<void>) => Promise<CommandResult>;
  };
  clean: (paths: BrcPaths, dryRun?: boolean) => Promise<void | CleanupReport>;
  legacyCandidates?: readonly LegacyIdentityCandidate[];
  write: (message: string) => void;
  writeError: (message: string) => void;
  statusJson?: () => Promise<unknown>;
  trace?: TraceRecorder;
  onTrace?: (summary: TraceSummary) => Promise<void>;
  timing?: boolean;
  signal?: AbortSignal;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function cleanupProcessManagerFactory(cleanPaths: BrcPaths) {
  return (options: { inspectProcess: ProcessInspector }) =>
    new ProcessManager(cleanPaths, { inspectProcess: options.inspectProcess });
}

function errorExitCode(error: unknown): number {
  if (error && typeof error === 'object' && 'exitCode' in error) {
    const exitCode = error.exitCode;
    if (typeof exitCode === 'number' && Number.isInteger(exitCode) && exitCode >= 0 && exitCode <= 255) return exitCode;
  }
  return 1;
}

const yaml = createRequire(import.meta.url)('js-yaml') as { safeDump(value: unknown): string };

function renderOutput(result: CliResult, parsed: ParsedCommand, deps: CliDependencies): number {
  return renderCliResult(result, {
    format: parsed.output,
    quiet: parsed.quiet,
    debug: parsed.debug,
    verbose: parsed.verbose,
    width: process.stdout.columns || 80,
    stringifyYaml: (value) => yaml.safeDump(value),
  }, {
    stdout: (value) => deps.write(value.trimEnd()),
    stderr: (value) => deps.writeError(value.trimEnd()),
  });
}

function completeCommand(result: CommandResult, parsed: ParsedCommand, deps: CliDependencies): number {
  if (result && typeof result === 'object') return renderOutput(result, parsed, deps);
  if (typeof result === 'number' && result !== 0) return result;
  if (parsed.output !== 'table') {
    return renderOutput(cliSuccess({ command: parsed.name, status: 'success' }), parsed, deps);
  }
  return 0;
}

function repairCommand(code: string): string {
  if (code === 'USAGE_ERROR') return 'brc help';
  if (code === 'PERMISSION_DENIED') return 'brc setup';
  if (code === 'NOT_FOUND') return 'brc status';
  if (code === 'CONFLICT') return 'brc stop';
  if (code === 'INTERRUPTED') return 'brc status';
  return 'brc diagnose logs --json';
}

function renderFailure(error: unknown, parsed: ParsedCommand | undefined, format: ParsedCommand['output'], deps: CliDependencies): number {
  const exitCode = errorExitCode(error);
  if ((exitCode === 130 || exitCode === 143) && !(error instanceof AggregateError)) return exitCode;
  const code = exitCode === 130 || exitCode === 143 ? 'INTERRUPTED' : exitCode === 2 ? 'USAGE_ERROR' : exitCode === 3 ? 'PERMISSION_DENIED'
    : exitCode === 4 ? 'NOT_FOUND' : exitCode === 5 ? 'CONFLICT' : 'RUNTIME_ERROR';
  const details = parsed?.debug || parsed?.verbose
    ? error instanceof Error ? { name: error.name, stack: error.stack } : undefined
    : undefined;
  const explicitRun = error instanceof UsageError ? error.run : undefined;
  const failure = cliFailure({
    code,
    exitCode: exitCode as Exclude<CliExitCode, 0>,
    message: errorMessage(error),
    run: explicitRun || repairCommand(code),
    retryable: exitCode === 1,
    ...(details ? { details } : {}),
  });
  return renderCliResult(failure, { format, verbose: parsed?.verbose, debug: parsed?.debug, quiet: parsed?.quiet, width: process.stdout.columns || 80 }, {
    stdout: deps.write,
    stderr: (value) => deps.writeError(value.trimEnd()),
  });
}

async function dispatch(
  parsed: ParsedCommand,
  deps: CliDependencies,
  clean: () => Promise<void | CleanupReport>,
  skipAutomaticCleanup: () => void,
): Promise<number> {
  if (parsed.preview && ['setup', 'start', 'stop', 'restart'].includes(parsed.name)) {
    throw new UsageError(`--preview is unsupported for brc ${parsed.name}; no changes were made.`);
  }
  if (parsed.offline && parsed.name === 'update') {
    throw new UsageError('Traefik update requires release metadata; --offline prevents remote queries.');
  }
  switch (parsed.name) {
    case 'help': {
      if (parsed.output === 'json') {
        return renderOutput(cliSuccess({ commands: COMMAND_SPECS, version: readProductVersion() }), parsed, deps);
      }
      const command = parsed.args[0] as CliCommandName | undefined;
      return renderOutput(cliSuccess(helpData(command, parsed.helpBrief), undefined, {
        kind: 'help',
        brief: parsed.helpBrief,
      }), parsed, deps);
    }
    case 'version':
      return renderOutput(cliSuccess(parsed.output === 'json'
        ? { version: readProductVersion() } : readProductVersion()), parsed, deps);
    case 'completion':
      return renderOutput(completionResult(parsed.args[0] as 'powershell' | 'bash' | 'zsh' | 'fish'), parsed, deps);
    case 'diagnose': {
      if (parsed.diagnose === 'logs') {
        const rows = await readDiagnosticLogs(deps.paths, parsed.diagnoseFilter ?? {});
        if (parsed.output === 'table') {
          const showStack = parsed.verbose === true || parsed.debug === true;
          return renderOutput(diagnosticLogResult(rows, showStack), parsed, deps);
        }
        return renderOutput(cliSuccess(rows), parsed, deps);
      }
      if (parsed.diagnose === 'functions' || parsed.diagnose === 'resources') {
        const store = await snapshotStore(deps.paths);
        try {
          if (parsed.diagnose === 'functions') {
            const rows = await readFunctionDiagnostics(store.snapshots);
            if (rows.length === 0 && parsed.output !== 'table') return renderOutput(cliSuccess([]), parsed, deps);
            return renderOutput(functionDiagnosticResult(rows), parsed, deps);
          }
          const rows = await readResourceDiagnostics(store.snapshots);
          if (rows.length === 0 && parsed.output !== 'table') return renderOutput(cliSuccess([]), parsed, deps);
          return renderOutput(resourceDiagnosticResult(rows), parsed, deps);
        } finally {
          store.close();
        }
      }
      const query = new SqliteDiagnosticsStore({
        databasePath: resolveDiagnosticsDbPath(deps.paths.data, process.env),
      });
      try {
        const result = parsed.diagnose === 'lifecycle'
          ? await readLatestLifecycle(deps.paths, query)
          : await readLatestStartup(deps.paths, query);
        return renderOutput(startupDiagnosticResult(result, parsed.diagnose === 'lifecycle' ? 'lifecycle' : 'startup'), parsed, deps);
      } finally {
        query.close();
      }
    }
    case 'setup': {
      if (existsSync(path.join(deps.paths.data, 'relay.sqlite'))) {
        assertNoLegacyIdentity(deps.legacyCandidates ?? []);
      }
      return completeCommand(await deps.commands.setup(deps.signal), parsed, deps);
    }
    case 'start':
      return completeCommand(await deps.commands.start(deps.signal), parsed, deps);
    case 'stop':
      return completeCommand(await deps.commands.stop(deps.signal), parsed, deps);
    case 'restart':
      return completeCommand(await deps.commands.restart(deps.signal), parsed, deps);
    case 'status':
      if (parsed.output !== 'table' && deps.statusJson) {
        const data = await deps.statusJson();
        const degraded = data && typeof data === 'object' && 'services' in data && Array.isArray(data.services)
          && data.services.some((service: unknown) => service !== null && typeof service === 'object'
            && 'state' in service && service.state === 'degraded');
        if (degraded && parsed.output === 'json') {
          return renderOutput(cliFailure({
            code: 'SERVICE_DEGRADED', exitCode: 1, message: 'One or more services are degraded.',
            run: 'brc status', retryable: true, details: data
          }), parsed, deps);
        }
        renderOutput(cliSuccess(data), parsed, deps);
        return degraded ? 1 : 0;
      }
      return completeCommand(await deps.commands.status(), parsed, deps);
    case 'logs':
      if (parsed.output === 'table') {
        const component = parsed.logComponent;
        const components: readonly CliLogComponent[] = component ? [component] : ['relay', 'agent', 'traefik'];
        const groups: LogGroup[] = [];
        let failed = false;
        for (const name of components) {
          try {
            const contents = await readManagedLog(deps.paths, name);
            if (contents) groups.push({ group: `${name} log`, lines: contents.trimEnd().split(/\r?\n/) });
          } catch (error) {
            failed = true;
            deps.writeError(`${name} log could not be read: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        if (groups.length === 0) {
          if (!failed) deps.writeError(component ? `${component} log not found.` : 'No service logs were found.');
          return failed ? 1 : 0;
        }
        return renderOutput(logsResult(groups), parsed, deps);
      }
      const component = parsed.logComponent ?? 'cli';
      const contents = await readManagedLog(deps.paths, component);
      return renderOutput(cliSuccess({ component, lines: contents ? contents.trimEnd().split(/\r?\n/) : [] }), parsed, deps);
    case 'config':
      return completeCommand(await deps.commands.config(parsed.args, { json: parsed.json, preview: parsed.preview, signal: deps.signal }), parsed, deps);
    case 'update':
      return completeCommand(await deps.commands.updateTraefik(deps.signal), parsed, deps);
    case 'clean': {
      if (parsed.preview) {
        skipAutomaticCleanup();
        const report = await deps.clean(deps.paths, true);
        const preserved = report?.preserved ?? [];
        const wouldRemove = report?.wouldRemove ?? 0;
        const changes = preserved.map(({ path, reason }) => ({ action: '~', target: `${path}: ${reason}` }));
        if (wouldRemove > 0) {
          changes.push({ action: '-', target: `${wouldRemove} cleanup candidate${wouldRemove === 1 ? '' : 's'} (run brc clean to remove)` });
        }
        return renderOutput(cliSuccess({
          command: 'clean', preview: true,
          scope: 'expired temporary files, logs, stale runtime records, old snapshots and old Traefik versions',
          summary: { remove: wouldRemove, '~': preserved.length },
          preserved,
          changes,
          ...(changes.length === 0 && wouldRemove === 0 ? { empty: 'preview: no cleanup changes.' } : {}),
        }, undefined, { kind: 'preview' }), parsed, deps);
      }
      skipAutomaticCleanup();
      const report = await clean();
      if (report?.failures.length) {
        return renderOutput(cliFailure({
          code: 'CLEANUP_FAILED', exitCode: 1, message: 'BRC cleanup failed.',
          run: 'brc clean', retryable: true, details: report
        }), parsed, deps);
      }
      return renderOutput(cliSuccess({ command: 'clean', status: 'success', ...report }), parsed, deps);
    }
    case 'uninstall': {
      if (parsed.preview) {
        skipAutomaticCleanup();
        const removals = [
          deps.paths.data,
          deps.paths.config,
          'saved credentials and relay identity database',
          'global brc package',
        ];
        const table = parsed.output === 'table';
        const windowsReport = process.platform === 'win32';
        const changes = table
          ? [
            ...(windowsReport ? [{ action: '+', target: 'uninstall report in the temporary directory' }] : []),
            { action: '~', target: 'relay, traefik, agent services' },
            ...removals.map((target) => ({ action: '-', target })),
          ]
          : [
            { action: 'stop', target: 'relay, traefik, agent services' },
            ...removals.map((target) => ({ action: 'remove', target })),
          ];
        return renderOutput(cliSuccess({
          command: 'uninstall', preview: true, changes,
          summary: table
            ? { ...(windowsReport ? { '+': 1 } : {}), '~': 1, '-': removals.length, stop: 1, remove: removals.length }
            : { remove: removals.length, stop: 1 },
        }, undefined, { kind: 'preview' }), parsed, deps);
      }
      skipAutomaticCleanup();
      return completeCommand(await deps.commands.uninstall({
        yes: parsed.args.includes('--yes') || parsed.args.includes('-y'),
        confirm: parsed.confirm,
        structuredOutput: parsed.output !== 'table',
        signal: deps.signal,
      }, async () => { await clean(); }), parsed, deps);
    }
    default:
      throw new UsageError(`Unknown command: ${parsed.name}. Run brc help for usage.`);
  }
}

function reportTrace(deps: CliDependencies, summary: TraceSummary): void {
  if (!deps.timing) return;
  deps.writeError(`Startup total: ${summary.durationMs.toFixed(1)} ms; unassigned: ${summary.unaccountedMs.toFixed(1)} ms`);
  for (const stage of summary.stages) {
    deps.writeError(`  ${stage.stage}${stage.service ? ' / ' + stage.service : ''}: ${stage.durationMs.toFixed(1)} ms (${stage.status})`);
  }
}

export async function runCli(args: string[], deps: CliDependencies): Promise<number> {
  let cleanupStarted = false;
  let skipCleanup = false;
  let exitCode = 0;

  let parsed: ParsedCommand | undefined;
  let timeoutHandle: NodeJS.Timeout | undefined;
  let timeoutController: AbortController | undefined;
  const requestedJson = detectOutputFormat(args) === 'json';
  const jsonErrors: string[] = [];
  let cleanupFailure: string | undefined;
  let cleanupReport: CleanupReport | undefined;
  let traceFailure: string | undefined;
  const outputDeps: CliDependencies = {
    ...deps,
    writeError: (message) => {
      if ((parsed?.output ?? (requestedJson ? 'json' : 'table')) === 'json') jsonErrors.push(message);
      else deps.writeError(message);
    },
  };
  const clean = async (): Promise<void | CleanupReport> => {
    if (cleanupStarted) return;
    cleanupStarted = true;
    const report = await deps.clean(deps.paths);
    if (!report) return;
    if ((parsed?.output ?? (requestedJson ? 'json' : 'table')) !== 'json'
      && (report.removed || report.failures.length || report.preserved.length)) {
      deps.writeError(`BRC cleanup: removed ${report.removed} items, freed ${report.bytesRemoved} bytes.`);
      for (const failure of report.failures) deps.writeError(`BRC cleanup failed: ${failure.path}: ${failure.reason}`);
      if (parsed?.verbose) {
        for (const preserved of report.preserved) deps.writeError(`BRC cleanup preserved ${preserved.path}: ${preserved.reason}`);
      } else if (report.preserved.length) {
        deps.writeError(`BRC cleanup preserved ${report.preserved.length} items (run brc clean --verbose for details)`);
      }
    }
    if ((report.failures.length || report.preserved.length) && parsed?.name !== 'clean'
      && (parsed?.output ?? (requestedJson ? 'json' : 'table')) === 'json') {
      if (exitCode !== 0) cleanupReport = report;
      if (report.failures.length) {
        cleanupFailure = report.failures.map((failure) => `${failure.path}: ${failure.reason}`).join('; ');
      }
    }
    return report;
  };
  try {
    parsed = parseCommand(args);
    if (isReadOnlyCommand(parsed)) skipCleanup = true;
    if (parsed.timeoutMs !== undefined) {
      timeoutController = new AbortController();
      timeoutHandle = setTimeout(() => {
        const error = Object.assign(new Error(`Command timed out after ${parsed!.timeoutMs} ms.`), { exitCode: 1 });
        timeoutController?.abort(error);
      }, parsed.timeoutMs);

    }
    const signal = deps.signal && timeoutController
      ? AbortSignal.any([deps.signal, timeoutController.signal])
      : deps.signal ?? timeoutController?.signal;
    signal?.throwIfAborted();
    const commandDeps = signal ? { ...outputDeps, signal } : outputDeps;
    const invoke = () => dispatch(parsed!, commandDeps, clean, () => { skipCleanup = true; });
    exitCode = deps.trace ? await deps.trace.span('command', invoke) : await invoke();
  } catch (error) {
    exitCode = renderFailure(error, parsed, parsed?.output ?? (requestedJson ? 'json' : 'table'), outputDeps);
  } finally {
    if (!skipCleanup) {
      try {
        if (deps.trace) await deps.trace.span('automatic-cleanup', clean);
        else await clean();
      } catch (error) {
        if ((parsed?.output ?? (requestedJson ? 'json' : 'table')) === 'json') {
          cleanupFailure = errorMessage(error);
        } else {
          deps.writeError(`brc: cleanup failed: ${errorMessage(error)}`);
        }
      }
    }
    if (timeoutHandle) clearTimeout(timeoutHandle);
    if (deps.trace) {
      const traceStatus = exitCode === 130 || exitCode === 143 ? 'cancelled' : exitCode === 0 ? 'ok' : 'failed';
      const summary = deps.trace.finish(traceStatus, exitCode === 0 ? undefined : exitCode === 130 || exitCode === 143 ? 'INTERRUPTED' : 'COMMAND_FAILED');
      try { await deps.onTrace?.(summary); }
      catch (error) {
        if ((parsed?.output ?? (requestedJson ? 'json' : 'table')) === 'json') traceFailure = errorMessage(error);
        else deps.writeError(`brc: diagnostic write failed: ${errorMessage(error)}`);
      }
      reportTrace(outputDeps, summary);
    }
  }

  if (jsonErrors.length || cleanupFailure !== undefined || cleanupReport || traceFailure !== undefined) {
    const cleanup = cleanupFailure !== undefined
      ? { code: 'CLEANUP_FAILED', message: cleanupFailure, ...(cleanupReport ? { report: cleanupReport } : {}) }
      : cleanupReport ? { code: 'CLEANUP_PRESERVED', message: 'BRC cleanup preserved protected resources.', report: cleanupReport } : undefined;
    const trace = traceFailure === undefined ? undefined : { code: 'TRACE_WRITE_FAILED', message: traceFailure };
    let primary: Record<string, unknown> | undefined;
    if (jsonErrors.length) {
      try {
        const value = JSON.parse(jsonErrors[0]) as unknown;
        if (value && typeof value === 'object' && !Array.isArray(value) && 'error' in value
          && value.error && typeof value.error === 'object' && !Array.isArray(value.error)) {
          primary = value.error as Record<string, unknown>;
          jsonErrors.shift();
        }
      } catch {
        // Non-JSON messages are retained as diagnostics.
      }
    }
    const code = typeof primary?.code === 'string' ? primary.code
      : cleanup?.code ?? trace?.code ?? 'COMMAND_DIAGNOSTICS';
    const message = typeof primary?.message === 'string' ? primary.message
      : cleanup?.message ?? trace?.message ?? 'BRC command diagnostics.';
    const run = typeof primary?.run === 'string' ? primary.run : repairCommand(code);
    const retryable = typeof primary?.retryable === 'boolean' ? primary.retryable : exitCode === 1;
    const details = {
      ...(primary?.details !== undefined ? { command: primary.details } : {}),
      ...(cleanup ? { cleanup } : {}),
      ...(trace ? { trace } : {}),
      ...(jsonErrors.length ? { diagnostics: jsonErrors } : {}),
    };
    if (primary || cleanup || trace || jsonErrors.length) {
      deps.writeError(JSON.stringify({
        error: {
          code,
          exit_code: typeof primary?.exit_code === 'number' ? primary.exit_code : exitCode,
          message,
          run,
          retryable,
          ...(Object.keys(details).length ? { details } : {}),
        },
      }));
    }
  }

  return exitCode;
}

const unavailable = async (): Promise<number> => {
  throw new Error('BRC service managers are not initialized.');
};
function traefikSettingsChanged(previous: Readonly<BrcSettings>, next: Readonly<BrcSettings>): boolean {
  return previous.proxy.rate.average !== next.proxy.rate.average
    || previous.proxy.rate.period !== next.proxy.rate.period
    || previous.proxy.rate.burst !== next.proxy.rate.burst
    || previous.proxy.concurrent !== next.proxy.concurrent
    || previous.services.relayPort !== next.services.relayPort
    || previous.services.proxyPort !== next.services.proxyPort
    || previous.services.healthPort !== next.services.healthPort;
}


async function snapshotStore(paths: BrcPaths): Promise<SqliteDiagnosticsStore> {
  const { settings } = await readSettings(paths, process.env);
  return new SqliteDiagnosticsStore({
    databasePath: resolveDiagnosticsDbPath(paths.data, process.env),
    config: diagnosticsRetentionConfig(settings),
    staleAfterMs: snapshotStaleAfterMs(settings.diagnostics.functionSnapshotMs),
    isSameProcess: async (snapshot: DiagnosticSnapshot) => {
      if (snapshot.service === 'cli') return snapshot.pid === process.pid;
      if (snapshot.service === 'traefik' && snapshot.instanceId.endsWith('-binary')) {
        try {
          const filename = path.join(paths.runtime, 'traefik-child.json');
          const info = await lstat(filename);
          if (!info.isFile() || info.isSymbolicLink()) return false;
          const record = JSON.parse(await readFile(filename, 'utf8')) as {
            instanceId?: string; pid?: number; createdAt?: string; executablePath?: string; commandLine?: string;
          };
          if (record.instanceId !== snapshot.instanceId || record.pid !== snapshot.pid
            || !record.createdAt || !record.executablePath || !record.commandLine) return false;
          const current = await inspectProcess(snapshot.pid);
          return current?.createdAt === record.createdAt
            && current.executablePath === record.executablePath
            && current.commandLine === record.commandLine;
        } catch {
          return false;
        }
      }
      let record: { id?: string; pid?: number; createdAt?: string };
      try {
        record = JSON.parse(await readFile(path.join(paths.runtime, `${snapshot.service}.json`), 'utf8'));
      } catch {
        return false;
      }
      if (record.id !== snapshot.instanceId || record.pid !== snapshot.pid || !record.createdAt) return false;
      try {
        const current = await inspectProcess(snapshot.pid);
        return current?.createdAt === record.createdAt;
      } catch {
        return false;
      }
    },
  });
}
async function main(): Promise<void> {
  const paths = resolveBrcPaths(process.env);
  const legacyCandidates = runEntryMigration(paths, process.env).candidates;
  const args = process.argv.slice(2);
  let parsed: ParsedCommand | undefined;
  try { parsed = parseCommand(args); } catch { }
  const lifecycleCommand = parsed && ['start', 'stop', 'restart'].includes(parsed.name) ? parsed.name : undefined;
  const trace = lifecycleCommand ? new TraceRecorder(lifecycleCommand, randomUUID()) : undefined;
  const time = <T>(stage: string, task: () => Promise<T>): Promise<T> => (trace ? trace.span(stage, task) : task());
  const lightweight = !parsed || parsed.name === 'help' || parsed.name === 'version' || parsed.name === 'diagnose' || parsed.name === 'completion';
  const clean = async (cleanPaths: BrcPaths, dryRun = false) => {
    const { settings: cleanupSettings } = await readSettings(cleanPaths, process.env);
    const lockStore = new LockStore(cleanPaths);
    const databasePath = resolveDiagnosticsDbPath(cleanPaths.data, process.env);
    const skipDiagnostics = dryRun && !existsSync(databasePath);
    const diagnosticsStore = skipDiagnostics ? undefined : new SqliteDiagnosticsStore({
      databasePath,
      config: diagnosticsRetentionConfig(cleanupSettings),
    });
    const snapshotStore = diagnosticsStore?.snapshots ?? {
      read: async () => ({ state: 'missing' as const, snapshot: null }),
      list: async () => [],
    };
    try {
      return await cleanRuntime(cleanPaths, { settings: cleanupSettings, dryRun }, {
        lockStore,
        lifecycleLock: new LifecycleLock(cleanPaths, lockStore, {
          waitMs: cleanupSettings.runtime.lockWaitMs,
          pollMs: cleanupSettings.runtime.lockPollMs,
        }),
        snapshotStore,
        ...(diagnosticsStore ? { diagnosticsStore } : {}),
        createProcessManager: cleanupProcessManagerFactory(cleanPaths),
      });
    } finally {
      diagnosticsStore?.close();
    }
  };
  if (lightweight) {
    process.exitCode = await runCli(args, {
      paths,
      commands: {
        setup: unavailable, start: unavailable, stop: unavailable, restart: unavailable, status: unavailable,
        logs: unavailable, config: (configArgs, options) => runConfigCommand(configArgs, { manager: undefined as unknown as SettingsManager, paths, preview: options.preview, signal: options.signal }), updateTraefik: unavailable, uninstall: unavailable
      },
      clean,
      legacyCandidates,
      write: (message) => console.log(message),
      writeError: (message) => console.error(message),
    });
    return;
  }
  const rootWasEmpty = !existsSync(paths.root) || readdirSync(paths.root).every((entry) =>
    entry === 'runtime' && readdirSync(paths.runtime).length === 0,
  );
  const serviceParentEnv = parsed?.noTelemetry ? { ...process.env, DO_NOT_TRACK: '1' } : process.env;
  const lifecycleLock = new LifecycleLock(paths, new LockStore(paths));
  let configTraefikManager: TraefikManager | undefined;
  const sharedConfigLock = new FileSettingsLock(paths.config);
  const settingsManager = await SettingsManager.load(paths, process.env, {
    lock: {
      runExclusive: (operation, signal) => lifecycleLock.runExclusive(
        () => sharedConfigLock.runExclusive(operation, signal), signal),
    },
    readOnly: parsed?.preview === true || isReadOnlyCommand(parsed),
    apply: async (settings, previous, signal) => {
      if (!traefikSettingsChanged(previous, settings)) return;
      if (!configTraefikManager) throw new Error('Traefik manager is not initialized for configuration apply.');
      await configTraefikManager.writeConfigWithLockHeld(settings, previous, signal);
    },
  });
  const settings = settingsManager.snapshot();
  lifecycleLock.updateWaitSettings({ waitMs: settings.runtime.lockWaitMs, pollMs: settings.runtime.lockPollMs });
  const diagnosticsEnabled = settings.diagnostics.enabled
    && parsed?.name !== 'uninstall'
    && !(isReadOnlyCommand(parsed) && parsed?.name !== 'diagnose');
  const diagnostics = await createProcessDiagnostics(
    'cli', String(process.pid), settings, paths, diagnosticsEnabled,
  );
  const processes = new ProcessManager(paths, {
    startupTimeoutMs: settings.runtime.startupTimeoutMs,
    shutdownTimeoutMs: settings.runtime.shutdownTimeoutMs,
  });
  const loadSettings = async () => {
    const current = (await readSettings(paths, process.env)).settings;
    lifecycleLock.updateWaitSettings({ waitMs: current.runtime.lockWaitMs, pollMs: current.runtime.lockPollMs });
    return current;
  };
  const legacyIdentityFile = legacyCandidates.find((candidate) => candidate.kind === 'identity-database')?.path;
  const refreshServices = async () => {
    const currentSettings = await loadSettings();
    processes.updateRuntimeSettings(currentSettings.runtime);
    return createDefaultServices(paths, currentSettings, serviceParentEnv, legacyIdentityFile);
  };
  const services = createDefaultServices(paths, settings, serviceParentEnv, legacyIdentityFile);
  const relaySpec = services.find((service) => service.name === 'relay');
  if (!relaySpec) throw new Error('The Relay service is missing from the default service set.');
  const relayDatabase = new RelayDatabase(path.join(paths.data, 'relay.sqlite'), relaySpec);
  const traefikSpec = services.find((service) => service.name === 'traefik');
  if (!traefikSpec) throw new Error('The Traefik service is missing from the default service set.');
  const serviceManager = new ServiceManager(paths, services, processes, processes, lifecycleLock, refreshServices, trace);
  const traefikServiceManager = new ServiceManager(paths, [traefikSpec], processes, processes, lifecycleLock, async () => {
    const refreshed = await refreshServices();
    const current = refreshed.find((service) => service.name === 'traefik');
    if (!current) throw new Error('The Traefik service is missing from the refreshed service set.');
    return [current];
  });
  const maintenanceCommands = createMaintenanceCommands(
    paths,
    (message) => console.log(message),
    (message) => console.error(message),
    {
      stopServices: (signal) => serviceManager.stop(signal),
      confirm: (root) => {
        if (parsed?.output === 'json' && parsed.interactive && !parsed.noInput) {
          throw new UsageError('Interactive confirmation is unavailable with JSON output. Use brc uninstall --confirm <data-root>.');
        }
        return confirmBrcUninstall(root, {
          interactive: parsed?.interactive,
          noInput: parsed?.noInput || parsed?.output === 'json',
          confirmTarget: parsed?.confirm,
        });
      },
    },
  );
  const commandController = new AbortController();
  const progress = new TraefikProgress(process.stderr, {
    color: parsed?.noColor !== true && process.env.NO_COLOR === undefined && process.env.TERM !== 'dumb',
    enabled: parsed?.quiet !== true,
  });
  const traefikManager = new TraefikManager(paths, settings, traefikServiceManager, { loadSettings, reporter: (event) => progress.report(event) });
  configTraefikManager = traefikManager;
  const deps: CliDependencies = {
    paths,
    commands: {
      setup: async (signal) => {
        signal?.throwIfAborted();
        if (parsed?.offline && !await traefikManager.currentVersion()) {
          throw new UsageError('Traefik is not installed and --offline prevents its download.');
        }
        const databaseExists = relayDatabase.exists();
        if (!databaseExists && parsed?.output === 'json' && parsed.interactive && !parsed.noInput
          && (!process.env.BRC_ADMIN_USER?.trim() || process.env.BRC_ADMIN_PASSWORD === undefined)) {
          throw new UsageError('Interactive setup is unavailable with JSON output. Set BRC_ADMIN_USER and BRC_ADMIN_PASSWORD.');
        }
        const administrator = databaseExists ? undefined : await requestAdministrator({ interactive: parsed?.interactive, noInput: parsed?.noInput || parsed?.output === 'json', signal });
        await lifecycleLock.runExclusive(async () => {
          signal?.throwIfAborted();
          relayDatabase.initializeForNewRoot(rootWasEmpty, administrator);
        }, signal);
        await settingsManager.ensureConfigFile(signal);
        await traefikManager.setup(signal);
        if (parsed?.output === 'table') deps.write('BRC setup completed. Run brc start to connect services.');
        return 0;
      },
      start: async (signal) => {
        signal?.throwIfAborted();
        await time('database-check', async () => relayDatabase.assertExists());
        const lockSpan = trace?.begin('lifecycle-lock');
        try {
          await serviceManager.withLock(async (operations) => {
            signal?.throwIfAborted();
            lockSpan?.end();
            const statuses = await time('initial-status', () => serviceManager.status());
            const rejection = startRejection(statuses);
            if (rejection) throw new Error(rejection);
            if (shouldWriteTraefikConfig(statuses)) {
              await time('traefik-config', async () => traefikManager.writeConfigWithLockHeld(await loadSettings(), undefined, signal));
            }
            await time('services-ready', () => operations.start(statuses, signal));
          }, signal);
        } catch (error) {
          lockSpan?.end('failed');
          throw error;
        }
        const postStatuses = await time('post-start-status', () => serviceManager.status());
        const agent = postStatuses.find((item) => item.name === 'agent');
        let pairing: { url: string; code: string } | undefined;
        let pairingFailure: string | undefined;
        if (agent?.state === 'pairing') {
          try {
            const pending = relayDatabase.pendingPairings()[0];
            if (pending) {
              const current = await loadSettings();
              pairing = { url: `${resolvePublicUrl(current)}/device/verify`, code: pending.userCode };
            }
          } catch (error) {
            pairingFailure = error instanceof Error ? error.message : String(error);
          }
        }
        if (pairingFailure) deps.writeError(`Could not read pairing information: ${pairingFailure}`);
        const message = pairing
          ? `Agent awaits approval. Open ${pairing.url} and enter code ${pairing.code}.`
          : agent?.state === 'pairing'
            ? 'Agent awaits approval. Run brc status to check the pairing state.'
            : 'BRC services started.';
        if (parsed?.output === 'table') {
          deps.write(message);
          return cliSuccess(statusRows(postStatuses), undefined, { kind: 'status-list' });
        }
        return cliSuccess({ command: 'start', status: 'success', message, ...(pairing ? { pairing } : {}) });
      },
      stop: async (signal) => {
        await time('services-stop', () => serviceManager.stop(signal));
        if (parsed?.output === 'table') {
          deps.write('BRC services stopped.');
          return cliSuccess(statusRows(await serviceManager.status()), undefined, { kind: 'status-list' });
        }
        return 0;
      },
      restart: async (signal) => {
        signal?.throwIfAborted();
        await time('database-check', async () => relayDatabase.assertExists());
        await time('lifecycle-lock', () => serviceManager.withLock(async (operations) => {
          signal?.throwIfAborted();
          await time('restart-stop', () => operations.stop(signal));
          try {
            signal?.throwIfAborted();
            await time('restart-config', async () => traefikManager.writeConfigWithLockHeld(await loadSettings(), undefined, signal));
            await time('restart-start', () => operations.start(undefined, signal));
          } catch (error) {
            if (signal?.aborted) await time('restart-recovery-start', () => operations.start());
            throw error;
          }
        }, signal));
        if (parsed?.output === 'table') {
          deps.write('BRC services restarted.');
          return cliSuccess(statusRows(await serviceManager.status()), undefined, { kind: 'status-list' });
        }
        return 0;
      },
      status: async () => serviceStatusResult(await serviceManager.status()),
      logs: maintenanceCommands.logs,
      config: async (configArgs, options) => runConfigCommand(configArgs, {
        manager: settingsManager,
        paths,
        preview: options.preview,
        signal: options.signal,
      }),
      updateTraefik: async (signal) => {
        if (parsed?.offline) throw new UsageError('--offline prevents Traefik release lookup and download.');
        if (parsed?.preview) {
          const preview = await traefikManager.previewUpdate(signal);
          const changes = preview.changed
            ? [{ action: '~', target: `traefik: ${preview.current} -> ${preview.target}` }]
            : [];
          return cliSuccess({
            command: 'update', component: 'traefik', preview: true, ...preview, changes,
            ...(changes.length === 0 ? { empty: `preview: Traefik ${preview.current} is current.` } : {}),
          }, undefined, { kind: 'preview' });
        }
        const previous = await traefikManager.currentVersion();
        await traefikManager.update(signal);
        const current = await traefikManager.currentVersion();
        if (!current) throw new Error('Traefik update completed without an installed version.');
        if (parsed?.output === 'table') deps.write(current === previous ? `Traefik ${current} is current.` : `Traefik updated: ${previous ?? 'not installed'} → ${current}.`);
        return 0;
      },
      uninstall: maintenanceCommands.uninstall,
    },
    clean,
    legacyCandidates,
    write: (message) => console.log(message),
    writeError: (message) => console.error(message),
    statusJson: async () => ({ services: await serviceManager.status() }),
    trace,
    timing: args.includes('--timing'),
    onTrace: async (summary) => { diagnostics.recordTrace(summary); },
    signal: commandController.signal,
  };
  let commandPromise: Promise<number> | undefined;
  const removeCancellation = installCancellationHandlers({
    abort: (signal) => {
      const error = Object.assign(new Error(`Received ${signal}.`), { exitCode: SIGNAL_EXIT_CODES[signal] });
      commandController.abort(error);
    },
    flush: async () => {
      progress.stop();
      await commandPromise?.catch(() => undefined);
      await diagnostics.stop();
    },
    exit: (code) => { process.exitCode = code; process.exit(code); },
  });
  try {
    commandPromise = runCli(process.argv.slice(2), deps);
    process.exitCode = await commandPromise;
  } finally {
    progress.finish();
    removeCancellation();
    await diagnostics.stop();
  }
}

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}
async function entry(): Promise<void> {
  if (!isMainModule()) return;
  if (process.env.BRC_MANAGED_SERVICE === 'traefik' && process.argv.includes('--run-traefik')) {
    const paths = resolveBrcPaths(process.env);
    const { settings } = await readSettings(paths, process.env);
    const diagnostics = await createProcessDiagnostics(
      'traefik', process.env.BRC_MANAGED_ID ?? String(process.pid), settings, paths,
    );
    try {
      const snapshots = settings.diagnostics.enabled ? diagnostics.snapshots : undefined;
      const createBinaryResourceMonitor = snapshots ? async (pid: number, instanceId: string) => {
        const identity = await inspectProcess(pid);
        if (!identity) throw new Error('Traefik binary process identity could not be verified for resource sampling.');
        return new ManagedProcessResourceSampler({
          identity,
          instanceId,
          runtimeDirectory: paths.runtime,
          intervalMs: settings.diagnostics.resourceSampleMs,
          snapshotIntervalMs: settings.diagnostics.resourceSnapshotMs,
          snapshots,
          onError: (error) => diagnostics.log('Traefik binary resource sample failed.', {
            level: 'warn',
            error,
            source: { file: 'adapters/process/resources.ts', function: 'ManagedProcessResourceSampler' },
          }),
        });
      } : undefined;
      let managedLogError: Error | undefined;
      const logFile = process.env.BRC_LOG_FILE;
      const managedLog = logFile ? createManagedLog(logFile, settings.logs.rotateMiB * 1024 * 1024, (error) => {
        managedLogError = error;
        process.exitCode = 1;
        diagnostics.log('Traefik managed log write failed.', { level: 'error', error });
        console.error(`Traefik managed log write failed: ${error.message}`);
      }) : undefined;
      await runManagedTraefikService(settings, diagnostics, {
        managedLog,
        managedLogError: () => managedLogError,
        createBinaryResourceMonitor,
        controlServer: createServer(),
        controlIdentity: {
          token: process.env.BRC_CONTROL_TOKEN,
          readyFile: process.env.BRC_CONTROL_READY_FILE,
          id: process.env.BRC_MANAGED_ID,
          service: process.env.BRC_MANAGED_SERVICE,
        },
      });
    } finally {
      await diagnostics.stop();
    }
  } else {
    await main();
  }
}

export function crashReport(error: unknown, args: string[]): string {
  return [
    `Crash: unexpected BRC failure: ${errorMessage(error)}`,
    `Version: ${readProductVersion()}`,
    `Platform: ${process.platform}/${process.arch}`,
    `Command: brc ${args.join(' ')}`.trimEnd(),
    'Report: https://github.com/inoceanlee/brc/issues/new',
  ].join('\n');
}

entry().catch((error) => {
  process.exitCode = 1;
  console.error(crashReport(error, process.argv.slice(2)));
});
