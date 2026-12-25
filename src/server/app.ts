import { resetConfirmation, resetCookie, sessionCookie } from "../shared/brand.js";
import path from "node:path";
import Fastify, { type FastifyError, type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import staticFiles from "@fastify/static";
import { Type } from "@sinclair/typebox";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { Application } from "../core/application.js";
import { readAppInfo } from "../core/app-info.js";
import { openInstance, type Settings } from "../core/config.js";
import { AppError, classify, errorBody } from "../core/errors.js";
import { equal, token } from "../core/security.js";
import { identityRoutes } from "./identity-routes.js";
import { operationRoutes } from "./operation-routes.js";
import { databaseRoutes } from "./database-routes.js";
import { queryRoutes } from "./query-routes.js";
import { preferenceRoutes } from "./preference-routes.js";
import { taskRoutes } from "./task-routes.js";

export async function createServer(settings: Settings) {
  const http = Fastify({
    logger: false,
    bodyLimit: 16 * 1024 * 1024,
    requestTimeout: 120000,
    connectionTimeout: 120000,
    keepAliveTimeout: 5000,
    ajv: { customOptions: { removeAdditional: false } },
  }).withTypeProvider<TypeBoxTypeProvider>();
  const opened = await openInstance(settings);
  let app!: Application;
  try {
    app = new Application(settings, opened.instance);
    await app.initialize();
  } catch (error) {
    await app?.close().catch(() => {});
    await opened.release();
    throw error;
  }
  let active = 0,
    resetting = false,
    closing = false;
  http.decorateRequest("member", null);
  http.decorateRequest("csrf", "");
  http.decorateRequest("counted", false);
  await http.register(cookie);
  await http.register(multipart, {
    limits: { files: 1, fields: 0, fileSize: settings.maxUploadBytes },
    throwFileSizeLimit: true,
  });
  const publicPaths = new Set([
    "/api/auth/status",
    "/api/auth/setup",
    "/api/auth/login",
    "/api/auth/reset-status",
    "/api/auth/reset-challenge",
    "/api/auth/reset",
  ]);
  http.addHook("onRequest", async (request, reply) => {
    if (closing || resetting || app.store.state("reset_pending"))
      throw new AppError(
        503,
        "INSTANCE_BUSY",
        "实例正在停止或重置，请稍后重试。",
      );
    active++;
    request.counted = true;
    reply
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "same-origin")
      .header("X-Frame-Options", "DENY");
    if (request.url.startsWith("/api/")) {
      reply.header("Cache-Control", "no-store");
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
        const origin = request.headers.origin;
        if (
          request.headers["sec-fetch-site"] === "cross-site" ||
          (origin && origin !== request.protocol + "://" + request.headers.host &&
            origin !== settings.publicOrigin)
        )
          throw new AppError(403, "ORIGIN", "请求来源不受信任。");
      }
      if (!publicPaths.has(request.url.split("?")[0])) {
        const session = app.auth.session(request.cookies[sessionCookie]);
        request.member = session.member;
        request.csrf = session.csrf;
        if (
          !["GET", "HEAD", "OPTIONS"].includes(request.method) &&
          !equal(String(request.headers["x-csrf-token"] ?? ""), session.csrf)
        )
          throw new AppError(403, "CSRF", "请求校验失败，请刷新后重试。");
      }
    }
  });
  http.addHook("onResponse", async (request) => {
    if (request.counted) {
      active--;
      request.counted = false;
    }
  });
  http.addHook("onRequestAbort", async (request) => {
    if (request.counted) {
      active--;
      request.counted = false;
    }
  });
  http.setErrorHandler((error, request, reply) => {
    const typed = error as FastifyError;
    const issue = typed.validation
      ? new AppError(
          422,
          "VALIDATION",
          "请求参数格式不正确。",
          "failed",
          typed.validation.map((v) => ({
            path: v.instancePath,
            rule: v.keyword,
          })),
        )
      : typed.code === "FST_REQ_FILE_TOO_LARGE"
        ? new AppError(413, "FILE_TOO_LARGE", "文件超过上传限制。")
        : classify(error);
    if (issue.code === "MONGODB_ERROR" && issue.status === 403) {
      const cid = (request.params as {connection_id?: string})?.connection_id;
      if (cid) app.connections.invalidateAuthorization(cid);
    }
    if (issue.code === "INTERNAL_ERROR")
      console.error(JSON.stringify({request_id: request.id, code: issue.code}));
    reply.status(issue.status).send(errorBody(issue));
  });
  http.get("/health", async () => ({
    status: "ok",
    mongodb_baseline: "8.0",
  }));
  // Snapshot this build at startup, even if another build replaces the files on disk.
  const infoFile = import.meta.filename.endsWith(".ts") ? "package.json" : "dist/server/build-info.json";
  const appInfo = await readAppInfo(path.join(settings.root, infoFile));
  http.get("/api/app/info", async () => appInfo);
  identityRoutes(http, app);
  preferenceRoutes(http, app);
  await http.register(async database => {
    // Once the request is complete, queue and MongoDB deadlines own the wait.
    // Keep the HTTP idle limit while receiving uploads and sending results.
    const waiting = new WeakMap<FastifyRequest, number>();
    database.addHook("preHandler", async (request, reply) => {
      const socket = request.raw.socket;
      const received = () => {
        if (socket?.timeout && !reply.raw.destroyed && !reply.raw.headersSent) {
          waiting.set(request, socket.timeout);
          socket.setTimeout(0);
        }
      };
      if (request.raw.complete) received();
      else request.raw.once("end", received);
    });
    database.addHook("onSend", async (request, _reply, payload) => {
      const limit = waiting.get(request);
      if (limit) request.raw.socket?.setTimeout(limit);
      return payload;
    });
    databaseRoutes(database, app);
    operationRoutes(database, app);
  });
  queryRoutes(http, app);
  taskRoutes(http, app);
  const challenges = new Map<string, number>();
  function local(request: {
    ip: string;
    protocol: string;
    headers: Record<string, unknown>;
  }) {
    try {
      const ip = request.ip.replace(/^::ffff:/, ""),
        host = new URL("http://" + request.headers.host).hostname;
      return (
        (ip === "127.0.0.1" || ip === "::1") &&
        ["localhost", "127.0.0.1", "[::1]"].includes(host) &&
        !Object.keys(request.headers).some(
          (h) =>
            h === "forwarded" ||
            h.startsWith("x-forwarded-") ||
            h === "x-real-ip",
        ) &&
        !["cross-site", "same-site"].includes(
          String(request.headers["sec-fetch-site"]),
        ) &&
        (!request.headers.origin ||
          request.headers.origin ===
            request.protocol + "://" + request.headers.host)
      );
    } catch {
      return false;
    }
  }
  const reason = "请在部署主机上通过 127.0.0.1 或 localhost 直接访问后重置。";
  http.get("/api/auth/reset-status", async (request) => {
    const isLocal = local(request);
    const { executing, queued } = app.commands.activity;
    // A write cursor can still have unread results while no request is on the wire.
    const pending = isLocal ? Math.max(executing + queued, app.store.activeOperationCount()) : 0;
    return {
      allowed: isLocal && !pending,
      reason: !isLocal ? reason : pending ? "仍有数据库操作未完成或批量结果未读完，请处理后重新检查。" : null,
      pending_requests: isLocal ? Math.max(0, active - 1) : 0,
      pending_operations: pending,
    };
  });
  http.get("/api/auth/reset-challenge", async (request, reply) => {
    if (!local(request)) throw new AppError(403, "LOCAL_RESET", reason);
    app.auth.limiter.check("reset:" + request.ip);
    for (const [value, expires] of challenges)
      if (expires < Date.now()) challenges.delete(value);
    const challenge = token();
    challenges.set(challenge, Date.now() + 120000);
    reply.setCookie(resetCookie, challenge, {
      httpOnly: true,
      sameSite: "strict",
      secure: settings.cookieSecure,
      path: "/api/auth",
      maxAge: 120,
    });
    return { challenge, confirmation: resetConfirmation };
  });
  http.post(
    "/api/auth/reset",
    {
      schema: {
        body: Type.Object(
          {
            challenge: Type.String({ maxLength: 256 }),
            confirmation: Type.String({ maxLength: 100 }),
          },
          { additionalProperties: false },
        ),
      },
    },
    async (request, reply) => {
      if (!local(request)) throw new AppError(403, "LOCAL_RESET", reason);
      const { challenge, confirmation } = request.body;
      if (confirmation !== resetConfirmation)
        throw new AppError(
          422,
          "CONFIRMATION",
          "请输入完整确认文字：" + resetConfirmation,
        );
      if (
        !equal(challenge, request.cookies[resetCookie] ?? "") ||
        (challenges.get(challenge) ?? 0) < Date.now()
      )
        throw new AppError(
          403,
          "RESET_CHALLENGE",
          "重置确认已失效，请重新确认。",
        );
      if (active > 1)
        throw new AppError(
          409,
          "REQUESTS_ACTIVE",
          "仍有请求执行中，请等待完成后重置。",
        );
      app.commands.assertIdle();
      app.store.assertIdle();
      resetting = true;
      challenges.delete(challenge);
      try {
        const setup_token = await app.reset();
        reply
          .clearCookie(resetCookie, { path: "/api/auth" })
          .clearCookie(sessionCookie, { path: "/" });
        return { initialized: false, setup_token };
      } finally {
        resetting = false;
      }
    },
  );
  await http.register(staticFiles, {
    root: settings.frontendDir,
    index: "index.html",
    wildcard: false,
  });
  http.setNotFoundHandler((request, reply) => {
    if (
      request.url.startsWith("/api") ||
      request.url.startsWith("/health") ||
      request.method !== "GET"
    )
      return reply
        .status(404)
        .send(errorBody(new AppError(404, "NOT_FOUND", "接口不存在。")));
    return reply.sendFile("index.html");
  });
  http.addHook("onClose", async () => {
    closing = true;
    try {
      await app.close();
    } finally {
      await opened.release();
    }
  });
  let started = false;
  return {
    http,
    application: app,
    activity: () => ({ tasks: app.store.activeTaskCount(), pendingReview: app.store.pendingReviewCount(), requests: active, ...app.commands.activity, ...app.engine.activity() }),
    async listen() {
      if (started) return;
      try {
        await http.listen({ host: settings.host, port: settings.port });
        started = true;
        app.start();
      } catch (error) {
        await http.close();
        throw error;
      }
    },
    async close() {
      closing = true;
      app.commands.stop();
      await http.close();
    },
  };
}
