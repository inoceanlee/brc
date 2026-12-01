import type { CliError } from '../../core/result.js';

function compactDetails(value: unknown): string {
  let text: string;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value);
  } catch {
    text = String(value);
  }
  return text.replace(/\s+/g, ' ').slice(0, 200);
}

function errorContext(error: CliError, location: string): string {
  const detail = error.details === undefined ? '' : compactDetails(error.details);
  if (error.context) return error.context === location ? `exit code ${error.exitCode}` : error.context;
  if (detail && detail !== location && detail !== error.message) return detail;
  return `exit code ${error.exitCode}${error.retryable ? ' (retryable)' : ''}`;
}

export function formatErrorBlock(error: CliError, showStack = false): string {
  const location = error.location ?? error.code;
  const lines = [
    `error: ${error.message}`,
    `  --> ${location}`,
    `   | ${errorContext(error, location)}`,
    `help: ${error.run}`,
  ];
  const details = error.details;
  const stack = details && typeof details === 'object' && 'stack' in details && typeof details.stack === 'string'
    ? details.stack : '';
  if (showStack && stack) lines.push(stack);
  return lines.join('\n');
}
