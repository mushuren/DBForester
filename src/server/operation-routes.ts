import { sessionCookie } from "../shared/brand.js";
import { Type } from "@sinclair/typebox";
import type { FastifyRequest } from "fastify";
import type { Application } from "../core/application.js";
import { AppError } from "../core/errors.js";
import { runtimeRevision } from "../core/store.js";
import { OperationId, Text } from "../shared/contracts.js";
import { access, actor, type Http } from "./http.js";

const params = Type.Object({ connection_id: Text, operation_id: OperationId });
const empty = Type.Object({}, { additionalProperties: false });
const base = "/api/connections/:connection_id/operations";
const item = base + "/:operation_id";

export function operationRoutes(http: Http, app: Application) {
  const { operations } = app;
  const owner = (request: FastifyRequest, cid: string) => {
    access(app, request, cid);
    return actor(request).id;
  };
  http.get(base, { schema: {
    params: Type.Object({ connection_id: Text }),
    querystring: Type.Object({ offset: Type.Optional(Type.Integer({ minimum: 0 })) }, { additionalProperties: false }),
  } }, (request, reply) => {
    const cid = request.params.connection_id;
    reply.header("Cache-Control", "no-store");
    return operations.list(owner(request, cid), cid, request.query.offset ?? 0);
  });
  http.get(item, { schema: { params } }, (request, reply) => {
    const { connection_id: cid, operation_id } = request.params;
    reply.header("Cache-Control", "no-store");
    return operations.get(owner(request, cid), cid, operation_id);
  });
  http.post(item + "/received", { schema: { params, body: empty } }, request => {
    const { connection_id: cid, operation_id } = request.params;
    return operations.received(owner(request, cid), cid, operation_id);
  });
  http.post(item + "/verify", { schema: { params, body: empty } }, request => {
    const { connection_id: cid, operation_id } = request.params;
    const { connection, role } = access(app, request, cid);
    return app.commands.run(cid, () => operations.verify(actor(request).id, connection, operation_id, () => {
      const latest = app.store.access(app.auth.session(request.cookies[sessionCookie]).member, cid);
      if (latest.role !== role || runtimeRevision(latest.connection) !== runtimeRevision(connection))
        throw new AppError(409, "CONNECTION_CHANGED", "连接或权限已变化，请重新核对。");
    }));
  });
  http.post(item + "/resolve", { schema: { params, body: Type.Object({
    confirm: Type.Literal(true), review: Type.Optional(OperationId),
  }, { additionalProperties: false }) } }, request => {
    const { connection_id: cid, operation_id } = request.params;
    return operations.resolve(owner(request, cid), cid, operation_id, request.body.review);
  });
}
