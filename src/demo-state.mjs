import { checkDemoLinks } from './demo-state-links.mjs';
import { attachmentBytes } from './copy-business-data.mjs';
import { array, integer, invalid, oneOf, plainObject, record, tableSchemas, timestamp } from './demo-state-schema.mjs';
import { teachingSelection } from './teaching-scenarios.mjs';

const kind = 'trade-finance-demo';
const schemaVersion = 1;
export const tableNames = Object.freeze(Object.keys(tableSchemas));

const scenarioMetadata = record({
  scenarioId: oneOf('A', 'B', 'FX'), stage: (value, path) => {
    if (typeof value !== 'string') invalid(path, '阶段无效');
    return value;
  },
  fixtureVersion: oneOf(1),
});

const readTables = record(Object.fromEntries(tableNames.map((name) => [name, array(tableSchemas[name])])));
const readState = record({ nextId: integer(1), tables: readTables });

async function encodeFile(file) {
  return {
    encoding: 'base64', type: file.type, name: file.name ?? null, lastModified: file.lastModified ?? null,
    bytes: await attachmentBytes(file),
  };
}

async function encode(value) {
  if (value instanceof Blob) return encodeFile(value);
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return Promise.all(value.map(encode));
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    return Object.fromEntries(await Promise.all(entries.map(async ([key, item]) => [key, await encode(item)])));
  }
  return value;
}

export async function encodeDemoState({ nextId, tables, scenario }) {
  const exportedAt = new Date().toISOString();
  const rows = Object.fromEntries(tableNames.map((name) => [name, [...tables[name].values()]]));
  if (!rows.changes.length) delete rows.changes;
  rows.orderRevisions = [...tables.orderRevisions].map(([id, revision]) => ({ id, revision }));
  return { kind, schemaVersion, exportedAt, scenario, state: { nextId, tables: await encode(rows) } };
}

export function decodeDemoState(bundle) {
  plainObject(bundle, 'JSON');
  if (bundle.kind !== kind) throw new Error('备份格式无效，请选择外贸财务演示 JSON。');
  if (bundle.schemaVersion !== schemaVersion) throw new Error('不支持此备份版本。');
  timestamp(bundle.exportedAt, 'exportedAt');
  const scenario = bundle.scenario === null ? null : teachingSelection(scenarioMetadata(bundle.scenario, 'scenario'));
  const state = plainObject(bundle.state, 'state');
  const { nextId, tables: rows } = readState({ ...state, tables: { changes: [], ...plainObject(state.tables, 'tables') } }, 'state');
  const tables = Object.fromEntries(tableNames.map((name) => {
    const table = new Map(rows[name].map((row) => [row.id, row]));
    if (table.size !== rows[name].length) invalid(name, '存在重复记录 ID');
    return [name, table];
  }));
  checkDemoLinks(tables, nextId);
  tables.orderRevisions = new Map(rows.orderRevisions.map(({ id, revision }) => [id, revision]));
  return { nextId, tables, scenario };
}
