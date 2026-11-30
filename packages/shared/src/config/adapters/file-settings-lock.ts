import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { runWithFileLock } from './file-lock.js';

/** Cross-process lock shared by every writer of config/brc.yaml. */
export class FileSettingsLock {
  constructor(private readonly configDirectory: string) {
    if (!path.isAbsolute(configDirectory)) throw new Error('Config lock directory must be absolute.');
  }

  async runExclusive<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    await mkdir(this.configDirectory, { recursive: true });
    return runWithFileLock(this.configDirectory, { realpath: true }, operation, signal);
  }
}
