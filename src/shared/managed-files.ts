import type { ConnectionEnvironment } from "./contracts.js";

export type FilePurpose = "backup" | "manifest" | "export" | "upload" | "log" | "other";
export type FileCategory = FilePurpose | "copy";
export const fileCategories: Record<FileCategory,string> = {
  backup:"备份归档",manifest:"备份清单",export:"导出文件",upload:"上传文件",copy:"复制文件",log:"执行日志",other:"其他文件",
};
export interface FileOrigin {
  connection_id: string;
  name?: string;
  environment?: ConnectionEnvironment | null;
  target_address?: string;
  source_id?: string;
  tool?: string;
  database?: string;
  collection?: string;
  job_id?: string;
  paired?: boolean;
  actor_id?: string;
}
export interface ManagedFile {
  id: string;
  name: string;
  kind: string;
  size: number;
  created_at: number;
  purpose: FilePurpose;
  generated_at?: number;
  origin?: FileOrigin;
  parent_id?: string;
  parent_connection_id?: string;
  restricted?: boolean;
  creator?: string;
  unavailable?: string;
  blocked?: string;
}
export const fileCategory = (file: Pick<ManagedFile,"kind"|"purpose">) => file.kind==="copy" ? "copy" : file.purpose;

export interface CleanupPreview {
  files: ManagedFile[];
  bytes: number;
  rule?: import("./confirmation.js").Requirement;
}
export interface CleanupResult {
  batch_id:string;
  deleted:string[];
  bytes:number;
  failed:{id:string;reason:string}[];
  remaining:string[];
}

export interface RemovalInventory {
  digest:string;
  count:number;
  bytes:number;
  groups:{category:FileCategory;count:number;bytes:number}[];
}
