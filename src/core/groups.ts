import type { Document, MongoClient } from "mongodb";
import { Store, id, now, runtimeRevision, type ConnectionRow, type Task } from "./store.js";
import { Connections } from "./connections.js";
import { AppError, classify } from "./errors.js";
import { decode, encode, stable } from "./serialization.js";
import { KeyedLock } from "./locks.js";
import { assertWriteResult } from "./engine.js";
import { completePrivileges, expandsManagement, groupReview } from "./group-risk.js";
import { requireConfirmation } from "./confirmation.js";
import type { Confirmation, GroupInput, RoleRef } from "../shared/contracts.js";
import { groupPlanVersion as planVersion, roleKey, roleRef } from "../shared/role-groups.js";
import { assertEmpty, digest, findRole, listRoleGroups, refs, roleLinks, roleRows, snapshot } from "./role-catalog.js";
import { describeRole, descriptionFor, forgetDescription, saveDescription, type DirectoryScope } from "./role-descriptions.js";
import { prepareRole, resolveRoles } from "./role-creation.js";

const userSignature = (user: Document) => digest({ userId: user.userId, roles: refs(user.roles, user.db) });

const privilegeState = (privileges: Document[] = []) => {
  const resources = new Map<string, Set<string>>();
  for (const privilege of privileges) {
    const key = stable(privilege.resource), actions = resources.get(key) ?? new Set<string>();
    for (const action of privilege.actions ?? []) actions.add(action);
    resources.set(key, actions);
  }
  return [...resources].sort(([a], [b]) => a.localeCompare(b)).map(([resource, actions]) => [resource, [...actions].sort()]);
};

export class Groups {
  readonly locks = new KeyedLock();
  private active = new Map<string, Promise<void>>();
  private stopped = true;
  constructor(
    private store: Store,
    private connections: Connections,
  ) {}
  start() {
    for (const task of this.store.unfinished("group"))
      if (["queued", "running", "cancelling"].includes(task.state)) {
        task.state = task.items.some(
          (x: Document) => x.state === "executing" || x.state === "verified",
        )
          ? "needs_verification"
          : "cancelled";
        this.store.saveTask(task);
      }
    this.stopped = false;
  }
  access(actor: string, cid: string, write = true) {
    const member = this.store.member(actor);
    if (!member) throw new AppError(401, "AUTH_REQUIRED", "请重新登录。");
    const result = this.store.access(member, cid, "admin");
    if (write && result.connection.read_only)
      throw new AppError(403, "READ_ONLY", "连接已设置为只读。");
    return result.connection;
  }
  private async client(cid: string) {
    return this.connections.get(cid);
  }
  private async user(client: MongoClient, db: string, user: string, showPrivileges = false, showCustomData = false) {
    const { users } = await client.db(db).command({
      usersInfo: { user, db }, showPrivileges, showCredentials: false, showCustomData,
    });
    if (!Array.isArray(users) || users.length > 1 ||
        (users.length && (users[0]?.db !== db || users[0].user !== user || !Array.isArray(users[0].roles))))
      throw new AppError(503, "GROUP_INVENTORY", "未取得完整的账号信息，请刷新后重试。");
    return users[0] as Document | undefined;
  }

  private directory(connection: ConnectionRow): DirectoryScope {
    const source = this.connections.querySource(connection)?.id;
    if (!source) throw new AppError(409, "GROUP_SOURCE", "无法确认当前数据来源，请检查连接配置。");
    return { connection: connection.id, source };
  }

  private checkTarget(actor: string, cid: string, plan: Document, write = true) {
    const connection = this.access(actor, cid, write);
    if (runtimeRevision(connection) !== plan.revision ||
        (plan.version === planVersion && this.directory(connection).source !== plan.source_id))
      throw new AppError(409, "CONNECTION_CHANGED", "连接或数据来源已变化，请重新核对。");
  }

  async list(actor: string, cid: string, db = "admin") {
    const connection = this.access(actor, cid, false);
    const scope = this.directory(connection);
    const result = await listRoleGroups(await this.client(cid), db, ref => descriptionFor(this.store, scope, ref));
    this.checkTarget(actor, cid, { revision: runtimeRevision(connection), version: planVersion, source_id: scope.source }, false);
    return result;
  }

  private async snapshots(client: MongoClient, scope: DirectoryScope, selected: RoleRef[]) {
    const roles = await resolveRoles(client, selected);
    return roles.map(row => {
      if (row.isBuiltin) throw new AppError(422, "GROUP_BUILTIN", "内置角色请在数据库角色中查看或授予。");
      return snapshot(row, descriptionFor(this.store, scope, row));
    });
  }

  private async ensureUnreferenced(client: MongoClient, db: string, target?: string) {
    const roles = await roleRows(client, db);
    if (target !== undefined && !roles.some(row => row.role === target))
      throw new AppError(409, "ROLE_CHANGED", "找不到该自定义角色，请刷新列表。");
    const links = await roleLinks(client, db, roles);
    assertEmpty(links(target === undefined ? "all" : { db, role: target }), target === undefined);
  }

  async preview(actor: string, cid: string, input: GroupInput) {
    return this.locks.run(cid, async () => {
      const connection = this.access(actor, cid), scope = this.directory(connection);
      const client = await this.client(cid);
      const plan: Document = {
        version: planVersion, action: input.action, groups: [], items: [],
        revision: runtimeRevision(connection), source_id: scope.source,
      };
      if (["create", "update", "delete"].includes(input.action)) {
        if (!input.group) throw new AppError(422, "ROLE_REF", "请选择角色所属库并填写真实角色名称。");
        const [ref] = refs([input.group]);
        const note = descriptionFor(this.store, scope, ref);
        if (input.description_revision !== undefined && input.description_revision !== note.revision)
          throw new AppError(409, "GROUP_CHANGED", "本地显示名称或说明已变化，请刷新后重试。");
        plan.group = describeRole(ref, input.action === "delete" ? note.display_name : input.display_name ?? (input.action === "create" ? "" : note.display_name),
          input.action === "delete" ? note.description : input.description ?? (input.action === "create" ? "" : note.description), note.revision);
        if (input.action === "create") {
          Object.assign(plan, await prepareRole(client, ref, input.roles ?? [], decode({ value: input.privileges ?? [] }).value));
        } else {
          if (input.roles !== undefined || input.privileges !== undefined)
            throw new AppError(422, "GROUP_DEFINITION", "请在数据库角色中修改授权。");
          plan.groups = await this.snapshots(client, scope, [ref]);
          if (input.action === "delete") await this.ensureUnreferenced(client, ref.db, ref.role);
          else plan.local_only = true;
        }
        plan.items = [ref];
      } else if (input.action === "members") {
        const add = refs(input.add ?? []), remove = refs(input.remove ?? []);
        const removing = new Set(remove.map(roleKey));
        if ((!add.length && !remove.length) || add.some(ref => removing.has(roleKey(ref))))
          throw new AppError(422, "GROUP_SELECTION", "请选择加入或移出的分组，不能重复选择。");
        if (!input.targets?.length || input.targets.length > 1000)
          throw new AppError(422, "GROUP_TARGETS", "每次请选择 1–1000 个账号。");
        const groups = await this.snapshots(client, scope, [...add, ...remove]);
        const added = groups.slice(0, add.length);
        if (added.some(g => !g.permissions_complete))
          throw new AppError(409, "INCOMPLETE_PRIVILEGES", "未取得待加入角色的完整权限，请重新加载。");
        Object.assign(plan, { groups, add, remove });
        const seen = new Set<string>();
        for (const { database, user: name } of input.targets) {
          const key = JSON.stringify([database, name]);
          if (seen.has(key)) continue;
          seen.add(key);
          const user = await this.user(client, database, name);
          if (!user) throw new AppError(409, "USER_MISSING", "账号不存在，请刷新列表。");
          const before = refs(user.roles, database);
          const current = new Set(before.map(roleKey));
          const grants = added.filter(g => !current.has(roleKey(g)));
          const grant = grants.map(roleRef), revoke = remove.filter(r => current.has(roleKey(r)));
          const after = refs([...before.filter(r => !removing.has(roleKey(r))), ...grant]);
          const incoming = grants.flatMap(g => completePrivileges(g.effective_privileges));
          let elevation = {};
          if (expandsManagement([], incoming)) {
            const full = await this.user(client, database, name, true);
            if (!full || userSignature(full) !== userSignature(user))
              throw new AppError(409, "USER_CHANGED", "账号已变化，请重新预览。");
            const previous = completePrivileges(full.inheritedPrivileges);
            elevation = { elevated: expandsManagement(previous, incoming), privilege_signature: digest(privilegeState(previous)) };
          }
          plan.items.push({
            database, user: name, ...elevation, identity: digest(user.userId ?? [database, name]), signature: userSignature(user),
            before, after, grant, revoke, permission_change: !!(grant.length || revoke.length), desired: { roles: after },
          });
        }
      } else if (input.action === "create_user") {
        const command = decode(input.command ?? {});
        delete command.pwd;
        if (typeof command.createUser !== "string" || !command.createUser ||
          Object.keys(command).some(k => !["createUser", "roles", "customData", "mechanisms",
            "authenticationRestrictions", "digestPassword"].includes(k)))
          throw new AppError(422, "USER_INPUT", "账号信息包含不支持的字段。");
        const database = input.database ?? "admin";
        if (await this.user(client, database, command.createUser))
          throw new AppError(409, "USER_EXISTS", "账号已存在。");
        const groups = await this.snapshots(client, scope, refs(input.groups ?? []));
        if (groups.some(g => !g.permissions_complete))
          throw new AppError(409, "INCOMPLETE_PRIVILEGES", "未取得待加入角色的完整权限，请重新加载。");
        plan.groups = groups;
        command.roles = refs([...refs(command.roles ?? [], database), ...groups.map(roleRef)]);
        plan.command_hash = digest(command);
        plan.command = encode(command);
        plan.items = [{
          database, user: command.createUser, after: command.roles,
          desired: encode({ roles: command.roles, customData: command.customData ?? {} }),
        }];
      } else throw new AppError(422, "GROUP_ACTION", "不支持此分组操作。");
      this.checkTarget(actor, cid, plan);
      const pid = id(),
        expires = now() + 900;
      const requirement = groupReview(connection, pid, plan);
      this.store.run(
        "INSERT INTO plans VALUES (?,?,?,?,?,NULL)",
        pid,
        cid,
        actor,
        JSON.stringify(plan),
        expires,
      );
      return { id: pid, ...plan, requirement, expires_at: expires };
    });
  }
  private async reviewedUser(client: MongoClient, item: Document) {
    const user = await this.user(client, item.database, item.user, !!item.privilege_signature);
    if (!user || userSignature(user) !== item.signature || (item.privilege_signature &&
        digest(privilegeState(completePrivileges(user.inheritedPrivileges))) !== item.privilege_signature))
      throw new AppError(409, "USER_CHANGED", "账号或权限已变化，请重新预览。");
    return user;
  }
  private async validateRoles(client: MongoClient, cid: string, plan: Document) {
    const scope = { connection: cid, source: plan.source_id };
    const groups = await this.snapshots(client, scope, plan.groups.map(roleRef));
    if (stable(groups) !== stable(plan.groups))
      throw new AppError(409, "GROUP_CHANGED", "角色、授权或本地说明已变化，请重新预览。");
    if (plan.action === "create") {
      if (descriptionFor(this.store, scope, plan.group).revision !== plan.group.revision)
        throw new AppError(409, "GROUP_CHANGED", "本地说明已变化，请重新预览。");
      const current = await prepareRole(client, plan.group, plan.roles, decode({ value: plan.privileges }).value);
      if (stable(current.dependencies) !== stable(plan.dependencies))
        throw new AppError(409, "ROLE_CHANGED", "继承角色已变化，请重新预览。");
    }
    if (plan.action === "delete") await this.ensureUnreferenced(client, plan.group.db, plan.group.role);
    if (plan.action === "create_user" && await this.user(client, plan.items[0].database, plan.items[0].user))
      throw new AppError(409, "USER_EXISTS", "账号已存在，请刷新后重新预览。");
  }

  private async validate(client: MongoClient, cid: string, actor: string, plan: Document) {
    this.checkTarget(actor, cid, plan);
    await this.validateRoles(client, cid, plan);
    if (plan.action === "members")
      for (const item of plan.items) await this.reviewedUser(client, item);
    this.checkTarget(actor, cid, plan);
  }

  async submit(
    actor: string,
    cid: string,
    pid: string,
    confirmation?: Confirmation,
    createCommand?: Document,
  ) {
    let task: Task | undefined, command: Document | undefined, queued = false;
    await this.locks.run(cid, async () => {
      const row = this.store.get(
        "SELECT * FROM plans WHERE id=? AND connection_id=?",
        pid,
        cid,
      );
      if (!row || row.actor_id !== actor)
        throw new AppError(
          404,
          "PLAN_NOT_FOUND",
          "请使用当前账号重新生成预览。",
        );
      const connection = this.access(actor, cid);
      const plan = JSON.parse(row.payload);
      if (plan.version !== planVersion) throw new AppError(409, "PLAN_EXPIRED", "确认规则已更新，请重新预览。");
      requireConfirmation(groupReview(connection, pid, plan), confirmation);
      if (row.job_id) {
        task = this.store.task(cid, row.job_id);
        return;
      }
      if (this.stopped) throw new AppError(503, "STOPPING", "服务正在停止。");
      if (now() > row.expires_at)
        throw new AppError(409, "PLAN_EXPIRED", "预览已过期。");
      this.store.assertIdle(cid);
      const client = await this.client(cid);
      await this.validate(client, cid, actor, plan);
      if (plan.action === "create_user") {
        const request = decode(createCommand ?? {});
        const safe = { ...request };
        delete safe.pwd;
        const external = plan.items[0].database === "$external";
        if (
          digest(safe) !== plan.command_hash ||
          (external
            ? request.pwd !== undefined
            : typeof request.pwd !== "string" || !request.pwd)
        )
          throw new AppError(
            409,
            "USER_CHANGED",
            "账号属性已变化或密码不符合认证方式，请重新预览。",
          );
        command = { createUser: safe.createUser, ...safe, ...(!external && { pwd: request.pwd }) };
      }
      task = {
        id: id(),
        connection_id: cid,
        actor_id: actor,
        kind: "group",
        state: "queued",
        plan,
        plan_id: pid,
        created_at: now(),
        updated_at: now(),
        items: plan.items.map((item: Document) => ({
          ...item,
          state: "not_run",
          steps: [],
          message: "尚未执行",
        })),
      };
      this.store.transaction(() => {
        this.store.saveTask(task!);
        this.store.run("UPDATE plans SET job_id=? WHERE id=?", task!.id, pid);
      });
      queued = true;
    });
    if (queued) {
      const running = this.run(task!, command)
        .catch(() => {})
        .finally(() => this.active.delete(task!.id));
      this.active.set(task!.id, running);
      if (command) await running;
    }
    return this.store.task(cid, task!.id);
  }
  private save(task: Task) {
    this.store.saveTask(task);
  }
  private groupLocal(task: Task) {
    const { plan, connection_id: connection } = task;
    const scope = { connection, source: plan.source_id };
    if (plan.action === "delete") forgetDescription(this.store, scope, plan.group.db, plan.group.role);
    else saveDescription(this.store, scope, plan.group);
  }

  private localMatches(task: Task) {
    const { plan, connection_id: connection } = task;
    const row = descriptionFor(this.store, { connection, source: plan.source_id }, plan.group);
    if (plan.action === "delete") return !row.revision;
    return row.display_name === plan.group.display_name && row.description === plan.group.description &&
      row.revision === plan.group.revision + 1;
  }

  private async remoteMatches(client: MongoClient, plan: Document, item: Document) {
    if (plan.group) {
      const role = await findRole(client, plan.group);
      if (plan.action === "delete") return !role;
      return !!role && !role.isBuiltin && stable(refs(role.roles, role.db)) === stable(plan.roles) &&
        stable(privilegeState(role.privileges)) === stable(privilegeState(plan.privileges));
    }
    const created = plan.action === "create_user";
    const user = await this.user(client, item.database, item.user, false, created);
    return !!user && (!item.identity || digest(user.userId ?? [user.db, user.user]) === item.identity) &&
      stable(refs(user.roles, user.db)) === stable(item.desired.roles) &&
      (!created || stable(encode(user.customData ?? {})) === stable(item.desired.customData));
  }

  private async writeFor(client: MongoClient, plan: Document, item: Document, command?: Document) {
    if (plan.action === "members") {
      await this.reviewedUser(client, item);
      if (!item.permission_change) return;
      // A mixed change replaces one reviewed snapshot in a single MongoDB command.
      if (!item.revoke.length) return { grantRolesToUser: item.user, roles: item.grant };
      if (!item.grant.length) return { revokeRolesFromUser: item.user, roles: item.revoke };
      return { updateUser: item.user, roles: item.desired.roles };
    }
    if (plan.action === "create_user") return command!;
    if (plan.action === "delete") return { dropRole: plan.group.role };
    return { createRole: plan.group.role, roles: plan.roles, privileges: decode({ value: plan.privileges }).value };
  }

  private shouldStop(task: Task) {
    if (!this.stopped && this.store.task(task.connection_id, task.id).state !== "cancelling") return false;
    task.state = task.items.some((item: Document) => item.state === "verified") ? "partial" : "cancelled";
    return true;
  }

  private async run(task: Task, command?: Document) {
    await this.locks.run(task.connection_id, async () => {
      try {
        const plan = task.plan,
          client = await this.client(task.connection_id);
        await this.validate(client, task.connection_id, task.actor_id, plan);
        // The existing task journal tracks progress and verification. Keep its
        // preflight reads separate from the connection's write timeout.
        const writer = plan.local_only ? client : await this.connections.get(task.connection_id, undefined, "write");
        task.state = "running";
        this.save(task);
        for (const item of task.items) {
          if (this.shouldStop(task)) break;
          this.checkTarget(task.actor_id, task.connection_id, plan);
          await this.validateRoles(client, task.connection_id, plan);
          if (plan.local_only) {
            if (this.shouldStop(task)) break;
            this.checkTarget(task.actor_id, task.connection_id, plan);
            this.store.transaction(() => {
              this.groupLocal(task);
              item.state = "verified";
              item.message = "本地说明已更新，数据库授权保持不变";
              item.steps = [{ name: "保存本地说明", state: "verified" }];
              this.save(task);
            });
            continue;
          }
          const database = plan.group?.db ?? item.database;
          const write = await this.writeFor(client, plan, item, command);
          if (this.shouldStop(task)) break;
          this.checkTarget(task.actor_id, task.connection_id, plan);
          if (!write) {
            item.state = "verified";
            item.message = "直接授权已符合预期，无需写入";
            this.save(task);
            continue;
          }
          item.state = "executing";
          item.steps = [{ name: Object.keys(write)[0], state: "executing" }];
          this.save(task);
          let acknowledged = false;
          try {
            const result = await writer.db(database).command({
              ...write,
              writeConcern: { w: "majority", wtimeout: 15000 },
            });
            if (Number(result?.ok) !== 1)
              throw new AppError(503, "WRITE_UNCONFIRMED", "未收到有效写入确认，请核对实际结果。", "unknown");
            assertWriteResult(result);
            acknowledged = true;
            if (!await this.remoteMatches(client, plan, item))
              throw new AppError(409, "GROUP_RESULT_CHANGED", "当前结果与预期不一致，请核对实际状态。", "unknown");
            if (plan.group) {
              this.checkTarget(task.actor_id, task.connection_id, plan);
              this.groupLocal(task);
            }
            item.state = "verified";
            item.message = "已执行并收到确认";
            item.steps[0].state = "verified";
            this.save(task);
          } catch (error) {
            const app = classify(error, true);
            if (acknowledged) app.outcome = "unknown";
            item.state =
              app.outcome === "unknown" ? "needs_verification" : "failed";
            item.message = app.message;
            item.steps[0].state = item.state;
            task.state =
              app.outcome === "unknown"
                ? "needs_verification"
                : task.items.some((i: Document) => i.state === "verified")
                  ? "partial"
                  : "failed";
            this.save(task);
            return;
          }
        }
        if (task.state === "running") task.state = "verified";
        else if (String(task.state) === "cancelling")
          task.state = task.items.some((i: Document) => i.state === "verified")
            ? "partial"
            : "cancelled";
      } catch (error) {
        const app = classify(error);
        task.state = task.items.some((i: Document) => i.state === "verified")
          ? "partial"
          : "failed";
        task.error = app.message;
      } finally {
        if (!task.plan.local_only) this.connections.invalidateAuthorization(task.connection_id, "deployment");
        this.save(task);
        this.store.audit(
          task.actor_id,
          task.connection_id,
          "group." + task.plan.action,
          task.plan.group?.db ?? task.plan.database ?? null,
          task.state,
        );
      }
    });
  }
  cancel(cid: string, jid: string) {
    const task = this.store.task(cid, jid);
    if (task.kind !== "group")
      throw new AppError(404, "TASK_NOT_FOUND", "分组任务不存在。");
    if (["queued", "running"].includes(task.state)) {
      task.state = "cancelling";
      task.cancel_requested = true;
      this.save(task);
    }
    return task;
  }

  // Old task records remain inspectable. Recheck their recorded outcome without
  // adopting a role, rewriting the old directory or sending another write.
  private async previousMatches(client: MongoClient | null, task: Task, item: Document) {
    const { plan, connection_id: cid } = task;
    if (plan.local_only) {
      if (!this.store.hasLegacyGroups()) return false;
      const previous = this.store.get("SELECT * FROM groups WHERE connection_id=? AND id=?", cid, plan.group.id);
      if (plan.action !== "delete") return !!previous && previous.name === plan.group.name &&
        previous.description === plan.group.description && previous.revision === (plan.groups[0]?.revision ?? 0) + 1;
      if (previous) return false;
    }
    if (plan.group) {
      const role = plan.group.role_name && await findRole(client!, { db: "admin", role: plan.group.role_name });
      if (plan.action === "delete") return !role;
      return !!role && stable(refs(role.roles)) === stable(plan.roles) &&
        stable(privilegeState(role.privileges)) === stable(privilegeState(plan.privileges));
    }
    const user = await this.user(client!, item.database, item.user, false, true);
    return !!user && (!item.identity || digest(user.userId) === item.identity) &&
      stable(refs(user.roles, user.db)) === stable(item.desired.roles) &&
      stable(encode(user.customData ?? {})) === stable(item.desired.customData);
  }

  async reconcile(actor: string, cid: string, jid: string) {
    return this.locks.run(cid, async () => {
      this.access(actor, cid, false);
      const task = this.store.task(cid, jid);
      if (task.kind !== "group") throw new AppError(404, "TASK_NOT_FOUND", "分组任务不存在。");
      if (["queued", "running", "cancelling"].includes(task.state))
        throw new AppError(409, "TASK_RUNNING", "请等待任务停止。");
      const { plan } = task;
      this.checkTarget(actor, cid, plan, false);
      const client = plan.local_only && plan.action !== "delete" ? null : await this.client(cid);
      for (const item of task.items) {
        if (item.state === "not_run") continue;
        let match: boolean;
        if (plan.version !== planVersion) match = await this.previousMatches(client, task, item);
        else if (plan.local_only) match = this.localMatches(task);
        else {
          match = await this.remoteMatches(client!, plan, item);
          if (match && plan.group && !this.localMatches(task)) {
            const scope = { connection: cid, source: plan.source_id };
            this.checkTarget(actor, cid, plan, false);
            if (task.state === "needs_verification" && descriptionFor(this.store, scope, plan.group).revision === plan.group.revision)
              this.groupLocal(task);
            match = this.localMatches(task);
          }
        }
        item.state = match ? "verified" : "mismatch";
        item.message = match ? "当前状态核对一致" : "当前状态与预期不一致，未自动重放写入";
      }
      this.checkTarget(actor, cid, plan, false);
      task.state = task.items.every((i: Document) => i.state === "verified")
        ? "verified" : task.items.some((i: Document) => i.state === "verified") ? "partial" : "failed";
      this.save(task);
      return task;
    });
  }

  async guard(cid: string, database: string, command: Document, client?: MongoClient) {
    const name = Object.keys(command)[0];
    if (name === "dropRole" || name === "dropAllRolesFromDatabase") {
      if (name === "dropRole" && typeof command.dropRole !== "string")
        throw new AppError(422, "ROLE_REF", "请指定要删除的角色。");
      await this.ensureUnreferenced(client ?? await this.client(cid), database, name === "dropRole" ? command.dropRole : undefined);
    }
  }

  // Run under the same connection lock as the native command, only after an acknowledged write.
  roleChanged(connection: ConnectionRow, db: string, command: Document) {
    const name = Object.keys(command)[0];
    if (name !== "dropAllRolesFromDatabase" &&
        !((name === "createRole" || name === "dropRole") && typeof command[name] === "string")) return;
    try {
      if (this.store.get("SELECT 1 FROM role_descriptions WHERE connection_id=? AND db=? LIMIT 1", connection.id, db))
        forgetDescription(this.store, this.directory(connection), db, name === "dropAllRolesFromDatabase" ? undefined : command[name]);
    } catch {
      throw new AppError(503, "ROLE_DESCRIPTION_UNKNOWN", "角色命令已执行，请核对本地说明，勿重复提交。", "unknown");
    }
  }

  async close() {
    this.stopped = true;
    await Promise.allSettled(this.active.values());
    await this.locks.drain();
  }
}
