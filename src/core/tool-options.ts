import data from "./tool-data.json" with { type: "json" };
import type { Document } from "mongodb";
import { AppError } from "./errors.js";
import type { ToolSpec } from "../shared/contracts.js";
export const metadata = data.metadata;
export const flags = data;
const bad = (message: string): never => {
  throw new AppError(422, "TOOL_OPTIONS", message);
};
function check(value: unknown, type: unknown, key: string) {
  if (Array.isArray(type)) {
    if (!type.includes(value)) bad(key + " 的取值不受支持。");
    return;
  }
  if (type === "bool" && typeof value !== "boolean")
    bad(key + " 必须为布尔值。");
  if (
    ["integer", "workers", "verbosity", "oplog_limit"].includes(String(type))
  ) {
    if (type === "oplog_limit") {
      if (typeof value !== "string" || !/^\d+(?::\d+)?$/.test(value))
        bad(key + " 格式无效。");
    } else if (
      !Number.isSafeInteger(value) ||
      Number(value) < (type === "verbosity" ? 0 : 1) ||
      Number(value) >
        (type === "verbosity" ? 5 : type === "workers" ? 32 : 2147483647)
    )
      bad(key + " 不是有效整数。");
  }
  if (
    type === "string" &&
    (typeof value !== "string" ||
      !value ||
      value.length > 4096 ||
      /[\0\r\n]/.test(value))
  )
    bad(key + " 不是有效文本。");
  if (
    type === "strings" &&
    (!Array.isArray(value) ||
      value.length > 1000 ||
      value.some((v) => typeof v !== "string" || !v || /[\0\r\n,]/.test(v)))
  )
    bad(key + " 必须为文本数组。");
  if (
    ["object", "write_concern"].includes(String(type)) &&
    (!value || typeof value !== "object" || Array.isArray(value))
  )
    bad(key + " 必须为对象。");
  if (
    type === "read_preference" &&
    typeof value !== "string" &&
    (!value || typeof value !== "object")
  )
    bad(key + " 必须为读取偏好字符串或对象。");
  if (type === "write_concern" && Number((value as Document).w) === 0)
    bad("不支持未确认写入。");
}
export function validateSpec(input: ToolSpec): ToolSpec {
  const spec = structuredClone(input),
    meta = metadata.find((m) => m.name === spec.tool);
  if (!meta) bad("不支持此工具。");
  const options: Document = spec.options ?? {};
  spec.options = options;
  for (const [key, value] of Object.entries(options)) {
    const schema = (meta!.options as Record<string, unknown>)[key];
    if (!schema) bad("不支持选项：" + key);
    check(value, schema, key);
  }
  for (const [key, value] of Object.entries(options.native_options ?? {})) {
    const schema = (meta!.native_options as Record<string, unknown>)[key];
    if (!schema) bad("不支持原生选项：" + key);
    check(value, schema, key);
  }
  for (const name of [spec.database, spec.collection])
    if (name && (name.length > 255 || /[\0\r\n]/.test(name)))
      bad("数据库或集合名称无效。");
  if (spec.collection && !spec.database) bad("选择集合时必须指定数据库。");
  const native = options.native_options ?? {};
  for (const [alias, key] of Object.entries({
    ns_from: "nsFrom",
    ns_to: "nsTo",
    oplog_limit: "oplogLimit",
    preserve_uuid: "preserveUUID",
  }))
    if (alias in options && key in native) bad("同一选项不能重复设置。");
  const from = options.ns_from ?? native.nsFrom,
    to = options.ns_to ?? native.nsTo;
  if (!!from !== !!to) bad("命名空间映射必须同时指定来源和目标。");
  if ((options.preserve_uuid ?? native.preserveUUID) && !options.drop)
    bad("保留 UUID 需要同时启用 drop。");
  if ((options.oplog_limit ?? native.oplogLimit) && !options.oplog_replay)
    bad("oplog 限制需要启用重放。");
  if (
    (options.query && options.query_file_id) ||
    (options.fields && options.fields_file_id)
  )
    bad("内联值与上传文件不能同时指定。");
  if (options.oplog_file_id && !options.oplog_replay)
    bad("oplog 文件需要启用重放。");
  if (
    options.oplog_replay &&
    (spec.database ||
      spec.collection ||
      from ||
      options.ns_include?.length ||
      options.ns_exclude?.length)
  )
    bad("oplog 重放要求完整备份，不支持筛选或改名。");
  if (
    spec.tool === "mongorestore" &&
    options.input_format === "bson" &&
    (!spec.database || !spec.collection || options.oplog_replay)
  )
    bad("BSON 恢复必须指定数据库和集合，不能重放 oplog。");
  if (
    spec.tool === "mongoexport" &&
    options.type === "csv" &&
    !options.fields?.length &&
    !options.fields_file_id
  )
    bad("CSV 导出需要字段列表。");
  if (options.num_parallel_collections > 32) bad("并行集合数不能超过 32。");
  if (["mongostat", "mongotop"].includes(spec.tool)) {
    options.rowcount ??= 10;
    options.interval ??= 1;
    if (options.rowcount > 3600 || options.interval > 60)
      bad("监控次数最多 3600，间隔最多 60 秒。");
  }
  if (spec.tool === "mongodump" && options.backup_mode === "consistent") {
    if (options.maintenance_confirmed !== true) bad("一致性备份需要确认维护窗口。");
    if (
      spec.database ||
      spec.collection ||
      options.query ||
      options.query_file_id ||
      native.excludeCollection?.length ||
      native.excludeCollectionsWithPrefix?.length ||
      native.viewsAsCollections
    )
      bad("一致性备份必须覆盖完整实例。");
    if (
      native.readPreference &&
      (typeof native.readPreference === "string"
        ? native.readPreference
        : native.readPreference.mode) !== "primary"
    )
      bad("一致性备份需要 primary 读取。");
  }
  if (spec.tool === "mongorestore" && options.restore_mode === "sharded") {
    if (
      !options.manifest_file_id ||
      !options.maintenance_confirmed ||
      spec.database ||
      spec.collection ||
      options.input_format === "bson" ||
      options.drop ||
      options.oplog_replay ||
      from ||
      options.preserve_uuid ||
      options.ns_include?.length ||
      options.ns_exclude?.length
    )
      bad("分片恢复需要清单、维护确认、完整归档和空目标。");
    if (
      Object.keys(native).some(
        (k) =>
          ![
            "verbose",
            "quiet",
            "writeConcern",
            "sslFIPSMode",
            "numInsertionWorkersPerCollection",
            "maintainInsertionOrder",
            "objcheck",
          ].includes(k),
      )
    )
      bad("分片恢复选项会破坏清单核对。");
  }
  if (spec.tool === "mongofiles") {
    options.action ??= "list";
    if (
      ["get_id", "delete_id", "put_id"].includes(options.action) &&
      !options.id
    )
      bad("此操作需要文件 ID。");
    if (
      !["list", "get_id", "delete_id"].includes(options.action) &&
      !options.filename
    )
      bad("此操作需要文件名。");
    if (options.filename?.startsWith("-") && options.action !== "get_regex")
      bad("文件名不能以短横线开头。");
    if (options.regex_options && !/^[imsx]*$/.test(options.regex_options))
      bad("正则选项无效。");
  }
  const needsInput =
    ["mongorestore", "mongoimport", "bsondump"].includes(spec.tool) ||
    (spec.tool === "mongofiles" && ["put", "put_id"].includes(options.action));
  if (needsInput !== !!spec.input_file_id)
    bad(needsInput ? "请选择输入文件。" : "此操作不接受输入文件。");
  return spec;
}
