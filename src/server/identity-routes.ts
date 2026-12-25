import { sessionCookie } from "../shared/brand.js";
import { uriProfile } from "../core/uri-profile.js";
import { removalInventory, removeConnectionFiles } from "../core/file-cleanup.js";
import { auditPage, AuditQuery } from "./audit.js";
import { isDeepStrictEqual } from "node:util";
import { memberReview, grantReview, connectionReview, removeReview } from "../shared/admin-confirmation.js";
import { requireConfirmation } from "../core/confirmation.js";
import { Type } from "@sinclair/typebox";
import type { Application } from "../core/application.js";
import { id, now } from "../core/store.js";
import { tokenHash } from "../core/security.js";
import {
  LoginSchema,
  SetupSchema,
  MemberCreateSchema,
  MemberUpdateSchema,
  Text,
  ConnectionInputSchema,
  ConnectionUpdateSchema,
  ConfirmationSchema,
  type Role,
  RoleSchema,
} from "../shared/contracts.js";
import { AppError } from "../core/errors.js";
import { defaultTimeouts } from "../shared/command-timeouts.js";
import { connectionSecret, environmentOf, validateConnection } from "../core/connections.js";
import { actor, administrator, access, waitingSignal, type Http } from "./http.js";
const MemberParams = Type.Object({ member_id: Text }),
  ConnectionParams = Type.Object({ connection_id: Text });
export function identityRoutes(http: Http, app: Application) {
  const { store, auth, connections } = app;
  function recheckAdmin(secret?: string) {
    if (!auth.session(secret).member.is_admin)
      throw new AppError(403, "ADMIN_REQUIRED", "此操作需要管理员权限。");
  }
  const issue = (
    reply: any,
    result: Awaited<ReturnType<typeof auth.login>>,
  ) => {
    reply.setCookie(sessionCookie, result.secret, {
      httpOnly: true,
      secure: app.settings.cookieSecure,
      sameSite: "strict",
      path: "/",
      maxAge: app.settings.sessionSeconds,
    });
    return { user: result.user, csrf_token: result.csrf_token };
  };
  http.get("/api/auth/status", async () => ({
    initialized: store.initialized(),
  }));
  http.post(
    "/api/auth/setup",
    { schema: { body: SetupSchema } },
    async (request, reply) => {
      auth.limiter.check(request.ip);
      return issue(
        reply,
        await auth.setup(
          request.body.username,
          request.body.password,
          request.body.setup_token,
        ),
      );
    },
  );
  http.post(
    "/api/auth/login",
    { schema: { body: LoginSchema } },
    async (request, reply) => {
      auth.limiter.check(request.ip);
      return issue(
        reply,
        await auth.login(request.body.username, request.body.password),
      );
    },
  );
  http.get("/api/auth/me", async (request) => ({
    user: actor(request),
    csrf_token: request.csrf,
  }));
  http.post("/api/auth/logout", async (request, reply) => {
    const member = actor(request);
    auth.logout(request.cookies[sessionCookie]!);
    await app.engine.invalidateLogin(member.id, tokenHash(request.cookies[sessionCookie]!));
    reply.clearCookie(sessionCookie, { path: "/" });
    return { ok: true };
  });
  http.get("/api/members", async (request) => {
    administrator(request);
    return {
      members: store
        .all(
          "SELECT id,username,is_admin,disabled,created_at FROM members ORDER BY username",
        )
        .map((r) => ({ ...r, is_admin: !!r.is_admin, disabled: !!r.disabled })),
    };
  });
  http.post(
    "/api/members",
    {
      schema: {
        body: MemberCreateSchema,
      },
    },
    async (request) => {
      const member = administrator(request);
      requireConfirmation(memberReview(null, request.body), request.body.confirmation);
      const created = await auth.add(
          request.body.username,
          request.body.password,
          request.body.is_admin ?? false,
          request.body.disabled ?? false,
          () => recheckAdmin(request.cookies[sessionCookie]),
        );
      store.audit(member.id, null, "member.create");
      return { member: created };
    },
  );
  http.put(
    "/api/members/:member_id",
    {
      schema: {
        params: MemberParams,
        body: MemberUpdateSchema,
      },
    },
    async (request) => {
      const member = administrator(request),
        updated = await auth.update(request.params.member_id, request.body, current => {
          recheckAdmin(request.cookies[sessionCookie]);
          requireConfirmation(memberReview(current, request.body), request.body.confirmation);
        });
      await app.engine.invalidateActor(updated.id);
      store.audit(member.id, null, "member.update");
      return { member: updated };
    },
  );
  http.get("/api/audit", { schema: { querystring: AuditQuery } },
    async (request) => auditPage(store, actor(request), request.query));
  http.get("/api/connections/:connection_id/uri-profile",
    { schema: { params: ConnectionParams } },
    async request => {
      const { connection } = access(app, request, request.params.connection_id, "admin");
      return uriProfile(connection, app.vault);
    },
  );
  http.get("/api/connections", async (request) => {
    const member = actor(request),
      rows = store.all<any>("SELECT * FROM connections ORDER BY position,id");
    return {
      connections: rows.flatMap((row) => {
        const role = store.role(member, row.id);
        return role ? [connections.present(row, role, member.is_admin)] : [];
      }),
      order_revision: store.state<number>("connection_order") ?? 0,
    };
  });
  http.put(
    "/api/connections/order",
    {
      schema: {
        body: Type.Object(
          {
            connection_ids: Type.Array(Text, {
              maxItems: 10000,
              uniqueItems: true,
            }),
            revision: Type.Integer({ minimum: 0 }),
          },
          { additionalProperties: false },
        ),
      },
    },
    async (request) => {
      const member = administrator(request),
        body = request.body;
      const revision = store.transaction(() => {
        const current = store.state<number>("connection_order") ?? 0,
          rows = store.all<{ id: string }>(
            "SELECT id FROM connections ORDER BY position,id",
          );
        if (body.revision !== current)
          throw new AppError(
            409,
            "ORDER_CHANGED",
            "连接列表已变化，请按最新顺序重试。",
          );
        if (
          body.connection_ids.length !== rows.length ||
          body.connection_ids.some((cid) => !rows.some((r) => r.id === cid))
        )
          throw new AppError(422, "ORDER_IDS", "排序必须包含全部连接。");
        body.connection_ids.forEach((cid, index) =>
          store.run("UPDATE connections SET position=? WHERE id=?", index, cid),
        );
        store.setState("connection_order", current + 1);
        return current + 1;
      });
      store.audit(member.id, null, "connection.reorder");
      return { order_revision: revision };
    },
  );
  http.post(
    "/api/connections/test-draft",
    { schema: { body: Type.Object({
      ...ConnectionInputSchema.properties,
      name: Type.Optional(Type.String({maxLength:128})),
      connection_id: Type.Optional(Text),
      revision: Type.Optional(Type.Number()),
    }, {additionalProperties:false}) } },
    async (request, reply) => {
      administrator(request);
      const body=request.body, cid=body.connection_id;
      if ((cid === undefined) !== (body.revision === undefined))
        throw new AppError(422,"CONNECTION_INPUT","请提供完整的连接编号和配置修订。");
      const signal=waitingSignal(reply);
      const check=()=>{
        recheckAdmin(request.cookies[sessionCookie]);
        if (cid && access(app,request,cid,"admin").connection.updated_at !== body.revision)
          throw new AppError(409,"CONNECTION_CHANGED","连接已变化，请刷新后重新编辑。");
      };
      return app.commands.run("test-draft",async()=>{
        check();
        const secret=connectionSecret(body,cid ? connections.resolve(cid) : undefined);
        const result=await connections.testDraft(secret,signal);
        check();
        return result;
      }, Number(request.headers["content-length"]) || 0,signal);
    },
  );
  http.post(
    "/api/connections",
    { schema: { body: ConnectionInputSchema } },
    async (request) => {
      const member = administrator(request),
        body = request.body;
      if (!body.uri || !body.name.trim())
        throw new AppError(422, "CONNECTION_INPUT", "请填写连接名称和 URI。");
      const secret = connectionSecret(body);
      await validateConnection(secret, app.settings.dataDir);
      recheckAdmin(request.cookies[sessionCookie]);
      const cid = id(),
        time = now();
      store.transaction(() => {
        store.run(
          "INSERT INTO connections(id,name,environment_name,environment_color,secret,read_only,created_at,updated_at,position) VALUES (?,?,?,?,?,?,?,?,?)",
          cid,
          body.name.trim(),
          body.environment?.name ?? null,
          body.environment?.color ?? null,
          app.vault.encrypt(secret),
          Number(body.read_only ?? false),
          time,
          time,
          store.get(
            "SELECT COALESCE(MAX(position),-1)+1 AS value FROM connections",
          )!.value,
        );
        store.setState(
          "connection_order",
          (store.state<number>("connection_order") ?? 0) + 1,
        );
      });
      store.audit(member.id, cid, "connection.create");
      return {
        id: cid,
        connection: connections.present(connections.resolve(cid), "admin", true),
      };
    },
  );
  function idle(cid: string) {
    app.commands.assertIdle(cid);
    store.assertIdle(cid);
    if (
      store.get(
        "SELECT id FROM tasks WHERE state IN ('queued','running','cancelling','needs_recovery') AND json_extract(payload,'$.config_id')=? LIMIT 1",
        cid,
      )
    )
      throw new AppError(
        409,
        "TASK_BUSY",
        "连接仍用于配置服务器维护，请先完成或恢复任务。",
      );
  }
  http.put(
    "/api/connections/:connection_id",
    { schema: { params: ConnectionParams, body: ConnectionUpdateSchema } },
    async (request) => {
      const member = administrator(request),
        cid = request.params.connection_id;
      access(app, request, cid, "admin");
      const old = connections.resolve(cid),
        body = request.body;
      if (!body.name.trim()) throw new AppError(422, "CONNECTION_INPUT", "请填写连接名称。");
      if (old.updated_at !== body.revision)
        throw new AppError(409, "CONNECTION_CHANGED", "连接已变化，请刷新后重新编辑。");
      requireConfirmation(connectionReview(connections.present(old, "admin", true), body), body.confirmation);
      const previous = old.timeouts ?? defaultTimeouts;
      const secret = connectionSecret(body,old);
      const { options, timeouts } = secret;
      const readOnly = Number(body.read_only ?? old.read_only);
      const changed = !isDeepStrictEqual(previous, timeouts) || secret.uri !== old.uri || !isDeepStrictEqual(options,old.options) || readOnly !== old.read_only;
      const name = body.name.trim();
      const environment = body.environment === undefined ? environmentOf(old) : body.environment;
      const display = [name, environment?.name ?? null, environment?.color ?? null];
      if (changed) await validateConnection(secret, app.settings.dataDir);
      await app.groups.locks.run(cid, async () => {
        recheckAdmin(request.cookies[sessionCookie]);
        if (access(app, request, cid, "admin").connection.updated_at !== body.revision)
          throw new AppError(409, "CONNECTION_CHANGED", "连接已变化，请刷新后重新编辑。");
        const revision = Math.max(now(), old.updated_at + 0.001);
        if (!changed) {
          if (old.name === name && isDeepStrictEqual(environment, environmentOf(old))) return;
          store.run("UPDATE connections SET name=?,environment_name=?,environment_color=?,runtime_revision=COALESCE(runtime_revision,updated_at),updated_at=? WHERE id=?",
            ...display, revision, cid);
        } else {
          idle(cid);
          store.run("UPDATE connections SET name=?,environment_name=?,environment_color=?,secret=?,read_only=?,updated_at=?,runtime_revision=? WHERE id=?",
            ...display, app.vault.encrypt(secret), readOnly, revision, revision, cid);
          await app.engine.invalidate(cid);
          await connections.invalidate(cid);
        }
        store.audit(member.id, cid, "connection.update");
      });
      return {
        connection: connections.present(connections.resolve(cid), "admin", true),
      };
    },
  );
  http.get("/api/connections/:connection_id/removal-review",{schema:{params:ConnectionParams}},async request=>{
    const member=administrator(request),cid=request.params.connection_id;
    store.access(member,cid,"admin");
    return app.files.withConnections([cid],async()=>{
      const {summary}=await removalInventory(app,cid);
      recheckAdmin(request.cookies[sessionCookie]);
      const {connection}=store.access(member,cid,"admin");
      return {inventory:summary,revision:connection.updated_at};
    });
  });
  http.delete(
    "/api/connections/:connection_id",
    { schema: { params: ConnectionParams, body: Type.Object(
      { confirmation: Type.Optional(ConfirmationSchema) }, { additionalProperties: false },
    ) } },
    async (request) => {
      const member = administrator(request), cid = request.params.connection_id;
      const check = () => {
        recheckAdmin(request.cookies[sessionCookie]);
        store.access(member,cid,"admin");
        idle(cid);
        return member;
      };
      check();
      await app.groups.locks.run(cid, () =>
        removeConnectionFiles(app,cid,check,async summary=>{
          const {connection}=store.access(member,cid,"admin");
          requireConfirmation(removeReview(connection,summary),request.body.confirmation);
          await app.engine.invalidate(cid,"connection_removed");
          await connections.invalidate(cid);
        },()=>store.transaction(()=>{
          // Capture the audited name and environment before deleting the connection.
          store.audit(member.id,cid,"connection.delete");
          store.run("DELETE FROM connections WHERE id=?", cid);
          store.setState("connection_order",(store.state<number>("connection_order")??0)+1);
        })));
      return { ok: true };
    },
  );
  http.get(
    "/api/connections/:connection_id/grants",
    { schema: { params: ConnectionParams } },
    async (request) => {
      administrator(request);
      const cid = request.params.connection_id;
      const { connection } = access(app, request, cid, "admin");
      const effective = store.effectiveGrants(connection);
      return {
        // Keep the original list strictly limited to explicit grants.
        grants: effective.flatMap(({user_id,username,direct_role}) =>
          direct_role ? [{user_id,username,role:direct_role}] : []),
        effective_grants: effective,
      };
    },
  );
  http.put(
    "/api/connections/:connection_id/grants",
    {
      schema: {
        params: ConnectionParams,
        body: Type.Object(
          { user_id: Text, role: Type.Union([RoleSchema, Type.Null()]), confirmation: Type.Optional(ConfirmationSchema) },
          { additionalProperties: false },
        ),
      },
    },
    async (request) => {
      const member = administrator(request),
        cid = request.params.connection_id,
        { user_id, role } = request.body;
      const { connection } = access(app, request, cid, "admin");
      const target = store.member(user_id);
      if (!target)
        throw new AppError(404, "MEMBER_NOT_FOUND", "成员不存在。");
      const existing = store.get<{ role: Role }>(
        "SELECT role FROM grants WHERE connection_id=? AND user_id=?", cid, user_id,
      )?.role ?? null;
      requireConfirmation(grantReview(connection, target, existing, role), request.body.confirmation);
      if (role === null)
        store.run(
          "DELETE FROM grants WHERE connection_id=? AND user_id=?",
          cid,
          user_id,
        );
      else
        store.run(
          "INSERT INTO grants VALUES (?,?,?) ON CONFLICT(connection_id,user_id) DO UPDATE SET role=excluded.role",
          cid,
          user_id,
          role,
        );
      await app.engine.invalidateActor(user_id, cid);
      store.audit(member.id, cid, "grant.update");
      return { ok: true };
    },
  );
}
