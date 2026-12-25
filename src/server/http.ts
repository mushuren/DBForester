import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { Member, Role } from "../shared/contracts.js";
import type { Application } from "../core/application.js";
import { AppError } from "../core/errors.js";
export type Http = FastifyInstance<any, any, any, any, TypeBoxTypeProvider>;
// An IncomingMessage also closes when its body finishes normally. Only an
// unfinished response closing means the caller stopped waiting.
export function waitingSignal(reply: FastifyReply) {
  const controller = new AbortController();
  if (reply.raw.destroyed && !reply.raw.writableEnded) controller.abort();
  else reply.raw.once("close", () => {
    if (!reply.raw.writableEnded) controller.abort();
  });
  return controller.signal;
}
declare module "fastify" {
  interface FastifyRequest {
    member: Member | null;
    csrf: string;
    counted: boolean;
  }
}
export const actor = (request: FastifyRequest) => {
  if (!request.member) throw new AppError(401, "AUTH_REQUIRED", "请先登录。");
  return request.member;
};
export const administrator = (request: FastifyRequest) => {
  const member = actor(request);
  if (!member.is_admin)
    throw new AppError(403, "ADMIN_REQUIRED", "此操作需要管理员权限。");
  return member;
};
export const access = (
  app: Application,
  request: FastifyRequest,
  cid: string,
  role: Role = "reader",
) => app.store.access(actor(request), cid, role);
export function download(reply: FastifyReply, name: string) {
  reply
    .header("Content-Type", "application/octet-stream")
    .header(
      "Content-Disposition",
      "attachment; filename*=UTF-8''" +
        encodeURIComponent(name).replaceAll("'", "%27"),
    )
    .header("X-Content-Type-Options", "nosniff");
}
