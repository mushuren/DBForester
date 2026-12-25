import { Type } from '@sinclair/typebox';
import type { Application } from '../core/application.js';
import { AppError } from '../core/errors.js';
import { Text } from '../shared/contracts.js';
import { defaultPreferences, type FilterEditor, type QueryLayout, type WorkbenchPreferences } from '../shared/workbench-preferences.js';
import { access, actor, type Http } from './http.js';

const path = '/api/auth/me/workbench-preferences';
const strict = { additionalProperties: false };
const change = Type.Union([
  Type.Object({ editor: Type.Union([Type.Literal('visual'), Type.Literal('json')]) }, strict),
  Type.Object({ layout: Type.Object({
    mode: Type.Union([Type.Literal('query'), Type.Literal('native'), Type.Literal('aggregate')]),
    screen: Type.Union([Type.Literal('narrow'), Type.Literal('compact'), Type.Literal('wide')]),
    height: Type.Union([Type.Null(), Type.Integer({minimum: 80, maximum: 8192})]),
    collapsed: Type.Boolean(),
  }, strict) }, strict),
  Type.Object({
    connection_id: Text, source: Type.String({pattern: '^[0-9a-f]{64}$'}), autoPreview: Type.Boolean(),
  }, strict),
]);

export function preferenceRoutes(http: Http, app: Application) {
  const {store, connections} = app;
  http.get(path, {schema: {querystring: Type.Object({connection_id: Type.Optional(Text)}, strict)}}, async request => {
    const uid = actor(request).id;
    const cid = request.query.connection_id;
    const source = cid ? connections.querySource(access(app, request, cid).connection)?.id : undefined;
    const editor = store.get<{editor: FilterEditor}>('SELECT editor FROM workbench_editors WHERE user_id=?', uid);
    const layouts = store.all<QueryLayout>('SELECT mode,screen,height,collapsed FROM workbench_layouts WHERE user_id=?', uid);
    return {
      editor: editor?.editor ?? defaultPreferences.editor,
      layouts: layouts.map(row => ({...row, collapsed: !!row.collapsed})),
      source,
      autoPreview: !!source && !!store.get(
        'SELECT 1 FROM workbench_previews WHERE user_id=? AND connection_id=? AND source_key=?', uid, cid, source),
    } satisfies WorkbenchPreferences;
  });

  // Save one setting at a time so a second tab cannot replace unrelated preferences.
  http.put(path, {schema: {body: change}}, async (request, reply) => {
    const uid = actor(request).id;
    const body = request.body;
    if ('editor' in body) {
      store.run('INSERT INTO workbench_editors VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET editor=excluded.editor',
        uid, body.editor);
    } else if ('layout' in body) {
      const {mode, screen, height, collapsed} = body.layout;
      store.run(`INSERT INTO workbench_layouts VALUES (?,?,?,?,?) ON CONFLICT(user_id,mode,screen)
        DO UPDATE SET height=excluded.height,collapsed=excluded.collapsed`, uid, mode, screen, height, Number(collapsed));
    } else {
      const cid = body.connection_id;
      const source = connections.querySource(access(app, request, cid).connection)?.id;
      if (!source || source !== body.source)
        throw new AppError(409, 'CONNECTION_CHANGED', '数据来源已变化，请刷新后重新设置自动预览。');
      if (body.autoPreview)
        store.run('INSERT OR IGNORE INTO workbench_previews VALUES (?,?,?)', uid, cid, source);
      else
        store.run('DELETE FROM workbench_previews WHERE user_id=? AND connection_id=? AND source_key=?', uid, cid, source);
    }
    return reply.code(204).send();
  });
}
