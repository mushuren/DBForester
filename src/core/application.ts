import { reconcileRemovals } from "./file-cleanup.js";
import fs from "node:fs/promises";
import path from "node:path";
import { Store } from "./store.js";
import { Vault, token } from "./security.js";
import { Connections } from "./connections.js";
import { CommandQueue } from "./command-queue.js";
import { Operations } from "./operations.js";
import { Engine } from "./engine.js";
import { Groups } from "./groups.js";
import { DocumentTargets } from "./document-targets.js";
import { Tools } from "./tools.js";
import { Files } from "./files.js";
import { Authentication } from "./authentication.js";
import { writeInstance, type Instance, type Settings } from "./config.js";

export class Application {
  readonly store: Store;
  readonly vault: Vault;
  readonly connections: Connections;
  readonly operations: Operations;
  readonly commands = new CommandQueue();
  readonly targets = new DocumentTargets();
  readonly groups: Groups;
  readonly tools: Tools;
  readonly files: Files;
  readonly auth: Authentication;
  engine: Engine;
  private interval?: NodeJS.Timeout;
  constructor(
    readonly settings: Settings,
    readonly instance: Instance,
  ) {
    this.store = new Store(settings.dataDir, instance.id);
    this.engine = new Engine(this.store, this.commands);
    this.vault = new Vault(instance.key, instance.id);
    this.connections = new Connections(
      this.store,
      this.vault,
      settings.dataDir,
    );
    this.operations = new Operations(this.store, this.vault, this.connections, this.commands);
    this.groups = new Groups(this.store, this.connections);
    this.files = new Files(
      this.store,
      path.join(settings.dataDir, "files"),
      settings.maxUploadBytes,
      this.connections,
    );
    this.tools = new Tools(this.store, this.connections, this.files, settings, this.targets);
    this.auth = new Authentication(this.store, instance, settings);
  }
  async initialize() {
    await this.files.init();
    await fs.mkdir(path.join(this.settings.dataDir, "certificates"), {
      recursive: true,
      mode: 0o700,
    });
    if (this.store.state("reset_pending")) await this.reset();
    await reconcileRemovals(this.store,this.files.root);
    this.store.recoverTransactions();
    this.operations.recover();
    this.store.pruneQueryHistory();
  }
  start() {
    this.groups.start();
    this.tools.start();
    this.interval = setInterval(() => {
      this.auth.reap();
      this.store.pruneQueryHistory();
      void this.engine.reap().catch(() => {});
    }, 30000);
    this.interval.unref();
  }
  async reset() {
    this.commands.assertIdle();
    this.store.assertIdle();
    this.store.setState("reset_pending", true);
    await this.groups.close();
    await this.tools.close();
    await this.engine.close();
    await this.connections.close();
    this.instance.bootstrapToken = token();
    await writeInstance(this.settings.dataDir, this.instance);
    this.store.transaction(() => {
      for (const table of [
        "sessions",
        "grants",
        "query_history",
        "query_favorites",
        "plans",
        "tasks",
        "operations",
        "files",
        "file_removals",
        "role_descriptions",
        ...(this.store.hasLegacyGroups() ? ["groups"] : []),
        "connections",
        "members",
        "audit",
      ])
        this.store.run("DELETE FROM " + table);
      this.store.run(
        "DELETE FROM state WHERE key NOT IN ('instance_id','reset_pending')",
      );
    });
    await this.files.clear();
    for (const name of ["certificates", "work"]) {
      const target = path.resolve(this.settings.dataDir, name);
      if (path.dirname(target) !== this.settings.dataDir)
        throw new Error("Invalid managed path");
      await fs.rm(target, { recursive: true, force: true });
      await fs.mkdir(target, { mode: 0o700 });
    }
    this.store.db.pragma("wal_checkpoint(TRUNCATE)");
    this.store.setState("reset_pending", false);
    this.engine = new Engine(this.store, this.commands);
    this.groups.start();
    this.tools.start();
    return this.instance.bootstrapToken;
  }
  async close() {
    if (this.interval) clearInterval(this.interval);
    await this.commands.drain();
    await Promise.allSettled([this.groups.close(), this.tools.close()]);
    await this.engine.close();
    await this.connections.close();
    this.store.close();
  }
}
