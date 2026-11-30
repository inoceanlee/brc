import lockfile from 'proper-lockfile';

export interface FileLockOptions {
  realpath: boolean;
}

const STALE_MS = 30_000;
const UPDATE_MS = 10_000;
const RETRIES = { retries: 100, factor: 1.2, minTimeout: 10, maxTimeout: 100 };

export async function runWithFileLock<T>(
  target: string,
  options: FileLockOptions,
  operation: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const release = await lockfile.lock(target, {
    realpath: options.realpath,
    stale: STALE_MS,
    update: UPDATE_MS,
    retries: RETRIES,
  });
  try {
    signal?.throwIfAborted();
    return await operation();
  } finally {
    await release();
  }
}
