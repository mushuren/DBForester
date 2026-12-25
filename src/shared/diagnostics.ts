import { productName } from "./brand.js";
/** Only fixed, non-sensitive explanations cross the diagnostic boundary. */
const messages = {
  authentication: ["MongoDB 认证失败。", "请核对连接的认证信息和认证数据库。"],
  authorization: ["MongoDB 拒绝了当前操作。", "请核对目标资源及访问权限，必要时重新检测。"],
  router: ["当前直连分片成员。", "执行此操作需要连接分片集群的 mongos 路由。"],
  parameter: ["MongoDB 无法接受当前参数。", "请检查参数类型、取值范围和操作符。"],
  syntax: ["MongoDB 无法解析命令。", "请检查命令结构、字段及操作符语法。"],
  operator: ["命令中存在无法识别的操作符。", "请检查操作符的名称、位置和适用版本。"],
  namespace: ["目标数据库或集合不存在。", "请刷新资源列表并核对目标。"],
  duplicate: ["写入的数据违反了唯一索引约束。", "请检查主键或其他唯一索引对应的字段。"],
  validation: ["文档未通过集合校验。", "请对照集合校验规则检查必填字段、类型和取值。"],
  cursor: ["MongoDB 已找不到该游标。", "请检查已读取的结果。如需继续查询，请重新发起只读查询。"],
  transaction: ["MongoDB 已找不到该事务。", "请检查事务状态和最终处置记录，勿直接重复写入。"],
  unsupported: ["当前节点不支持此命令。", "请核对命令名称、数据库版本、部署方式和目标节点。"],
  deadline: ["数据库执行时间超过限制。", "请检查查询范围、索引和执行时间限制。"],
  communication: ["数据库通信超时，未获取完整结果。", "请检查网络连接及通信超时设置。"],
  selection: ["在指定时间内未找到可用的数据库节点。", "请检查服务器地址、端口、网络连接和副本集配置。"],
  network: ["与 MongoDB 的连接中断或目标不可达。", "请检查服务器地址、端口和网络连接。"],
  dns: ["无法解析数据库主机名。", "请检查服务器地址和 DNS 配置。"],
  refused: ["数据库连接被拒绝。", "请检查服务是否启动以及监听地址和端口。"],
  certificateExpired: ["TLS 证书已过期。", "请核对证书有效期和系统时间。"],
  tls: ["无法建立受信任的 TLS 连接。", "请检查服务器名称、证书链和 TLS 配置。"],
  database: ["MongoDB 未能完成此操作。", "请核对目标、参数和错误码，必要时联系管理员。"],
  service: [`无法获取 ${productName} 服务的响应。`, "请检查服务状态和网络连接。"],
  batch: ["部分操作未完成。", "请查看失败明细，仅处理已确认失败或未执行的项目。"],
  writeConcern: ["MongoDB 未能确认写入结果。", "请先核对实际结果，勿重复提交。"],
  receipt: ["未收到写入确认。", "请在操作记录中核对，勿重复提交。"],
  queueFull: ["排队容量不足，操作未发送。", "请等待其他操作完成后再提交。"],
  queueTimeout: ["排队超时，操作未发送。", "请检查正在执行的操作，稍后再提交。"],
  expired: ["上下文已过期。", "请核对之前的操作状态，如需继续请重新创建上下文。"],
  missing: ["找不到可访问的上下文。", "请核对上下文编号、当前连接和所属账号。"],
  interrupted: ["执行期间服务中断。", "请核对原操作结果，勿重复提交。"],
  registered: ["相同操作已登记，本次没有重复执行。", "请在操作记录中查看原操作状态。"],
  inactive: ["该事务已结束或结果待核对。", "请查看事务的最终处置，勿重复提交。"],
  notSent: ["操作未发送。", "请检查服务状态和操作记录。"],
} as const;
export type DiagnosticCategory = keyof typeof messages;
export interface Diagnostic {
  category: DiagnosticCategory;
  reason: string;
  hint: string;
  mongo_code?: number;
}
export function isCategory(key: unknown): key is DiagnosticCategory {
  return typeof key === "string" && Object.hasOwn(messages, key);
}
export function diagnostic(category: DiagnosticCategory, outcome?: string, code?: number): Diagnostic {
  const [fallback, advice] = messages[category];
  const cause=category==="batch" && Number.isSafeInteger(code) ? mongoCategory(code) : undefined;
  const reason=cause && cause!=="database" ? messages[cause][0] : fallback;
  const hint = outcome === "unknown" ? "请先核对原操作的实际结果，勿重复提交。" :
    outcome === "partial" ? messages.batch[1] : advice;
  return {category, reason, hint, ...(Number.isSafeInteger(code) ? {mongo_code:code} : {})};
}

const categories: Record<number, DiagnosticCategory> = {
  2:"parameter", 6:"network", 7:"dns", 9:"syntax", 13:"authorization", 14:"parameter",
  18:"authentication", 26:"namespace", 43:"cursor", 50:"deadline", 59:"unsupported",
  64:"writeConcern", 121:"validation", 251:"transaction", 262:"deadline", 11000:"duplicate",
};
export function mongoCategory(code?: number): DiagnosticCategory {
  return code === undefined ? "database" : categories[code] ?? "database";
}
const application: Record<string, DiagnosticCategory> = {
  QUEUE_FULL:"queueFull", QUEUE_TIMEOUT:"queueTimeout", COMMUNICATION_TIMEOUT:"communication",
  CONTEXT_EXPIRED:"expired", CONTEXT_NOT_FOUND:"missing", INTERRUPTED:"interrupted",
  WRITE_UNCONFIRMED:"receipt", RECEIPT_UNAVAILABLE:"receipt",
  OPERATION_EXISTS:"registered", TRANSACTION_INACTIVE:"inactive", NOT_DISPATCHED:"notSent",
  QUEUE_CANCELLED:"notSent", OPERATION_UNAVAILABLE:"notSent",
};
export function applicationCategory(code?: string) {
  return code && Object.hasOwn(application,code) ? application[code] : undefined;
}
