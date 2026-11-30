import { setTimeout as delay } from 'node:timers/promises';
import lockfile from 'proper-lockfile';

export interface FileLockOptions {
  realpath: boolean;
}

const STALE_MS = 30_000;
const UPDATE_MS = 10_000;
const RETRIES = { retries: 100, factor: 1.2, minTimeout: 10, maxTimeout: 100 };

async function acquireFileLock(
  target: string,
  options: FileLockOptions,
  signal?: AbortSignal,
): Promise<() => Promise<void>> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await lockfile.lock(target, {
        realpath: options.realpath,
        stale: STALE_MS,
        update: UPDATE_MS,
        retries: 0,
      });
    } catch (error) {
      const code = error !== null && typeof error === 'object' && 'code' in error ? error.code : undefined;
      if (code !== 'ELOCKED' || attempt >= RETRIES.retries) throw error;
      const wait = Math.min(RETRIES.maxTimeout, Math.round(RETRIES.minTimeout * RETRIES.factor ** attempt));
      await delay(wait, undefined, { signal });
    }
  }
}

export async function runWithFileLock<T>(
  target: string,
  options: FileLockOptions,
  operation: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const release = await acquireFileLock(target, options, signal);
  try {
    signal?.throwIfAborted();
    return await operation();
  } finally {
    await release();
  }
}
