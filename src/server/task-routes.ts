import { sessionCookie } from "../shared/brand.js";
import { cleanup,previewCleanup } from "../core/file-cleanup.js";
import { ListQuery, filePage, jobPage } from "./tool-lists.js";
import { Type } from "@sinclair/typebox";
import { createReadStream } from "node:fs";
import type { Application } from "../core/application.js";
import { AppError } from "../core/errors.js";
import {
  Text,
  ConfirmationSchema,
  GroupSchema,
  JobSchema,
  QueryExportSchema,
  type GroupInput,
} from "../shared/contracts.js";
import { actor, administrator, access, download, type Http } from "./http.js";
const Params = Type.Object({ connection_id: Text }),
  JobParams = Type.Object({ connection_id: Text, job_id: Text });
export function taskRoutes(http: Http, app: Application) {
  http.get(
    "/api/tools",
    {
      schema: {
        querystring: Type.Object({ refresh: Type.Optional(Type.Boolean()) }),
      },
    },
    async (request) => {
      actor(request);
      return { tools: await app.tools.statuses(request.query.refresh) };
    },
  );
  http.get(
    "/api/connections/:connection_id/jobs",
    { schema: { params: Params, querystring: ListQuery } },
    async (request) => {
      const cid = request.params.connection_id;
      access(app, request, cid, "admin");
      if(Object.keys(request.query).length)return jobPage(app.store,cid,request.query);
      return { jobs: app.store.tasks(cid, "tool") };
    },
  );
  http.post(
    "/api/connections/:connection_id/jobs",
    { schema: { params: Params, body: JobSchema } },
    async (request) => {
      const cid = request.params.connection_id;
      access(app, request, cid, "admin");
      const configId = request.body.options?.config_server_connection_id;
      const job = await app.files.withConnections(
        [cid, ...(typeof configId === "string" ? [configId] : [])],
        () => app.tools.submit(actor(request).id, cid, request.body),
      );
      return { job, id: job.id };
    },
  );
  http.post("/api/connections/:connection_id/jobs/query-export",
    { schema: { params: Params, body: QueryExportSchema } },
    async request => {
      const cid = request.params.connection_id;
      access(app, request, cid, "admin");
      const job = await app.files.withConnections([cid], () =>
        app.tools.submitExport(actor(request).id, cid, request.body));
      return { id: job.id, job };
    },
  );
  const task = (cid: string, jid: string, kind: string) => {
    const row = app.store.task(cid, jid);
    if (row.kind !== kind)
      throw new AppError(404, "TASK_NOT_FOUND", "任务不存在。");
    return row;
  };
  http.get(
    "/api/connections/:connection_id/jobs/:job_id",
    { schema: { params: JobParams } },
    async (request) => {
      const { connection_id: cid, job_id } = request.params;
      access(app, request, cid, "admin");
      const job=task(cid,job_id,"tool");
      if(Array.isArray(job.artifacts)){
        const ids=job.artifacts.map((file:any)=>typeof file==="string"?file:file.id??file.file_id);
        const removed=app.store.all(`SELECT file_id,status FROM file_removals r WHERE connection_id=?
          AND file_id IN (SELECT value FROM json_each(?)) AND status IN ('deleted','unknown','missing')
          AND NOT EXISTS(SELECT 1 FROM files WHERE id=r.file_id)`,cid,JSON.stringify(ids));
        const states=new Map(removed.map(r=>[r.file_id,r.status]));
        job.artifacts=job.artifacts.map((item:any)=>{
          const file=typeof item==="string"?{id:item}:item;
          const status=states.get(file.id??file.file_id);
          return status?{...file,removal_status:status}:item;
        });
      }
      return {job};
    },
  );
  http.post(
    "/api/connections/:connection_id/jobs/:job_id/cancel",
    { schema: { params: JobParams } },
    async (request) => {
      const { connection_id: cid, job_id } = request.params;
      access(app, request, cid, "admin");
      return { job: app.tools.cancel(cid, job_id) };
    },
  );
  http.post(
    "/api/connections/:connection_id/jobs/:job_id/recover",
    {
      schema: {
        params: JobParams,
        body: Type.Object(
          { confirmation: Type.Optional(ConfirmationSchema) },
          { additionalProperties: false },
        ),
      },
    },
    async (request) => {
      const { connection_id: cid, job_id } = request.params;
      access(app, request, cid, "admin");
      return {
        job: await app.tools.recover(
          actor(request).id,
          cid,
          job_id,
          request.body.confirmation,
        ),
      };
    },
  );
  http.post(
    "/api/connections/:connection_id/jobs/:job_id/verify",
    {
      schema: {
        params: JobParams,
        body: Type.Object(
          {
            confirmation: Type.Optional(ConfirmationSchema),
            result: Type.Union([
              Type.Literal("succeeded"),
              Type.Literal("partial"),
              Type.Literal("failed"),
            ]),
            note: Type.String({ minLength: 1, maxLength: 2000 }),
          },
          { additionalProperties: false },
        ),
      },
    },
    async (request) => {
      const { connection_id: cid, job_id } = request.params;
      access(app, request, cid, "admin");
      return {
        job: app.tools.verify(
          actor(request).id,
          cid,
          job_id,
          request.body.confirmation,
          request.body.result,
          request.body.note,
        ),
      };
    },
  );
  http.get(
    "/api/connections/:connection_id/files",
    { schema: { params: Params, querystring: ListQuery } },
    async (request) => {
      const cid = request.params.connection_id;
      access(app, request, cid, "admin");
      if(Object.keys(request.query).length)return filePage(app,cid,actor(request),request.query);
      return { files: app.files.list(cid) };
    },
  );
  http.get("/api/connections/:connection_id/files/:file_id/metadata",
    {schema:{params:Type.Object({connection_id:Text,file_id:Text})}},async request=>{
      const {connection_id:cid,file_id}=request.params;
      access(app,request,cid,"admin");
      const result=await filePage(app,cid,actor(request),{},file_id);
      if(!result.files.length)throw new AppError(404,"FILE_NOT_FOUND","文件已删除或不可访问。");
      return {file:result.files[0]};
    });
  http.post(
    "/api/connections/:connection_id/files",
    { schema: { params: Params, querystring: ListQuery } },
    async (request) => {
      const cid = request.params.connection_id;
      access(app, request, cid, "admin");
      const file = await request.file();
      if (!file) throw new AppError(422, "UPLOAD_REQUIRED", "请选择文件。");
      return app.files.upload(cid, actor(request).id, file.filename, file.file);
    },
  );
  const FileIds=Type.Array(Type.String({minLength:1,maxLength:128}),{minItems:1,maxItems:500,uniqueItems:true});
  const guard=(secret:string|undefined,cid:string)=>()=>{
    const member=app.auth.session(secret).member;
    if(!member.is_admin)throw new AppError(403,"ADMIN_REQUIRED","永久删除文件需要平台管理员权限。");
    app.store.access(member,cid,"admin");
    return member;
  };
  http.post("/api/connections/:connection_id/files/cleanup-preview",
    {schema:{params:Params,body:Type.Object({file_ids:FileIds},{additionalProperties:false})}},
    async request=>{
      administrator(request);
      const cid=request.params.connection_id;
      return previewCleanup(app,cid,request.body.file_ids,guard(request.cookies[sessionCookie],cid));
    });
  http.post("/api/connections/:connection_id/files/cleanup",
    {schema:{params:Params,body:Type.Object({file_ids:FileIds,confirmation:Type.Optional(ConfirmationSchema)},{additionalProperties:false})}},
    async request=>{
      administrator(request);
      const cid=request.params.connection_id;
      if(request.body.file_ids.some(id=>app.files.usage(id)))throw new AppError(409,"FILE_BUSY","文件正在下载或复制，请完成后再核对。");
      return cleanup(app,cid,request.body.file_ids,request.body.confirmation,guard(request.cookies[sessionCookie],cid));
    });
  http.post(
    "/api/connections/:connection_id/files/copy",
    {
      schema: {
        params: Params,
        body: Type.Object(
          { source_connection_id: Text, file_id: Text },
          { additionalProperties: false },
        ),
      },
    },
    async (request) => {
      const cid = request.params.connection_id,
        { source_connection_id, file_id } = request.body;
      access(app, request, cid, "admin");
      access(app, request, source_connection_id, "admin");
      return app.files.copy(
        source_connection_id,
        file_id,
        cid,
        actor(request).id,
        () => {
          const member=app.auth.session(request.cookies[sessionCookie]).member;
          app.store.access(member,source_connection_id,"admin");
          app.store.access(member,cid,"admin");
        },
      );
    },
  );
  http.get(
    "/api/connections/:connection_id/files/:file_id",
    { schema: { params: Type.Object({ connection_id: Text, file_id: Text }) } },
    async (request, reply) => {
      const cid = request.params.connection_id;
      access(app, request, cid, "admin");
      const {file,release}=await app.files.download(cid, request.params.file_id,()=>{
        app.store.access(app.auth.session(request.cookies[sessionCookie]).member,cid,"admin");
      });
      if(reply.raw.destroyed){ release();return; }
      reply.raw.once("finish",release).once("close",release);
      try{
        download(reply, file.name);
        reply.header("Content-Length", String(file.size));
        return reply.send(createReadStream(file.path));
      }catch(error){release();throw error;}
    },
  );
  const base = "/api/connections/:connection_id/principal-groups";
  http.get(base, {
    schema: { params: Params, querystring: Type.Object({ role_db: Type.Optional(Text) }, { additionalProperties: false }) },
  }, async (request) => {
    const cid = request.params.connection_id;
    access(app, request, cid, "admin");
    const roleDb = request.query.role_db ?? "admin";
    return { role_db: roleDb, groups: await app.groups.list(actor(request).id, cid, roleDb) };
  });
  http.post(
    base + "/plans",
    { schema: { params: Params, body: GroupSchema } },
    async (request) => {
      const cid = request.params.connection_id;
      access(app, request, cid, "admin");
      return app.groups.preview(
        actor(request).id,
        cid,
        request.body as GroupInput,
      );
    },
  );
  http.post(
    base + "/plans/:plan_id/execute",
    {
      schema: {
        params: Type.Object({ connection_id: Text, plan_id: Text }),
        body: Type.Object(
          {
            confirmation: Type.Optional(ConfirmationSchema),
            command: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
          },
          { additionalProperties: false },
        ),
      },
    },
    async (request) => {
      const { connection_id: cid, plan_id } = request.params;
      access(app, request, cid, "admin");
      return app.groups.submit(
        actor(request).id,
        cid,
        plan_id,
        request.body.confirmation,
        request.body.command,
      );
    },
  );
  http.get(base + "/jobs", { schema: { params: Params } }, async (request) => {
    const cid = request.params.connection_id;
    access(app, request, cid, "admin");
    return {
      jobs: app.store
        .tasks(cid, "group")
        .map((t) => ({
          id: t.id,
          state: t.state,
          created_at: t.created_at,
          action: t.plan.action,
        })),
    };
  });
  http.get(
    base + "/jobs/:job_id",
    { schema: { params: JobParams } },
    async (request) => {
      const { connection_id: cid, job_id } = request.params;
      access(app, request, cid, "admin");
      return task(cid, job_id, "group");
    },
  );
  http.post(
    base + "/jobs/:job_id/cancel",
    { schema: { params: JobParams } },
    async (request) => {
      const { connection_id: cid, job_id } = request.params;
      access(app, request, cid, "admin");
      task(cid, job_id, "group");
      return app.groups.cancel(cid, job_id);
    },
  );
  http.post(
    base + "/jobs/:job_id/recheck",
    { schema: { params: JobParams } },
    async (request) => {
      const { connection_id: cid, job_id } = request.params;
      access(app, request, cid, "admin");
      task(cid, job_id, "group");
      return app.groups.reconcile(actor(request).id, cid, job_id);
    },
  );
}
