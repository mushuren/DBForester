import type { DiagnosticCategory } from "./diagnostics.js";
export type OperationState = "queued" | "running" | "succeeded" | "failed" | "partial" | "unknown";
export type Evidence = "expected" | "original" | "different" | "absent" | "present" | "metadata"
  | "unavailable" | "manual" | "target_changed";

export interface OperationStatus {
  operation_id: string;
  database: string;
  command: string;
  collection?: string;
  transaction?: boolean;
  state: OperationState;
  created_at: number;
  updated_at: number;
  code?: string;
  category?: DiagnosticCategory;
  mongo_code?: number;
  recorded_at?: number;
  counts?: Record<string, number>;
  failed_indices?: number[];
  evidence?: Evidence;
  review?: string;
  resolved: boolean;
  needs_attention: boolean;
}
