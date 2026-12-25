import type { Document } from "mongodb";
import type { Role, ToolSpec } from "../shared/contracts.js";
import { AppError } from "./errors.js";
import { commandName } from "./serialization.js";
import { adminReadCommands as adminReads, readCommand, writesPipeline } from '../shared/command-read.js';
export { writesPipeline } from '../shared/command-read.js';
const edits = new Set([
  "insert",
  "update",
  "delete",
  "findAndModify",
  "bulkWrite",
]);
export function isRead(command: Document): boolean { return readCommand(command, commandName); }
export function authorizeCommand(
  role: Role,
  connection: { name: string; read_only: number | boolean },
  command: Document,
  mode: string,
) {
  const name = commandName(command),
    read = isRead(command);
  if (!["operation", "command"].includes(mode))
    throw new AppError(422, "INVALID_MODE", "未知执行模式。");
  if ((mode === "command" || adminReads.has(name)) && role !== "admin")
    throw new AppError(403, "FORBIDDEN", "此操作需要连接管理员权限。");
  if (!read && (connection.read_only || role === "reader"))
    throw new AppError(403, "READ_ONLY", "当前连接或成员只有读取权限。");
  if (
    !read &&
    role === "editor" &&
    !edits.has(name) &&
    !(name === "aggregate" && writesPipeline(command))
  )
    throw new AppError(403, "FORBIDDEN", "此操作需要连接管理员权限。");
  if (command.writeConcern && Number(command.writeConcern.w) === 0)
    throw new AppError(422, "UNACKNOWLEDGED_WRITE", "不支持未确认写入 w=0。");
  return { name, read };
}
export function toolWrites(spec: ToolSpec): boolean {
  return (
    ["mongorestore", "mongoimport"].includes(spec.tool) ||
    (spec.tool === "mongofiles" &&
      !["list", "search", "get", "get_id", "get_regex"].includes(
        String(spec.options?.action ?? "list"),
      )) ||
    (spec.tool === "mongodump" && spec.options?.backup_mode === "consistent")
  );
}
