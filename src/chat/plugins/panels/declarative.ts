import type { DeclarativeDataView, JSONValue } from '../../../../packages/plugin-sdk/src/sdk';

export type Row = { text: string; done: boolean };
export type Values = Record<string, string | number | boolean | null>;
export type Content = string | Row[] | Values;
export const listLimit = 200;

function object(value: JSONValue): value is Record<string, JSONValue> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Never silently coerce an incompatible stored value into a new empty record.
// Extra scalar form fields are preserved when a plugin evolves its schema.
export function readContent(view: DeclarativeDataView, value: JSONValue): Content {
  if (value === null) return view.view === 'note' ? '' : view.view === 'list' ? [] : {};
  switch (view.view) {
    case 'note':
      if (typeof value === 'string') return value;
      break;
    case 'list':
      if (
        Array.isArray(value) &&
        value.length <= listLimit &&
        value.every(
          (row) =>
            object(row) && typeof row['text'] === 'string' && typeof row['done'] === 'boolean' && Object.keys(row).length === 2,
        )
      )
        return value as Row[];
      break;
    case 'form':
    case 'dashboard':
      if (!object(value) || Object.values(value).some((item) => item !== null && typeof item === 'object')) break;
      if (
        view.view === 'form' &&
        view.fields.some(
          ({ id, type }) => Object.hasOwn(value, id) && typeof value[id] !== (type === 'switch' ? 'boolean' : 'string'),
        )
      )
        break;
      return value as Values;
  }
  throw new Error('存储内容与此界面不匹配，已保留原数据。请检查插件配置。');
}

export function readDraft(view: DeclarativeDataView, stored: JSONValue) {
  if (view.view !== 'dashboard' && object(stored) && typeof stored['input'] === 'string') {
    return { data: stored['data'] === undefined ? undefined : readContent(view, stored['data']), input: stored['input'] };
  }
  return null;
}
