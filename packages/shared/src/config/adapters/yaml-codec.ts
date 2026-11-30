import { createRequire } from 'node:module';
import type { SettingsCodec } from './yaml-store.js';

interface YamlSerializer {
  safeLoad(source: string): unknown;
  safeDump(value: unknown, options: { noRefs: boolean }): string;
}

const requireFromHere = createRequire(import.meta.url);
const yaml = requireFromHere('js-yaml') as YamlSerializer;

export function createYamlSettingsCodec(): SettingsCodec {
  return {
    parse: (source) => yaml.safeLoad(source),
    stringify: (settings) => yaml.safeDump(settings, { noRefs: true }),
  };
}
