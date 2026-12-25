import type { JsonObject, Role } from "./contracts.js";
export type { JsonObject, Role } from "./contracts.js";
export interface User {
  id: string;
  username: string;
  is_admin: boolean;
  disabled?: boolean;
}
export interface Connection {
  id: string;
  name: string;
  masked_uri?: string;
  target_address?: string;
  source_id?: string;
  environment?: import("./contracts.js").ConnectionEnvironment | null;
  uri?: string;
  options?: JsonObject;
  read_only: boolean;
  role: Role;
  updated_at?: number;
  runtime_revision?: number;
  timeouts?: import("./command-timeouts.js").CommandTimeouts;
}
export interface EffectiveGrant {
  user_id: string;
  username: string;
  disabled: boolean;
  direct_role: Role | null;
  inherited_role: "admin" | null;
  source: "platform_admin" | "direct" | "none";
  effective_role: Role | null;
  read_only: boolean;
  can_write: boolean;
}
export interface ConnectionList {
  connections: Connection[];
  order_revision: number;
}
export interface Database {
  name: string;
  stats_allowed?: boolean;
  sizeOnDisk?: unknown;
  empty?: boolean;
}
/** Canonical Extended JSON counters and sizes in bytes from dbStats. */
export interface DatabaseStats {
  collections: unknown;
  objects: unknown;
  storageSize: unknown;
  indexSize: unknown;
}
export interface Collection {
  name: string;
  type?: string;
  options?: JsonObject;
}
export interface CommandEntry {
  name: string;
  category: string;
  description: string;
  template: JsonObject;
  parameters?: unknown;
  documentation?: string;
  target?: string;
  execution?: string;
  permissions?: {
    platform: string;
    mongodb: {
      actions: string[];
      resources: JsonObject[];
      conditional: string;
      authorization_url: string;
      command_documentation: string;
      actions_are_complete: boolean;
    };
  };
  page_entry?: {
    page: string;
    label: string;
    command: string;
    fallback: string;
  };
  validation?: {
    status: string;
    server_version?: string;
    checked_at?: string;
    topologies: string[];
    evidence: string[];
    scope: string;
    negative_tests?: string[];
  };
  destructive?: boolean;
  verification?: string;
  applicable?: boolean;
  reason?: string;
  status?: string;
  availability?: string;
  database?: string;
}
export interface Execution {
  result?: unknown;
  context_id?: string;
  cursor_read_only?: boolean;
  [key: string]: unknown;
}
export interface Job {
  id: string;
  tool: string;
  status: string;
  created_at?: string;
  database?: string;
  result?: unknown;
  log?: string;
  logs?: unknown;
  error?: string;
  artifacts?: unknown[];
  export_scope?: import("./contracts.js").QueryExportScope;
  [key: string]: unknown;
}

export interface ContextStatus {
  id: string;
  kind: 'session' | 'transaction' | 'cursor' | 'change_stream';
  origin_database: string;
  database: string;
  collection?: string;
  cursor_open: boolean;
  transaction_active: boolean;
  transaction_state?: 'active' | 'ending' | 'ended' | 'unknown';
  expires_at: number;
}
