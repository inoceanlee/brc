interface Group {
  title: string;
  items: string[];
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '-';
  if (typeof value === 'object') {
    const item = value as Record<string, unknown>;
    for (const key of ['text', 'message', 'line', 'detail', 'path', 'name', 'title']) {
      if (typeof item[key] === 'string') return item[key] as string;
    }
  }
  return String(value);
}

function titleOf(value: unknown): string | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const item = value as Record<string, unknown>;
  for (const key of ['group', 'prefix', 'title', 'name']) {
    if (typeof item[key] === 'string') return item[key] as string;
  }
  return undefined;
}

function itemsOf(value: unknown, fallback: unknown): string[] {
  const item = value as Record<string, unknown>;
  const candidates = [item.items, item.lines, item.children, item.entries, item.members];
  const source = candidates.find(Array.isArray) ?? [fallback];
  return (source as unknown[]).map(textOf);
}

function renderGroups(groups: Group[]): string {
  return groups.map((group) => [group.title, ...group.items.map((item) => `  ${item}`)].join('\n')).join('\n\n');
}

export function formatGroupTree(data: unknown): string {
  if (Array.isArray(data)) {
    const groups = new Map<string, string[]>();
    let grouped = false;
    for (const entry of data) {
      const title = titleOf(entry);
      if (title === undefined) continue;
      grouped = true;
      groups.set(title, [...(groups.get(title) ?? []), ...itemsOf(entry, entry)]);
    }
    if (grouped) return renderGroups([...groups].map(([title, items]) => ({ title, items })));
    if (data.length === 0) return 'No groups.';
    return data.map(textOf).join('\n');
  }
  if (data !== null && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    if (Array.isArray(record.groups)) return formatGroupTree(record.groups);
    const groups: Group[] = [];
    for (const [title, value] of Object.entries(record)) {
      if (Array.isArray(value)) groups.push({ title, items: value.map(textOf) });
    }
    if (groups.length) return renderGroups(groups);
    if (Array.isArray(record.lines)) {
      const title = typeof record.component === 'string' ? record.component : 'logs';
      return renderGroups([{ title, items: record.lines.map(textOf) }]);
    }
  }
  return textOf(data);
}
