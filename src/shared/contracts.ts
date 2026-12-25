import { Type, type Static } from "@sinclair/typebox";
export const Text = Type.String({ minLength: 1, maxLength: 256 });
export const ConfirmationSchema = Type.Object({
  kind: Type.Union([Type.Literal('click'), Type.Literal('text')]),
  target: Type.String({ pattern: '^[a-f0-9]{64}$' }),
  value: Type.Optional(Type.String({ maxLength: 256 })),
  scope: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });
export type Confirmation = Static<typeof ConfirmationSchema>;
export const RoleSchema = Type.Union([
  Type.Literal("reader"),
  Type.Literal("editor"),
  Type.Literal("admin"),
]);
export type Role = Static<typeof RoleSchema>;
export type Outcome = "succeeded" | "failed" | "partial" | "unknown";
export type JsonObject = Record<string, unknown>;
export interface Member {
  id: string;
  username: string;
  is_admin: boolean;
  disabled: boolean;
}
export interface PrincipalRef {
  connection_id: string;
  database: string;
  user: string;
}
export interface RoleRef {
  db: string;
  role: string;
}
export interface ErrorBody {
  operation_id?: string;
  error: { code: string; message: string; details?: unknown; diagnostic?: import("./diagnostics.js").Diagnostic };
  outcome: Outcome;
}
export const LoginFields = {
  username: Type.String({ minLength: 1, maxLength: 128 }),
  password: Type.String({ minLength: 1, maxLength: 1024 }),
};
export const LoginSchema = Type.Object(LoginFields, {
  additionalProperties: false,
});
export const SetupSchema = Type.Object(
  { ...LoginFields, setup_token: Text },
  { additionalProperties: false },
);
export const MemberCreateSchema = Type.Object(
  {
    ...LoginFields,
    password: Type.String({ minLength: 12, maxLength: 1024 }),
    is_admin: Type.Optional(Type.Boolean()),
    disabled: Type.Optional(Type.Boolean()),
    confirmation: Type.Optional(ConfirmationSchema),
  },
  { additionalProperties: false },
);
export const MemberUpdateSchema = Type.Object(
  {
    password: Type.Optional(Type.String({ minLength: 12, maxLength: 1024 })),
    is_admin: Type.Optional(Type.Boolean()),
    disabled: Type.Optional(Type.Boolean()),
    confirmation: Type.Optional(ConfirmationSchema),
  },
  { additionalProperties: false },
);
export type MemberCreateInput = Static<typeof MemberCreateSchema>;
export type MemberUpdateInput = Static<typeof MemberUpdateSchema>;
const Seconds = Type.Integer({ minimum: 1, maximum: 86400 });
const EnvironmentSchema = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 16, pattern: "^(?!.*[\\x00-\\x1f\\x7f\\u202a-\\u202e\\u2066-\\u2069])\\S(?:.*\\S)?$" }),
  color: Type.Union([Type.Literal("blue"), Type.Literal("green"), Type.Literal("orange"),
    Type.Literal("red"), Type.Literal("purple")]),
}, { additionalProperties: false });
export type ConnectionEnvironment = Static<typeof EnvironmentSchema>;
export const ConnectionInputSchema = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 128 }),
    environment: Type.Optional(Type.Union([EnvironmentSchema, Type.Null()])),
    uri: Type.Optional(Type.String({ maxLength: 16384 })),
    timeouts: Type.Optional(Type.Object({
      query: Type.Optional(Seconds), write: Type.Optional(Seconds), structure: Type.Optional(Seconds),
    }, { additionalProperties: false })),
    options: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    read_only: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export const ConnectionUpdateSchema = Type.Object(
  { ...ConnectionInputSchema.properties, revision: Type.Number(), confirmation: Type.Optional(ConfirmationSchema) },
  { additionalProperties: false },
);
export const OperationId = Type.String({ pattern: "^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$" });
export const ExecutionSchema = Type.Object(
  {
    operation_id: Type.Optional(OperationId),
    database: Text,
    command: Type.Record(Type.String(), Type.Unknown()),
    mode: Type.Optional(
      Type.Union([Type.Literal("operation"), Type.Literal("command")]),
    ),
    confirmation: Type.Optional(ConfirmationSchema),
    context_id: Type.Optional(Text),
    target_revision: Type.Optional(Text),
    connection_revision: Type.Optional(Type.Number()),
    match_count: Type.Optional(Type.Boolean()),
    document_preview: Type.Optional(Type.Boolean()),
    node: Type.Optional(Text),
  },
  { additionalProperties: false },
);
export type ExecutionInput = Static<typeof ExecutionSchema>;
export interface ExecutionResult {
  result: unknown;
  context_id?: string;
  has_more?: boolean;
  [key: string]: unknown;
}
export const ContextSchema = Type.Object(
  {
    database: Text,
    kind: Type.Union(
      ["session", "transaction", "cursor", "change_stream"].map((x) =>
        Type.Literal(x),
      ),
    ),
    collection: Type.Optional(Text),
    pipeline: Type.Optional(Type.Array(Type.Unknown())),
    node: Type.Optional(Text),
  },
  { additionalProperties: false },
);
export const QueryExportSchema = Type.Object({
  database: Text,
  command: Type.Record(Type.String(), Type.Unknown()),
  range: Type.Union([Type.Literal("original"),Type.Literal("all")]),
  connection_revision: Type.Number(),
  target_revision: Text,
  confirmation: Type.Optional(ConfirmationSchema),
}, { additionalProperties: false });
export type QueryExportInput = Static<typeof QueryExportSchema>;
export interface QueryExportScope {
  range: QueryExportInput["range"];
  filtered: boolean;
  skip: number;
  limit: number;
  field_count: number | null;
}

export const JobSchema = Type.Object(
  {
    tool: Text,
    database: Type.Optional(Type.String()),
    collection: Type.Optional(Type.String()),
    options: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    input_file_id: Type.Optional(Text),
    confirmation: Type.Optional(ConfirmationSchema),
    timeout_seconds: Type.Optional(
      Type.Integer({ minimum: 1, maximum: 86400 }),
    ),
  },
  { additionalProperties: false },
);
export type ToolSpec = Static<typeof JobSchema>;
export type TaskState =
  | "queued"
  | "running"
  | "cancelling"
  | "cancelled"
  | "timed_out"
  | "succeeded"
  | "failed"
  | "partial"
  | "unknown"
  | "needs_verification"
  | "needs_recovery"
  | "verified";
const GroupRole = Type.Object({ db: Text, role: Text }, { additionalProperties: false });
const GroupRefs = Type.Array(GroupRole, { maxItems: 100 });
export const GroupSchema = Type.Object(
  {
    action: Type.Union([Type.Literal("create"), Type.Literal("update"), Type.Literal("delete"),
      Type.Literal("members"), Type.Literal("create_user")]),
    group: Type.Optional(GroupRole),
    description_revision: Type.Optional(Type.Integer({ minimum: 0 })),
    display_name: Type.Optional(Type.String({ maxLength: 100 })),
    description: Type.Optional(Type.String({ maxLength: 1000 })),
    roles: Type.Optional(Type.Array(GroupRole, { maxItems: 500 })),
    privileges: Type.Optional(
      Type.Array(Type.Record(Type.String(), Type.Unknown()), { maxItems: 500 }),
    ),
    add: Type.Optional(GroupRefs),
    remove: Type.Optional(GroupRefs),
    targets: Type.Optional(Type.Array(
      Type.Object({ database: Text, user: Text }, { additionalProperties: false }), { maxItems: 1000 },
    )),
    groups: Type.Optional(GroupRefs),
    database: Type.Optional(Text),
    command: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  },
  { additionalProperties: false },
);
export type GroupInput = Static<typeof GroupSchema>;
