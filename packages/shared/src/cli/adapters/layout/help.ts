import { displayWidth } from '../../core/display-width.js';

export interface HelpItem {
  label: string;
  description: string;
}

export interface HelpData {
  summary: string;
  usage: string;
  examples?: readonly string[];
  commands?: readonly HelpItem[];
  flags?: readonly HelpItem[];
  guide?: string;
}

function formatItems(items: readonly HelpItem[]): string[] {
  const width = Math.max(...items.map((item) => displayWidth(item.label)));
  return items.map((item) => `  ${item.label}${' '.repeat(Math.max(0, width - displayWidth(item.label)))}  ${item.description}`);
}

export function formatHelp(data: HelpData, brief = false): string {
  const sections: string[] = [data.summary, '', 'Usage:', `  ${data.usage}`];
  if (!brief && data.examples?.length) {
    sections.push('', 'Examples:', ...data.examples.map((example) => `  ${example}`));
  }
  if (data.commands?.length) {
    sections.push('', 'Commands:', ...formatItems(data.commands));
  }
  if (data.flags?.length) {
    sections.push('', 'Flags:', ...formatItems(data.flags));
  }
  if (!brief && data.guide) {
    sections.push('', data.guide);
  }
  return sections.join('\n');
}
