import path from 'node:path';
import { cliSuccess, type CliResult } from 'brc-shared';
import type { BrcPaths } from '../config/paths.js';
import { isBrcSettingKey, parseSettingArgument, type BrcSettingKey, type BrcSettingValues } from '../config/settings.js';
import { SettingsManager } from '../config/manager.js';

export interface ConfigCommandDependencies {
  manager: SettingsManager;
  paths: BrcPaths;
  preview?: boolean;
  signal?: AbortSignal;
}

class ConfigUsageError extends Error {
  readonly exitCode = 2;
}

function usageError(): Error {
  return new ConfigUsageError('Usage: brc config <show|get|set|apply|path> [key] [value].');
}

function parseSettingValue<K extends BrcSettingKey>(key: K, value: string): BrcSettingValues[K] {
  try {
    return parseSettingArgument(key, value);
  } catch (error) {
    throw new ConfigUsageError(error instanceof Error ? error.message : String(error));
  }
}

type ConfigPreviewChange = { key: string; from: unknown; to: unknown };

function previewValue(value: unknown): string {
  if (value === undefined || value === null) return '-';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function toPreviewChange(change: ConfigPreviewChange): ConfigPreviewChange & { action: string; target: string } {
  return {
    ...change,
    action: '~',
    target: `${change.key}: ${previewValue(change.from)} -> ${previewValue(change.to)}`,
  };
}

export async function runConfigCommand(
  args: string[],
  dependencies: ConfigCommandDependencies,
): Promise<CliResult> {
  const [command, keyArgument, valueArgument] = args;
  switch (command) {
    case 'show': {
      if (args.length !== 1) throw usageError();
      return cliSuccess(dependencies.manager.entries(), undefined, { kind: 'data-table' });
    }
    case 'get': {
      if (args.length !== 2 || !keyArgument || !isBrcSettingKey(keyArgument)) throw usageError();
      const { value, source } = dependencies.manager.get(keyArgument);
      return cliSuccess({ key: keyArgument, value, source }, undefined, { kind: 'detail-panel' });
    }
    case 'set': {
      if (args.length !== 3 || !keyArgument || valueArgument === undefined || !isBrcSettingKey(keyArgument)) throw usageError();
      const value = parseSettingValue(keyArgument, valueArgument);
      if (dependencies.preview) {
        const current = dependencies.manager.get(keyArgument);
        return cliSuccess({ preview: true, changes: [toPreviewChange({ key: keyArgument, from: current.value, to: value })] }, undefined, { kind: 'preview' });
      }
      const result = await dependencies.manager.set(keyArgument, value, dependencies.signal);
      const effective = dependencies.manager.get(keyArgument);
      return cliSuccess({
        key: keyArgument,
        value: effective.value,
        source: effective.source,
        restartRequired: result.restartRequired,
      });
    }
    case 'apply': {
      if (args.length !== 1) throw usageError();
      if (dependencies.preview) {
        const changes = (await dependencies.manager.previewApply(dependencies.signal)).map(toPreviewChange);
        return cliSuccess({
          preview: true,
          changes,
          ...(changes.length === 0 ? { empty: 'preview: no configuration changes.' } : {}),
        }, undefined, { kind: 'preview' });
      }
      const result = await dependencies.manager.apply(dependencies.signal);
      return cliSuccess({ applied: true, restartRequired: result.restartRequired });
    }
    case 'path': {
      if (args.length !== 1) throw usageError();
      return cliSuccess({ path: path.join(dependencies.paths.config, 'brc.yaml') });
    }
    default:
      throw usageError();
  }
}
