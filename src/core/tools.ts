import { jobReview, toolReview } from '../shared/confirmation.js';
import { requireConfirmation } from './confirmation.js';
import type { Confirmation } from '../shared/contracts.js';
import { spawn, fork, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ToolLog, warnIncompleteLog } from "./tool-log.js";
import type { Document } from "mongodb";
import { Store, id, now, runtimeRevision, type Task } from "./store.js";
import { Connections } from "./connections.js";
import { Files } from "./files.js";
import { Maintenance } from "./maintenance.js";
import { AppError, classify } from "./errors.js";
import { metadata, flags, validateSpec } from "./tool-options.js";
import { toolWrites } from "./policy.js";
import { protect } from "./private-files.js";
import type { Settings } from "./config.js";
import type { QueryExportInput, ToolSpec } from "../shared/contracts.js";
import { exportReview, planExport } from "../shared/query-export.js";
import { canonicalFilter, queryFilename, writeQueryFile } from "./private-query.js";
import type { DocumentTargets } from "./document-targets.js";
import { permissionReport } from "./permission-report.js";
import { blocked, decide } from "../shared/permissions.js";
import { toolRule } from "../shared/tool-permissions.js";

interface ToolStatus {
  available: boolean;
  installed_version?: string;
  unavailable_reason?: string;
  executable?: string;
}
const activeStates = ["queued", "running", "cancelling"];
export class Tools {
  private stopped = true;
  private queue: Task[] = [];
  // Never serialize a personal filter with the task. A restarted task cannot
  // reconstruct the predicate and must stop instead of exporting every row.
  private readonly queries = new WeakMap<Task, string>();
  private active = new Map<
    string,
    { task: Task; promise: Promise<void>; worker?: ChildProcess; log?: ToolLog }
  >();
  private availability = new Map<string, ToolStatus>();
  private scanning?: { refresh: boolean; result: ReturnType<Tools["scanStatuses"]> };
  readonly maintenance: Maintenance;
  constructor(
    private store: Store,
    private connections: Connections,
    readonly files: Files,
    private settings: Settings,
    private targets: DocumentTargets,
  ) {
    this.maintenance = new Maintenance(store, connections, files, (task) =>
      this.guard(task),
    );
  }
  async statuses(refresh = false) {
    // An explicit refresh must not reuse a scan that can return cached data.
    if (refresh && this.scanning && !this.scanning.refresh) await this.scanning.result;
    if (this.scanning) return this.scanning.result;
    const result = this.scanStatuses(refresh).finally(() => {
      this.scanning = undefined;
    });
    this.scanning = { refresh, result };
    return result;
  }
  private async scanStatuses(refresh: boolean) {
    // Creating processes can block the Windows event loop on first use. Give
    // each pair time to report its exit before starting the next pair.
    const results = [];
    for (let i = 0; i < metadata.length; i += 2) {
      const pair = metadata.slice(i, i + 2);
      const statuses = await Promise.all(pair.map(async (meta) => ({
        ...meta,
        ...(await this.detect(meta.name, refresh)),
        executable: undefined,
      })));
      results.push(...statuses);
    }
    return results;
  }
  private async detect(name: string, refresh = false): Promise<ToolStatus> {
    if (!metadata.some((m) => m.name === name))
      throw new AppError(422, "TOOL_NAME", "不支持此工具。");
    if (!refresh && this.availability.has(name))
      return this.availability.get(name)!;
    const executable = this.settings.toolsDir
      ? path.join(
          this.settings.toolsDir,
          name + (process.platform === "win32" ? ".exe" : ""),
        )
      : name;
    const result = await new Promise<ToolStatus>((resolve) => {
      let settled = false,
        output = "";
      const finish = (v: ToolStatus) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(v);
        }
      };
      const child = spawn(executable, ["--version"], {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        finish({ available: false, unavailable_reason: "工具版本检测超时。" });
      }, 5000);
      const append = (b: Buffer) => {
        output = (output + b.toString()).slice(-8192);
      };
      child.stdout.on("data", append);
      child.stderr.on("data", append);
      child.once("error", () =>
        finish({
          available: false,
          unavailable_reason: "未找到可执行工具，请检查工具目录或 PATH。",
        }),
      );
      child.once("close", (code) => {
        const version = output.match(/(?:version:\s*|v)(100\.\d+\.\d+)/i)?.[1];
        finish(
          code === 0 && version
            ? { available: true, installed_version: version, executable }
            : { available: false, unavailable_reason: "工具版本无法识别。" },
        );
      });
    });
    this.availability.set(name, result);
    return result;
  }
  // A locked file must not leave a finished job in the running state.
  // Persist only the task ID when Windows cannot release a temporary file.
  private removeSecrets(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) return false;
    const directory = path.join(this.settings.dataDir, "work", id);
    let removed = true;
    for (const file of ["connection.json", queryFilename]) {
      try { rmSync(path.join(directory, file), { force: true }); }
      catch { removed = false; }
    }
    return removed;
  }

  start() {
    const pending = new Set(this.store.state<string[]>("tool_cleanup") ?? []);
    for (const id of pending) if (this.removeSecrets(id)) pending.delete(id);
    for (const task of this.store.unfinished("tool"))
      if (activeStates.includes(task.state)) {
        if (!this.removeSecrets(task.id)) pending.add(task.id);
        task.state =
          task.recovery && !task.recovery.restored
            ? "needs_recovery"
            : task.started_at && toolWrites(task.spec)
              ? "unknown"
              : "cancelled";
        task.error = pending.has(task.id)
          ? "服务中断，任务已停止。临时文件未能清理，下次启动时将重试清理。"
          : task.private_query
            ? "服务中断，临时筛选条件已清理。任务已停止，请重新核对导出范围。"
            : "服务中断，未自动重新执行任务。";
        if (pending.has(task.id)) this.store.setState("tool_cleanup", [...pending]);
        this.store.saveTask(task);
      }
    if (this.store.state("tool_cleanup")) this.store.setState("tool_cleanup", [...pending]);
    this.stopped = false;
  }
  access(actor: string, cid: string, write = false) {
    const member = this.store.member(actor);
    if (!member) throw new AppError(401, "AUTH_REQUIRED", "执行账号不存在。");
    const { connection } = this.store.access(member, cid, "admin");
    if (write && connection.read_only)
      throw new AppError(403, "READ_ONLY", "连接已设置为只读。");
    return connection;
  }
  private guard(task: Task) {
    if (
      this.stopped ||
      this.store.task(task.connection_id, task.id).state === "cancelling"
    )
      throw new AppError(409, "TASK_CANCELLED", "任务已取消。");
    if (task.deadline && now() > task.deadline)
      throw new AppError(408, "TASK_TIMEOUT", "任务已超时。");
    const connection = this.access(
      task.actor_id,
      task.connection_id,
      toolWrites(task.spec),
    );
    if (runtimeRevision(connection) !== task.revision)
      throw new AppError(409, "CONNECTION_CHANGED", "连接已变化，任务停止。");
    if (
      task.config_id &&
      runtimeRevision(this.access(task.actor_id, task.config_id, true)) !==
        task.config_revision
    )
      throw new AppError(409, "CONNECTION_CHANGED", "配置服务器连接已变化。");
  }
  async submitExport(actor:string, cid:string, source:QueryExportInput) {
    const connection=this.access(actor,cid);
    if (runtimeRevision(connection)!==source.connection_revision)
      throw new AppError(409,"CONNECTION_CHANGED","连接配置已变化，请重新查询后再导出。");
    const plan=planExport(source);
    if ("reason" in plan) throw new AppError(422,"EXPORT_SCOPE",plan.reason);
    requireConfirmation(exportReview(connection,source),source.confirmation);
    await this.targets.open(connection,source.database,plan.spec.collection!,source.target_revision);
    return this.enqueue(actor,cid,plan.spec,{
      filter:canonicalFilter(plan.filter), target:source.target_revision,
      revision:source.connection_revision, range:source.range,
    });
  }

  async submit(actor: string, cid: string, input: ToolSpec) {
    return this.enqueue(actor,cid,input);
  }

  private async enqueue(actor:string,cid:string,input:ToolSpec,source?:{
    filter:string; target:string; revision:number; range:QueryExportInput["range"];
  }) {
    if (this.stopped) throw new AppError(503, "STOPPING", "服务正在停止。");
    const spec = validateSpec(input),
      connection = this.access(actor, cid, toolWrites(spec));
    const configId = spec.options?.config_server_connection_id as string | undefined,
      config = configId ? this.access(actor, configId, true) : undefined;
    if (!source) requireConfirmation(toolReview(connection, input, config), spec.confirmation);
    delete spec.confirmation;
    const predicate=source?.filter ?? (spec.options?.query!==undefined ? JSON.stringify(spec.options.query) : undefined);
    if (spec.options) delete spec.options.query;
    const status = await this.detect(spec.tool, true);
    if (!status.available)
      throw new AppError(503, "TOOL_UNAVAILABLE", status.unavailable_reason!);
    for (const fid of [
      spec.input_file_id,
      ...Object.keys(flags.file_flags).map((k) => spec.options?.[k]),
      spec.options?.manifest_file_id,
    ])
      if (fid) await this.files.resolve(cid, String(fid));
    if (source) {
      if (runtimeRevision(this.access(actor,cid))!==source.revision)
        throw new AppError(409,"CONNECTION_CHANGED","连接已变化，请重新查询。");
      await this.targets.open(connection,spec.database!,spec.collection!,source.target);
    }
    this.store.assertIdle(cid);
    if (configId) this.store.assertIdle(configId);
    const task: Task = {
      id: id(),
      connection_id: cid,
      actor_id: actor,
      kind: "tool",
      state: "queued",
      created_at: now(),
      updated_at: now(),
      spec,
      tool: spec.tool,
      revision: runtimeRevision(connection),
      config_id: configId,
      config_revision: config && runtimeRevision(config),
      artifacts: [],
      log: "",
      recovery: null,
      ...(predicate===undefined?{}:{private_query:true}),
      ...(source ? {target_revision:source.target,export_scope:{
        range:source.range, filtered:predicate!=="{}", skip:spec.options?.skip??0, limit:spec.options?.limit??0,
        field_count:(spec.options?.fields as string[]|undefined)?.length??null,
      }} : {}),
    };
    this.store.transaction(()=>{
      this.store.saveTask(task);
      this.files.sources.capture(task,connection);
    });
    if (predicate!==undefined) this.queries.set(task,predicate);
    this.queue.push(task);
    this.pump();
    return this.store.task(cid, task.id);
  }
  private pump() {
    if (this.stopped) return;
    while (this.queue.length && this.active.size < 2) {
      const task = this.queue.shift()!,
        state = this.store.task(task.connection_id, task.id).state;
      if (state === "cancelling") {
        this.queries.delete(task);
        task.state = "cancelled";
        this.store.saveTask(task);
        continue;
      }
      const item = { task, promise: Promise.resolve() };
      this.active.set(task.id, item);
      item.promise = this.run(task)
        .catch(() => {})
        .finally(() => {
          this.active.delete(task.id);
          this.pump();
        });
    }
  }
  private redact(text: string, task: Task) {
    text = text.replace(/mongodb(?:\+srv)?:\/\/[^\s"'<>]+/gi, "[连接已隐藏]");
    const secret = this.connections.resolve(task.connection_id);
    const sensitiveValues = (v: Document): unknown[] =>
      Object.entries(v).flatMap(([k, x]) =>
        /pass|secret|token/i.test(k)
          ? [x]
          : x && typeof x === "object"
            ? sensitiveValues(x)
            : [],
      );
    const values: unknown[] = [
      secret.uri,
      ...sensitiveValues(secret.options ?? {}),
    ];
    const userinfo = secret.uri.match(/^mongodb(?:\+srv)?:\/\/([^@/]+)@/)?.[1];
    if (userinfo)
      for (const part of userinfo.split(":")) {
        values.push(part);
        try {
          values.push(decodeURIComponent(part));
        } catch {}
      }
    for (const value of values)
      if (typeof value === "string" && value)
        text = text.split(value).join("***");
    return text;
  }
  private async config(task: Task, directory: string) {
    const connection = this.connections.resolve(task.connection_id),
      match = connection.uri.match(
        /^(mongodb(?:\+srv)?:\/\/)([^/?]+)(\/[^?]*)?(?:\?(.*))?$/,
      );
    if (!match) throw new AppError(422, "URI", "连接 URI 无效。");
    const query = new URLSearchParams(match[4] ?? ""),
      options = connection.options ?? {};
    let authority = match[2];
    const auth = options.auth as Document | undefined;
    if (auth?.username)
      authority =
        encodeURIComponent(auth.username) +
        ":" +
        encodeURIComponent(auth.password ?? "") +
        "@" +
        authority.split("@").at(-1);
    if (
      authority.includes("@") &&
      match[3]?.length > 1 &&
      !query.has("authSource")
    )
      query.set("authSource", decodeURIComponent(match[3].slice(1)));
    for (const [k, value] of Object.entries(options)) {
      const canonical = flags.safe_uri_options.find(
        (s) => s.toLowerCase() === k.toLowerCase(),
      );
      if (canonical)
        query.set(
          canonical,
          canonical === "authMechanismProperties" && typeof value === "object"
            ? Object.entries(value as Document)
                .map(([a, b]) => a + ":" + b)
                .join(",")
            : String(value),
        );
    }
    const filename = path.join(directory, "connection.json");
    await fs.writeFile(
      filename,
      JSON.stringify({ uri: match[1] + authority + "/?" + query.toString() }),
      { flag: "wx", mode: 0o600 },
    );
    await protect(filename);
    return filename;
  }
  private async build(task: Task, directory: string, oplog = false) {
    const spec = task.spec as ToolSpec,
      o = spec.options as Document,
      args: string[] = [];
    if (spec.tool !== "bsondump")
      args.push("--config=" + (await this.config(task, directory)));
    if (spec.database) args.push("--db=" + spec.database);
    if (spec.collection) args.push("--collection=" + spec.collection);
    for (const [key, value] of Object.entries(o)) {
      if (key in flags.bool_flags) {
        if (value) args.push("--" + (flags.bool_flags as Document)[key]);
      } else if (key in flags.value_flags)
        args.push("--" + (flags.value_flags as Document)[key] + "=" + value);
      else if (key in flags.list_flags)
        args.push(
          "--" +
            (flags.list_flags as Document)[key] +
            "=" +
            (value as string[]).join(","),
        );
      else if (key in flags.repeated_flags)
        for (const item of value as string[])
          args.push(
            "--" + (flags.repeated_flags as Document)[key] + "=" + item,
          );
      else if (key === "sort")
        args.push("--" + key + "=" + JSON.stringify(value));
    }
    if (task.private_query)
      args.push("--queryFile=" + await writeQueryFile(directory,this.queries.get(task)));
    const schema = metadata.find((m) => m.name === spec.tool)!
      .native_options as Document;
    for (const [key, value] of Object.entries(o.native_options ?? {})) {
      // mongoexport accepts --assertExists as a switch, not --assertExists=true.
      if (spec.tool==="mongoexport" && key==="assertExists") {
        if (value) args.push("--assertExists");
        continue;
      }
      for (const item of schema[key] === "strings"
        ? (value as unknown[])
        : [value])
        args.push(
          (["o", "O"].includes(key) ? "-" : "--") +
            key +
            "=" +
            (typeof item === "object" || typeof item === "boolean"
              ? JSON.stringify(item)
              : String(item)),
        );
    }
    for (const [key, flag] of Object.entries(flags.file_flags))
      if (o[key])
        args.push(
          "--" +
            flag +
            "=" +
            (await this.files.resolve(task.connection_id, o[key])).path,
        );
    const source = spec.input_file_id
      ? (await this.files.resolve(task.connection_id, spec.input_file_id)).path
      : undefined;
    let output: { path: string; name: string } | undefined;
    if (spec.tool === "mongodump") {
      output = {
        path: path.join(directory, "output"),
        name: "backup.archive" + (o.gzip ? ".gz" : ""),
      };
      args.push("--archive=" + output.path);
      if (oplog) args.push("--oplog");
    } else if (spec.tool === "mongorestore") {
      args.push(o.input_format === "bson" ? source! : "--archive=" + source);
      if (o.restore_mode === "sharded")
        args.push(
          "--nsExclude=config.*",
          "--nsExclude=admin.*",
          "--nsExclude=local.*",
        );
    } else if (spec.tool === "mongoexport") {
      output = {
        path: path.join(directory, "output"),
        name: "export." + (o.type ?? "json"),
      };
      args.push("--out=" + output.path);
    } else if (spec.tool === "mongoimport") args.push("--file=" + source);
    else if (spec.tool === "bsondump") {
      output = { path: path.join(directory, "output"), name: "bson.json" };
      args.push("--bsonFile=" + source, "--outFile=" + output.path);
    } else if (["mongostat", "mongotop"].includes(spec.tool))
      args.push("--json", "--rowcount=" + o.rowcount, String(o.interval));
    else if (spec.tool === "mongofiles") {
      if (o.prefix) args.push("--prefix=" + o.prefix);
      if (["get", "get_id"].includes(o.action)) {
        output = {
          path: path.join(directory, "output"),
          name: o.filename ?? "gridfs.bin",
        };
        args.push("--local=" + output.path);
      } else if (["put", "put_id"].includes(o.action))
        args.push("--local=" + source);
      args.push(o.action);
      if (["get_id", "delete_id"].includes(o.action))
        args.push(JSON.stringify(o.id));
      else if (o.filename) {
        args.push(o.filename);
        if (o.action === "put_id") args.push(JSON.stringify(o.id));
      }
    }
    return { args, output };
  }
  // Do not hold the structural lock during a long-running external process.
  // Check the same revision before launch and before publishing its output.
  private async verifyExportTarget(task: Task) {
    const connection = this.access(task.actor_id, task.connection_id);
    try {
      await this.targets.open(connection, task.spec.database, task.spec.collection, task.target_revision);
    } catch (error) {
      if (error instanceof AppError && error.code === "TARGET_CHANGED")
        throw new AppError(409, "TARGET_CHANGED", "数据库或集合已变更，未发布导出文件。请重新查询后再导出。");
      throw error;
    }
    this.guard(task);
  }

  private async checkExport(task:Task) {
    const {database,collection,options}=task.spec;
    const key={cid:task.connection_id,revision:task.revision};
    const client=await this.connections.get(key.cid);
    const probe=await this.connections.permissions.detect(client,key,true);
    const connection=this.access(task.actor_id,key.cid);
    const member=this.store.member(task.actor_id)!;
    const report=permissionReport(key,member,"admin",!!connection.read_only,probe,undefined,{database,collection},[]);
    const reason=blocked(decide(report,toolRule("mongoexport",database,collection,options)));
    if (reason) throw new AppError(403,"FORBIDDEN",reason);
    await this.verifyExportTarget(task);
  }

  private async execute(task: Task, args: string[], directory: string) {
    this.guard(task);
    const status = await this.detect(task.spec.tool,!!task.export_scope);
    if (!status.available)
      throw new AppError(503, "TOOL_UNAVAILABLE", status.unavailable_reason!);
    let workerPath = new URL("./tool-worker.js", import.meta.url);
    try {
      await fs.access(workerPath);
    } catch {
      workerPath = new URL("./tool-worker.ts", import.meta.url);
    }
    if (task.private_query) {
      const file=path.join(directory,queryFilename);
      if (!args.includes("--queryFile="+file) || !this.queries.has(task) ||
          await fs.readFile(file,"utf8")!==this.queries.get(task))
        throw new AppError(409,"EXPORT_QUERY_MISSING","无法核对临时筛选条件，任务已停止。");
    }
    if (task.export_scope) await this.checkExport(task);
    else this.guard(task);
    const worker = fork(fileURLToPath(workerPath), [], {
      silent: true,
      windowsHide: true,
      cwd: directory,
    });
    const active = this.active.get(task.id)!;
    active.worker = worker;
    const logPath = path.join(directory, "execution.log");
    active.log ??= new ToolLog(task, line => this.redact(line, task), () => this.store.saveTask(task));
    const finishLog = active.log.capture(worker, logPath);
    // An exit (or a failed IPC send) can precede the last data on either pipe.
    // Record the first failure, but always drain the worker before closing its log.
    let failure: unknown;
    const stop = (error: unknown) => {
      if (failure) return;
      failure = error;
      // Let Node tear down a failed fork. Disconnecting it ourselves before
      // it has a PID can prevent the close event on Windows.
      if (worker.pid !== undefined && worker.connected && worker.exitCode == null && worker.signalCode == null)
        worker.disconnect();
    };
    worker.on("error", stop);
    const closed = new Promise<number>(resolve => {
      worker.once("close", code => resolve(code ?? 1));
      // When the parent disconnects IPC, Node can omit ChildProcess.close.
      // On interruption only, require exit AND both pipe closes instead.
      worker.once("exit", code => {
        if (!failure) return;
        const pipes = [worker.stdout, worker.stderr].map(pipe => {
          if (!pipe || pipe.closed) return;
          return new Promise<void>(done => pipe.once("close", done));
        });
        void Promise.all(pipes).then(() => resolve(code ?? 1));
      });
    });
    const watch = setInterval(() => {
      try {
        this.guard(task);
      } catch (error) {
        stop(error);
      }
    }, 250);
    try {
      try {
        if (worker.pid !== undefined) {
          task.process_id = worker.pid;
          task.execution_started = true;
          this.store.saveTask(task);
          worker.send({ executable: status.executable, args, cwd: directory }, error => {
            if (error) stop(error);
          });
        }
      } catch (error) {
        stop(error);
      }
      const code = await closed;
      clearInterval(watch);
      await finishLog();
      if (failure) throw failure;
      if (code !== 0)
        throw new AppError(
          422,
          "TOOL_EXIT",
          task.private_query ? "工具执行失败，请核对筛选条件、访问权限和任务范围。" : "工具返回失败，请检查任务日志。",
          toolWrites(task.spec) ? "unknown" : "failed",
          { exit_code: code },
        );
      return logPath;
    } finally {
      worker.off("error", stop);
      active.worker = undefined;
      task.process_id = null;
      this.store.saveTask(task);
    }
  }
  private async regex(task: Task, directory: string) {
    const spec = task.spec as ToolSpec,
      o = spec.options as Document,
      client = await this.connections.get(task.connection_id);
    const cursor = client
      .db(spec.database)
      .collection((o.prefix ?? "fs") + ".files")
      .find({
        filename: { $regex: o.filename, $options: o.regex_options ?? "" },
      })
      .limit(501);
    const matches = await cursor.toArray();
    if (matches.length > 500)
      throw new AppError(422, "FILE_LIMIT", "正则下载最多 500 个文件。");
    if (matches.reduce((sum, file) => sum + Number(file.length), 0) > 1024 ** 3)
      throw new AppError(413, "FILE_LIMIT", "正则下载总量超过 1 GiB。");
    const config = await this.config(task, directory);
    const { encode } = await import("./serialization.js");
    for (const file of matches) {
      this.guard(task);
      const target = path.join(directory, id());
      await this.execute(
        task,
        [
          "--config=" + config,
          "--db=" + spec.database,
          "--prefix=" + (o.prefix ?? "fs"),
          "--local=" + target,
          "get_id",
          JSON.stringify(encode(file._id)),
        ],
        directory,
      );
      task.artifacts.push(
        await this.files.register(task, "export", file.filename,
          target,
        ),
      );
      this.store.saveTask(task);
    }
  }
  private async run(task: Task) {
    const directory = path.join(this.settings.dataDir, "work", task.id);
    let finalState: Task["state"] = "succeeded";
    try {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      if (task.private_query) await protect(directory,true);
      this.guard(task);
      task.state = "running";
      task.started_at = now();
      task.deadline = now() + (task.spec.timeout_seconds ?? 3600);
      this.store.saveTask(task);
      const oplog = await this.maintenance.prepareBackup(task),
        manifest = await this.maintenance.prepareRestore(task);
      if (
        task.spec.tool === "mongofiles" &&
        task.spec.options.action === "get_regex"
      )
        await this.regex(task, directory);
      else {
        const { args, output } = await this.build(task, directory, oplog);
        await this.execute(task, args, directory);
        await this.maintenance.verifyLocks(task);
        if (manifest) await this.maintenance.verifyRestore(task, manifest);
        if (output) {
          if (task.export_scope) await this.verifyExportTarget(task);
          if (task.recovery?.kind === "sharded") {
            const manifestPath = path.join(directory, "sharded-manifest.json");
            await this.maintenance.capture(task, output.path, manifestPath);
            task.artifacts.push(
              await this.files.register(task, "manifest", "sharded-manifest.json",
                manifestPath,
              ),
            );
          }
          task.artifacts.push(
            await this.files.register(task, task.spec.tool==="mongodump"?"backup":"export", output.name,
              output.path,
            ),
          );
        }
      }
      finalState = "succeeded";
    } catch (error) {
      const app = classify(
        error,
        task.execution_started && toolWrites(task.spec),
      );
      task.error = app.message;
      finalState =
        task.execution_started && toolWrites(task.spec)
          ? "unknown"
          : app.code === "TASK_CANCELLED"
            ? "cancelled"
            : app.code === "TASK_TIMEOUT"
              ? "timed_out"
              : task.artifacts.length
                ? "partial"
                : "failed";
    } finally {
      try {
        await this.maintenance.restore(task);
      } catch (error) {
        finalState = "needs_recovery";
        task.error = classify(error).message;
      }
      this.queries.delete(task);
      if (task.private_query) task.log = "筛选条件已保护，未保留工具原始输出。";
      const log = this.active.get(task.id)?.log;
      if (log?.failed) {
        warnIncompleteLog(task);
      } else if (log || task.private_query) {
        const logPath = path.join(directory, "execution.log");
        try {
          if (task.private_query) await fs.writeFile(logPath, task.log, { mode: 0o600 });
          task.artifacts.push(await this.files.register(task, "log", "execution.log", logPath));
        } catch {
          warnIncompleteLog(task);
        }
      }
      if (task.private_query) {
        try {
          await fs.rm(directory, { recursive: true, force: true, maxRetries: 4 });
        } catch {
          if (!this.removeSecrets(task.id)) {
            const pending = this.store.state<string[]>("tool_cleanup") ?? [];
            this.store.setState("tool_cleanup", [...pending, task.id]);
            task.log += "临时文件未能清理，下次启动时将重试清理。";
          }
        }
      }
      task.state = finalState;
      task.finished_at = now();
      this.store.saveTask(task);
      this.store.audit(
        task.actor_id,
        task.connection_id,
        "tool." + task.spec.tool,
        task.spec.database ?? null,
        task.state,
      );
      if (!task.private_query) await fs.rm(directory, { recursive: true, force: true });
    }
  }
  cancel(cid: string, jid: string) {
    const task = this.store.task(cid, jid);
    if (task.kind !== "tool")
      throw new AppError(404, "TASK_NOT_FOUND", "工具任务不存在。");
    if (activeStates.includes(task.state)) {
      task.state = "cancelling";
      task.cancel_requested = true;
      this.store.saveTask(task);
    }
    return task;
  }
  async recover(actor: string, cid: string, jid: string, confirmation?: Confirmation) {
    const task = this.store.task(cid, jid),
      connection = this.access(actor, cid, true);
    requireConfirmation(jobReview(connection, jid), confirmation);
    if (task.state !== "needs_recovery" || this.active.has(jid))
      throw new AppError(409, "RECOVERY_STATE", "此任务当前不能恢复。");
    if (runtimeRevision(connection) !== task.revision)
      throw new AppError(
        409,
        "CONNECTION_CHANGED",
        "连接已变化，不能确认原维护现场。",
      );
    if (
      task.config_id &&
      runtimeRevision(this.access(actor, task.config_id, true)) !==
        task.config_revision
    )
      throw new AppError(409, "CONNECTION_CHANGED", "配置服务器连接已变化。");
    if (task.process_id) {
      try {
        process.kill(task.process_id, 0);
        throw new AppError(
          409,
          "PROCESS_ACTIVE",
          "原任务进程仍存在，请等待它停止。",
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
    await this.maintenance.restore(task, true);
    task.state =
      task.execution_started && toolWrites(task.spec) ? "unknown" : "failed";
    this.store.saveTask(task);
    return task;
  }
  verify(
    actor: string,
    cid: string,
    jid: string,
    confirmation: Confirmation | undefined,
    result: "succeeded" | "partial" | "failed",
    note: string,
  ) {
    const task = this.store.task(cid, jid),
      connection = this.access(actor, cid);
    if (task.process_id) {
      try {
        process.kill(task.process_id, 0);
        throw new AppError(
          409,
          "PROCESS_ACTIVE",
          "原任务进程尚未退出，请等待后再核对。",
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
    if (runtimeRevision(connection) !== task.revision)
      throw new AppError(
        409,
        "CONNECTION_CHANGED",
        "连接已变化，不能核对原写入目标。",
      );
    requireConfirmation(jobReview(connection, jid, {result,note}), confirmation);
    if (task.state !== "unknown" || !note.trim())
      throw new AppError(
        409,
        "VERIFICATION",
        "请核对目标数据库后填写结果和依据。",
      );
    task.state = result;
    task.verification = {
      actor_id: actor,
      at: now(),
      note: note.slice(0, 2000),
    };
    this.store.saveTask(task);
    return task;
  }
  async close() {
    this.stopped = true;
    for (const task of this.queue) {
      this.queries.delete(task);
      task.state = "cancelled";
      this.store.saveTask(task);
    }
    this.queue = [];
    await Promise.allSettled([...this.active.values()].map((a) => a.promise));
  }
}
