import { createHmac } from 'node:crypto';
import { Type } from '@sinclair/typebox';
import type { FastifyRequest } from 'fastify';
import type { Application } from '../core/application.js';
import { environmentOf, targetAddress } from '../core/connections.js';
import { AppError } from '../core/errors.js';
import { id, now } from '../core/store.js';
import { Text } from '../shared/contracts.js';
import { checkValues, readQuery, toConditions, toPipeline, type Query } from '../shared/document-query.js';
import { access, actor, type Http } from './http.js';

const strict = { additionalProperties:false };
const params = Type.Object({ connection_id: Text });
const item = Type.Object({ connection_id: Text, id: Text });
const querySchema = Type.Object({
  database: Text, collection: Text,
  mode: Type.Union([Type.Literal('query'), Type.Literal('native'), Type.Literal('aggregate')]),
  command: Type.Record(Type.String(), Type.Unknown()),
}, strict);
const source = Type.String({pattern:'^[0-9a-f]{64}$'});
const currentScope = Type.Object({ source:Type.Optional(source) },strict);
const listScope = Type.Object({ ...currentScope.properties, scope:Type.Optional(Type.Literal('other')) },strict);
const recordScope = Type.Object({ ...currentScope.properties, origin:Type.Optional(Type.Union([source, Type.Literal('legacy')])) },strict);
const favorite = Type.Object({ name: Text, query: querySchema }, strict);
const history = Type.Object({ query: querySchema, duration: Type.Integer({minimum:0}), count: Type.Integer({minimum:0}) }, strict);
const base = '/api/connections/:connection_id/query-';
type Table = 'query_history' | 'query_favorites';
type Row = { id:string; updated_at:number; payload:string; source_key:string|null };
type Origin = { name:string; environment:ReturnType<typeof environmentOf>; target_address:string; identity:string; saved_at:number };
interface Payload { query:Query; origin?:Origin; duration?:number; count?:number; name?:string }

function validate(value: Query) {
  try {
    const query = readQuery(value.database, value.command, value.mode);
    checkValues(query.command, true);
    if (query.collection !== value.collection) throw new Error();
    if (query.mode === 'query') toConditions(query);
    if (query.mode === 'aggregate') toPipeline(query);
    return query;
  } catch {
    throw new AppError(400, 'INVALID_SAVED_QUERY', '仅可保存有效的只读查询，不能包含密码或其他凭据。');
  }
}
function title(name: string) {
  if (!name.trim()) throw new AppError(400, 'INVALID_FAVORITE_NAME', '请填写收藏名称。');
  return name.trim();
}
function missing(): never { throw new AppError(404, 'QUERY_NOT_FOUND', '未找到该条记录。'); }
export function queryRoutes(http: Http, app: Application) {
  const { store, vault, connections } = app;

  function owner(req: FastifyRequest, cid: string, source?: string) {
    const { connection } = access(app, req, cid);
    const keys = connections.querySource(connection);
    if (!keys || (source !== undefined || req.method !== 'GET') && source !== keys.id)
      throw new AppError(409, 'CONNECTION_CHANGED', '查询来源已变化或无法确认，请刷新后核对连接。');
    const snapshot = (): Origin => ({
      name: connection.name, environment: environmentOf(connection),
      target_address: targetAddress(connections.resolve(cid).uri),
      identity: keys.identity, saved_at: now(),
    });
    return { scope: [actor(req).id, cid] as const, keys, snapshot };
  }
  function decode(row: Row, identity: string) {
    const { origin, ...data } = vault.decrypt<Payload>(row.payload);
    const source = origin && row.source_key ? {
      id:row.source_key, name:origin.name, environment:origin.environment,
      target_address:origin.target_address, saved_at:origin.saved_at,
      identity_changed: origin.identity !== identity,
    } : null;
    return { id:row.id, updated_at:row.updated_at, ...data, source };
  }
  const originKey = (key:string|undefined, current:string) => key === 'legacy' ? null : key ?? current;
  const match = ' WHERE user_id=? AND connection_id=? AND source_key IS ? AND id=?';
  for (const [type,table] of [['history','query_history'],['favorites','query_favorites']] as const satisfies ReadonlyArray<readonly [string, Table]>) {
    http.get(base + type, { schema:{params,querystring:listScope} }, async (req, reply) => {
      const {scope,keys} = owner(req, req.params.connection_id, req.query.source);
      if (type === 'history') store.pruneQueryHistory();
      reply.header('Cache-Control','private, no-store');
      const condition = req.query.scope === 'other' ? 'IS NOT' : 'IS';
      const rows = store.all<Row>('SELECT id,updated_at,payload,source_key FROM ' + table +
        ' WHERE user_id=? AND connection_id=? AND source_key ' + condition + ' ? ORDER BY updated_at DESC,rowid DESC', ...scope, keys.id);
      return { items:rows.map(row => decode(row, keys.identity)) };
    });
    http.delete(base + type + '/:id', {schema:{params:item,querystring:recordScope}}, async req => {
      const {scope,keys} = owner(req, req.params.connection_id, req.query.source);
      if (!store.run('DELETE FROM ' + table + match, ...scope, originKey(req.query.origin,keys.id), req.params.id).changes) missing();
      return {ok:true};
    });
  }
  http.delete(base + 'history', {schema:{params,querystring:recordScope}}, async req => {
    const {scope,keys} = owner(req, req.params.connection_id, req.query.source);
    store.run('DELETE FROM query_history WHERE user_id=? AND connection_id=? AND source_key IS ?',
      ...scope, originKey(req.query.origin,keys.id));
    return {ok:true};
  });
  http.post(base + 'history', {schema:{params,querystring:currentScope,body:history}}, async req => {
    const {scope,keys,snapshot} = owner(req, req.params.connection_id, req.query.source);
    const query = validate(req.body.query);
    // Preserve sort key order and isolate duplicate detection by personal source.
    const digest = createHmac('sha256', Buffer.from(app.instance.key, 'base64'))
      .update(JSON.stringify(['query-history', ...scope, keys.id, query])).digest('hex');
    const payload = vault.encrypt({query, origin:snapshot(), duration:req.body.duration, count:req.body.count});
    return store.transaction(() => {
      store.pruneQueryHistory();
      const record = store.get<{id:string}>(`INSERT INTO query_history(id,user_id,connection_id,source_key,digest,payload,updated_at)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(user_id,connection_id,digest) DO UPDATE SET
        payload=excluded.payload,updated_at=excluded.updated_at RETURNING id`, id(), ...scope, keys.id, digest, payload, now());
      store.run(`DELETE FROM query_history WHERE rowid IN (SELECT rowid FROM query_history WHERE user_id=? AND connection_id=?
        ORDER BY updated_at DESC,rowid DESC LIMIT -1 OFFSET 100)`, ...scope);
      return record;
    });
  });
  http.post(base + 'favorites', {schema:{params,querystring:currentScope,body:favorite}}, async req => {
    const {scope,keys,snapshot} = owner(req, req.params.connection_id, req.query.source);
    const payload = vault.encrypt({name:title(req.body.name), query:validate(req.body.query), origin:snapshot()});
    const key = id();
    store.run('INSERT INTO query_favorites(id,user_id,connection_id,source_key,payload,updated_at) VALUES(?,?,?,?,?,?)',
      key, ...scope, keys.id, payload, now());
    return {id:key};
  });
  http.patch(base + 'favorites/:id', {schema:{params:item,querystring:recordScope,body:Type.Partial(favorite, {...strict,minProperties:1})}}, async req => {
    const {scope,keys,snapshot} = owner(req, req.params.connection_id, req.query.source);
    const origin = originKey(req.query.origin,keys.id);
    const args = [...scope, origin, req.params.id];
    const row = store.get<Row>('SELECT payload FROM query_favorites' + match, ...args);
    if (!row) return missing();
    if (req.body.query && origin !== keys.id)
      throw new AppError(409,'QUERY_SOURCE_MISMATCH','不能用当前查询覆盖其他来源的收藏。');
    const old = vault.decrypt<Payload>(row.payload);
    const payload = vault.encrypt({
      name: req.body.name === undefined ? old.name : title(req.body.name),
      query: req.body.query === undefined ? old.query : validate(req.body.query),
      origin: req.body.query === undefined ? old.origin : snapshot(),
    });
    store.run('UPDATE query_favorites SET payload=?,updated_at=?' + match, payload, now(), ...args);
    return {id:req.params.id};
  });
}
