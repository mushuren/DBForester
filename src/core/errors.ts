import {
  Int32, MongoError,
  MongoNetworkError,
  MongoNetworkTimeoutError,
  MongoServerSelectionError,
  MongoWriteConcernError,
  MongoServerError,
  MongoOperationTimeoutError,
} from "mongodb";
import { applicationCategory, diagnostic, mongoCategory, type Diagnostic, type DiagnosticCategory } from "../shared/diagnostics.js";
import type { Outcome, ErrorBody } from "../shared/contracts.js";
export class AppError extends Error {
  operationId?: string;
  constructor(
    public status: number,
    public code: string,
    message: string,
    public outcome: Outcome = "failed",
    public details?: unknown,
    public diagnostic?: Diagnostic,
  ) {
    super(message);
  }
}
export function fail(status: number, code: string, message: string): never {
  throw new AppError(status, code, message);
}
export function communicationTimeout(mutating: boolean) {
  return new AppError(504, "COMMUNICATION_TIMEOUT", mutating
    ? "数据库通信超时，写入结果待核对。请勿重复提交。"
    : "数据库通信超时，未获取完整查询结果。", mutating ? "unknown" : "failed");
}
export function directShardError(error: unknown) {
  return error instanceof MongoServerError && Number(error.code) === 13 &&
    /connecting directly to a shard\b[\s\S]*\bmongos\b/i.test(error.message);
}
/** Follow driver causes only to match known codes. Never serialize the error tree. */
function networkCategory(error: unknown): DiagnosticCategory | undefined {
  const causes: unknown[] = [error];
  if (error instanceof MongoServerSelectionError && error.reason?.servers) {
    for (const server of error.reason.servers.values()) causes.push(server.error);
  }
  const matches = new Set<DiagnosticCategory>();
  for (let i = 0; i < causes.length && i < 64; i++) {
    const item = causes[i];
    if (!(item instanceof Error)) continue;
    const code = "code" in item ? item.code : undefined;
    if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "ENODATA") matches.add("dns");
    else if (code === "ECONNREFUSED") matches.add("refused");
    else if (code === "CERT_HAS_EXPIRED") matches.add("certificateExpired");
    else if (typeof code === "string" && /^(?:ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_(?:VERIFY|GET_ISSUER)|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN)/.test(code)) matches.add("tls");
    else if (code === "ENETUNREACH" || code === "EHOSTUNREACH" || code === "ECONNRESET") matches.add("network");
    if (item.cause && !causes.includes(item.cause)) causes.push(item.cause);
    if (item instanceof AggregateError) causes.push(...item.errors.slice(0, 16));
  }
  return matches.size === 1 ? [...matches][0] : undefined;
}

export function mongoCode(value: unknown) {
  const n = value instanceof Int32 ? value.valueOf() : value;
  return typeof n === "number" && Number.isSafeInteger(n) ? n : undefined;
}
export function classify(error: unknown, mutating = false): AppError {
  if (error instanceof MongoNetworkTimeoutError || error instanceof MongoOperationTimeoutError)
    return communicationTimeout(mutating);
  if (error instanceof AppError) return error;
  const network = networkCategory(error);
  if (error instanceof MongoError || network) {
    const code = error instanceof MongoServerError ? mongoCode(error.code) : undefined;
    const uncertain = mutating && (
      !(error instanceof MongoError) || error.hasErrorLabel("UnknownTransactionCommitResult") ||
      (!(error instanceof MongoServerSelectionError) && error instanceof MongoNetworkError) ||
      error instanceof MongoWriteConcernError ||
      (error instanceof MongoServerError && [50,64,89,91,11600,11601,11602,262].includes(code ?? -1) &&
        !error.hasErrorLabel("NoWritesPerformed")));
    const partial = error instanceof MongoServerError && Array.isArray(error.writeErrors) && error.writeErrors.length > 0;
    const outcome = uncertain ? "unknown" : partial ? "partial" : "failed";
    const category = directShardError(error) ? "router" :
      (code === 2 || code === 9) && error instanceof MongoServerError &&
        /unknown (?:top level )?operator|unrecognized (?:pipeline stage|expression)/i.test(error.message) ? "operator" :
      code !== undefined ? mongoCategory(code) : network ??
      (error instanceof MongoServerSelectionError ? "selection" : error instanceof MongoNetworkError ? "network" : "database");
    const info = diagnostic(category, outcome, code);
    // MongoDB authentication does not invalidate the DBForester login.
    return new AppError(code === 13 ? 403 : 503, "MONGODB_ERROR",
      (uncertain ? "操作结果不确定。" : "") + info.reason + info.hint,
      outcome, code === undefined ? undefined : {code}, info);
  }
  if (
    error instanceof Error &&
    "code" in error &&
    String(error.code).startsWith("SQLITE_CONSTRAINT")
  )
    return new AppError(409, "CONFLICT", "记录冲突或关联对象不存在。");
  return new AppError(
    500,
    "INTERNAL_ERROR",
    "操作未完成，请查看服务日志。",
    mutating ? "unknown" : "failed",
  );
}
export function errorBody(error: AppError): ErrorBody {
  const category = applicationCategory(error.code);
  const info = error.diagnostic
    ? diagnostic(error.diagnostic.category,error.outcome,error.diagnostic.mongo_code)
    : category && diagnostic(category,error.outcome);
  return {
    error: {
      code: error.code,
      message: error.message,
      ...(info && { diagnostic: info }),
      ...(error.details === undefined ? {} : { details: error.details }),
    },
    outcome: error.outcome,
    ...(error.operationId && { operation_id: error.operationId }),
  };
}
