import type { Connection, JsonObject } from '../types';

export type IdentifiedConnection = Connection & { displayId?: string };
export const environments = [
  { name: '开发', color: 'blue' }, { name: '测试', color: 'green' },
  { name: '预发布', color: 'orange' }, { name: '生产', color: 'red' },
] as const;

// Only compare connections visible to this member. Never derive a label from a raw URI.
export function identifyConnections(rows: Connection[]): IdentifiedConnection[] {
  const key = (c: Connection) => JSON.stringify([c.name, c.environment?.name, c.target_address]);
  const groups = new Map<string, string[]>();
  for (const row of rows) {
    const k = key(row);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(row.id);
  }
  return rows.map(row => {
    const ids = groups.get(key(row))!;
    if (ids.length === 1) return row;
    let size = 6;
    while (size < row.id.length && ids.some(id => id !== row.id && id.startsWith(row.id.slice(0, size)))) size++;
    return { ...row, displayId: row.id.slice(0, size) };
  });
}

export function connectionLabel(c: IdentifiedConnection) {
  return [c.environment?.name || '未标记', c.name, c.target_address, c.displayId && '#' + c.displayId]
    .filter(Boolean).join(' · ');
}

export function commandTarget(database: string, command: JsonObject) {
  const name = Object.keys(command)[0], value = command[name];
  if (name === 'renameCollection' && typeof value === 'string' && typeof command.to === 'string')
    return value + ' → ' + command.to;
  if (typeof value === 'string' && ['create','drop','insert','delete','update','findAndModify',
    'createIndexes','dropIndexes','collMod','validate','aggregate'].includes(name)) return database + ' / ' + value;
  return database;
}
