import { FUNCTION_HIGH_FREQUENCY_CALLS, FUNCTION_SAMPLE_EVERY } from '../../config/core/settings.js';

export type FunctionKind = 'sync' | 'async';

export interface FunctionTimingEntry {
  id: string;
  name: string;
  file: string;
  line: number;
  kind: FunctionKind;
  calls: number;
  sampledCalls: number;
  sampleRate: number;
  totalMs: number;
  maxMs: number;
  asyncWallMs: number;
  errors: number;
}

export interface FunctionTimingSnapshot {
  schema: 1;
  totalCalls: number;
  entries: FunctionTimingEntry[];
  truncated: boolean;
  droppedIds: number;
  failures: FunctionFailureSample[];
}

export interface FunctionDescriptor {
  name: string;
  file: string;
  line: number;
  kind: FunctionKind;
}

export interface FunctionSamplePolicy {
  highFrequencyCalls: number;
  sampleEvery: number;
}

export interface FunctionTimingOptions {
  maxEntries?: number;
  clock?: () => number;
  describe?: (id: string) => FunctionDescriptor | undefined;
  samplePolicy?: Partial<FunctionSamplePolicy>;
}

export interface FunctionTimingToken {
  readonly id: string;
  readonly root: boolean;
  readonly started: number;
  readonly kind: FunctionKind;
  readonly sampled: boolean;
}

export const DEFAULT_MAX_FUNCTION_ENTRIES = 2_000;

interface Aggregate {
  calls: number;
  sampledCalls: number;
  rootCalls: number;
  measuredMs: number;
  maxMs: number;
  asyncWallMs: number;
  errors: number;
}

const MAX_FAILURE_TEXT = 512;

function redactFailureText(value: string): string {
  return value
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/(deviceToken|token|secret|password|passwd|apikey|api_key|authorization|credential)(["'=:\s]+)[^\s,}]+/gi, '$1$2[redacted]')
    .slice(0, MAX_FAILURE_TEXT);
}

function describeFailure(id: string, error: unknown): FunctionFailureSample {
  const err = error instanceof Error ? error : undefined;
  const message = err?.message ?? (typeof error === 'string' ? error : String(error));
  const rawStack = err?.stack ?? '';
  return {
    id,
    message: redactFailureText(message),
    stack: redactFailureText(rawStack),
  };
}

/**
 * Bounded in-memory aggregation of own function calls. Only the outermost
 * invocation of a given function contributes time, so recursive and
 * re-entrant calls add call counts without double-counting the same work.
 * Async functions record wall-clock time from call to settlement.
 */
export class FunctionTiming {
  private readonly aggregates = new Map<string, Aggregate>();
  private readonly descriptors = new Map<string, FunctionDescriptor>();
  private readonly active = new Map<string, Set<FunctionTimingToken>>();
  private readonly failures = new Map<string, FunctionFailureSample>();
  private readonly maxEntries: number;
  private readonly clock: () => number;
  private readonly describe?: (id: string) => FunctionDescriptor | undefined;
  private readonly highFrequencyCalls: number;
  private readonly sampleEvery: number;
  private droppedIds = 0;
  private totalCalls = 0;

  constructor(options: FunctionTimingOptions = {}) {
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_FUNCTION_ENTRIES;
    this.clock = options.clock ?? (() => performance.now());
    this.describe = options.describe;
    this.highFrequencyCalls = options.samplePolicy?.highFrequencyCalls ?? FUNCTION_HIGH_FREQUENCY_CALLS;
    this.sampleEvery = options.samplePolicy?.sampleEvery ?? FUNCTION_SAMPLE_EVERY;
  }

  private shouldSample(calls: number): boolean {
    if (calls <= this.highFrequencyCalls) return true;
    return (calls - this.highFrequencyCalls) % this.sampleEvery === 0;
  }

  begin(id: string, kind: FunctionKind = 'sync'): FunctionTimingToken | undefined {
    let aggregate = this.aggregates.get(id);
    if (!aggregate) {
      if (this.aggregates.size >= this.maxEntries) {
        this.droppedIds += 1;
        return undefined;
      }
      aggregate = { calls: 0, sampledCalls: 0, rootCalls: 0, measuredMs: 0, maxMs: 0, asyncWallMs: 0, errors: 0 };
      this.aggregates.set(id, aggregate);
    }
    const tokens = this.active.get(id) ?? new Set<FunctionTimingToken>();
    aggregate.calls += 1;
    const sampled = this.shouldSample(aggregate.calls);
    const root = tokens.size === 0;
    if (root) aggregate.rootCalls += 1;
    const token: FunctionTimingToken = {
      id,
      root,
      started: sampled ? this.clock() : 0,
      kind,
      sampled,
    };
    tokens.add(token);
    this.active.set(id, tokens);
    this.totalCalls += 1;
    return token;
  }

  end(token: FunctionTimingToken | undefined, failed = false, error?: unknown): void {
    if (!token) return;
    const tokens = this.active.get(token.id);
    if (tokens) {
      tokens.delete(token);
      if (tokens.size === 0) this.active.delete(token.id);
    }
    const aggregate = this.aggregates.get(token.id);
    if (!aggregate) return;
    if (failed) {
      aggregate.errors += 1;
      if (!this.failures.has(token.id)) {
        this.failures.set(token.id, describeFailure(token.id, error));
      }
    }
    if (!token.root || !token.sampled) return;
    const duration = Math.max(0, this.clock() - token.started);
    aggregate.sampledCalls += 1;
    aggregate.measuredMs += duration;
    if (duration > aggregate.maxMs) aggregate.maxMs = duration;
    if (token.kind === 'async') aggregate.asyncWallMs += duration;
  }

  failureSamples(): FunctionFailureSample[] {
    return [...this.failures.values()];
  }

  snapshot(limit = this.maxEntries): FunctionTimingSnapshot {
    const entries: FunctionTimingEntry[] = [];
    for (const [id, aggregate] of this.aggregates) {
      const descriptor = this.descriptors.get(id) ?? this.describe?.(id) ?? {
        name: id,
        file: '',
        line: 0,
        kind: 'sync' as const,
      };
      const sampleRate = aggregate.calls > this.highFrequencyCalls ? 1 / this.sampleEvery : 1;
      const estimate = sampleRate === 1 || aggregate.sampledCalls === 0
        ? 1 : aggregate.rootCalls / aggregate.sampledCalls;
      const totalMs = aggregate.measuredMs * estimate;
      const asyncWallMs = aggregate.asyncWallMs * estimate;
      entries.push({
        id,
        name: descriptor.name,
        file: descriptor.file,
        line: descriptor.line,
        kind: descriptor.kind,
        calls: aggregate.calls,
        sampledCalls: aggregate.sampledCalls,
        sampleRate,
        totalMs: Math.round(totalMs * 1000) / 1000,
        maxMs: Math.round(aggregate.maxMs * 1000) / 1000,
        asyncWallMs: Math.round(asyncWallMs * 1000) / 1000,
        errors: aggregate.errors,
      });
    }
    entries.sort((left, right) => right.totalMs - left.totalMs || left.id.localeCompare(right.id));
    const truncated = entries.length > limit;
    return {
      schema: 1,
      totalCalls: this.totalCalls,
      entries: truncated ? entries.slice(0, limit) : entries,
      truncated,
      droppedIds: this.droppedIds,
      failures: this.failureSamples(),
    };
  }

  /** Merges one pre-recorded call captured before the probe was installed. */
  recordEarly(record: EarlyRecord): void {
    let aggregate = this.aggregates.get(record.id);
    if (!aggregate) {
      if (this.aggregates.size >= this.maxEntries) {
        this.droppedIds += 1;
        return;
      }
      aggregate = { calls: 0, sampledCalls: 0, rootCalls: 0, measuredMs: 0, maxMs: 0, asyncWallMs: 0, errors: 0 };
      this.aggregates.set(record.id, aggregate);
    }
    aggregate.calls += 1;
    this.totalCalls += 1;
    if (record.root) aggregate.rootCalls += 1;
    if (record.failed) {
      aggregate.errors += 1;
      if (!this.failures.has(record.id)) {
        this.failures.set(record.id, describeFailure(record.id, record.error));
      }
    }
    if (!record.root) return;
    aggregate.sampledCalls += 1;
    aggregate.measuredMs += record.durationMs;
    if (record.durationMs > aggregate.maxMs) aggregate.maxMs = record.durationMs;
    if (record.kind === 'async') aggregate.asyncWallMs += record.durationMs;
  }

  /** Registers source metadata produced by the build-time instrumenter. */
  register(id: string, descriptor: FunctionDescriptor): void {
    this.descriptors.set(id, descriptor);
  }

  reset(): void {
    this.aggregates.clear();
    this.active.clear();
    this.droppedIds = 0;
    this.totalCalls = 0;
  }
}

export interface FunctionFailureSample {
  id: string;
  message: string;
  stack: string;
}

export interface FunctionProbeHost {
  __brcDiagBegin?: (id: string, kind?: string) => FunctionTimingToken | undefined;
  __brcDiagEnd?: (token: FunctionTimingToken | undefined, failed?: boolean, error?: unknown) => void;
}

export interface FunctionProbeInstallation {
  timing: FunctionTiming;
  uninstall(): void;
}

const EARLY_BUFFER_SYMBOL = Symbol.for('brc.diag.early');
const EARLY_BUFFER_LIMIT = 2_000;

interface EarlyRecord {
  id: string;
  kind: FunctionKind;
  root: boolean;
  started: number;
  durationMs: number;
  failed: boolean;
  error?: unknown;
}

interface EarlyToken {
  id: string;
  kind: FunctionKind;
  root: boolean;
  started: number;
}

export interface EarlyFunctionBuffer {
  begin(id: string, kind: FunctionKind, clock: number): EarlyToken;
  end(token: EarlyToken, failed: boolean, clock: number, error?: unknown): void;
  drain(): EarlyRecord[];
  fork(): EarlyFunctionBuffer;
  readonly count: number;
}

function createEarlyBuffer(): EarlyFunctionBuffer {
  const records: EarlyRecord[] = [];
  const active = new Map<string, number>();
  return {
    begin(id, kind, clock) {
      const depth = active.get(id) ?? 0;
      active.set(id, depth + 1);
      return { id, kind, root: depth === 0, started: clock };
    },
    end(token, failed, clock, error) {
      const depth = active.get(token.id) ?? 0;
      if (depth <= 1) active.delete(token.id);
      else active.set(token.id, depth - 1);
      if (records.length >= EARLY_BUFFER_LIMIT) return;
      records.push({
        id: token.id,
        kind: token.kind,
        root: token.root,
        started: token.started,
        durationMs: Math.max(0, clock - token.started),
        failed,
        error,
      });
    },
    drain() {
      return records.splice(0, records.length);
    },
    fork() {
      return createEarlyBuffer();
    },
    get count() {
      return records.length;
    },
  };
}

const globalWithEarly = globalThis as unknown as Record<symbol, EarlyFunctionBuffer | undefined>;
if (!globalWithEarly[EARLY_BUFFER_SYMBOL]) {
  globalWithEarly[EARLY_BUFFER_SYMBOL] = createEarlyBuffer();
}

function earlyBuffer(): EarlyFunctionBuffer {
  return globalWithEarly[EARLY_BUFFER_SYMBOL] ??= createEarlyBuffer();
}

/**
 * Publishes the instrumentation hooks used by build-time injected calls.
 * When diagnostics are disabled the hooks stay absent and instrumented code
 * only performs one failed property lookup per call.
 */
export function installFunctionProbe(
  timing: FunctionTiming,
  host: FunctionProbeHost = globalThis as unknown as FunctionProbeHost,
): FunctionProbeInstallation {
  for (const record of earlyBuffer().drain()) timing.recordEarly(record);
  host.__brcDiagBegin = (id, kind) => timing.begin(id, kind === 'async' ? 'async' : 'sync');
  host.__brcDiagEnd = (token, failed, error) => timing.end(token, failed === true, error);
  return {
    timing,
    uninstall: () => {
      delete host.__brcDiagBegin;
      delete host.__brcDiagEnd;
    },
  };
}

function installEarlyProbe(host: FunctionProbeHost): void {
  if (host.__brcDiagBegin) return;
  host.__brcDiagBegin = (id, kind) => {
    const buffer = earlyBuffer();
    const token = buffer.begin(id, kind === 'async' ? 'async' : 'sync', performance.now());
    return token as unknown as FunctionTimingToken;
  };
  host.__brcDiagEnd = (token, failed, error) => {
    if (!token) return;
    const record = token as unknown as EarlyToken;
    earlyBuffer().end(record, failed === true, performance.now(), error);
  };
}

/** Discards buffered early calls and removes the global buffer. Used when diagnostics are disabled. */
export function clearEarlyProbe(host: FunctionProbeHost = globalThis as unknown as FunctionProbeHost): void {
  earlyBuffer().drain();
  if (host.__brcDiagBegin) {
    delete host.__brcDiagBegin;
    delete host.__brcDiagEnd;
  }
  delete globalWithEarly[EARLY_BUFFER_SYMBOL];
}

installEarlyProbe(globalThis as unknown as FunctionProbeHost);
