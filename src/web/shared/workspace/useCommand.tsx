import { ConnectionTarget } from "../ui/ConnectionTarget";
import { commandTarget } from "../ui/connectionLabel";
import { hasSession } from "../api/api";
import { continuationFeedback, feedbackFor, receiptFeedback, type Feedback } from "../api/feedback";
import type { ExecutionInput } from "../../../../src/shared/contracts";
import { Alert } from "antd";
import { commandReview } from "../../../shared/confirmation";
import { useConnectionContexts } from "./contexts";
import { requestConfirmed } from "./commandRequest";
import { useEffect, useRef, useState } from "react";
import { postOperation, ApiError, connectionPath, errorText, post, pretty } from "../api/api";
import {
  mergeWriteErrors,
  redact,
  resultOutcome,
  writeErrorRows,
} from "../api/json";
import type { Connection, Execution, JsonObject } from "../types";
import { useReview } from "../ui/TargetInput";
import { JsonPreview } from "../ui/JsonPreview";
import { usePageActivity, usePageLeave } from "./activity";

export function useCommand(connection: Connection) {
  const ask = useReview(JSON.stringify([connection.id,connection.updated_at,connection.role,connection.read_only]));
  const manager = useConnectionContexts();
  const activity = usePageActivity();
  const [result, setResult] = useState<unknown>();
  const [error, setMessage] = useState("");
  const [feedback, setFeedback] = useState<Feedback>();
  const dispatched = useRef<string>();
  function setError(value:unknown) {
    if (value) setOutcome(value instanceof ApiError?resultOutcome(value.details):undefined);
    setMessage(errorText(value));
    setFeedback(feedbackFor(value));
  }
  const [loading, setLoading] = useState(false);
  const [contextId, setContextId] = useState<string>();
  const ownedContext = useRef<{ id: string; connectionId: string }>();
  const inFlight = useRef(false);
  const closeOwned = () => {
    const owned = ownedContext.current;
    ownedContext.current = undefined;
    setContextId(undefined);
    // Logout invalidates cursors created by this login on the server.
    if (owned && hasSession())
      void post(
        connectionPath(owned.connectionId) +
          "/contexts/" +
          owned.id +
          "/action",
        { action: "close" },
      ).catch(() => {});
  };
  usePageLeave(closeOwned);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; closeOwned(); };
  }, [connection.id]);
  const [outcome, setOutcome] = useState<string>();
  const [writeErrors, setWriteErrors] = useState<JsonObject[]>([]);
  const errorCursor=useRef<string>();
  const bulkReceipt=useRef<string>();
  function begin(command:string,continuation?:string) {
    dispatched.current=command;
    setError("");
    if (!continuation || errorCursor.current!==continuation) {
      bulkReceipt.current=undefined;
      errorCursor.current=undefined;
      setWriteErrors([]);
      setResult(undefined);
      setOutcome(undefined);
    }
  }
  function accept(response: Execution, continuation?: string) {
    const accumulate=!!continuation && errorCursor.current===continuation;
    errorCursor.current=response.context_id;
    const value = response.result ?? response;
    const receipt=receiptFeedback(response,dispatched.current);
    setFeedback(receipt);
    bulkReceipt.current=(value as JsonObject)?.counts_scope==="returned_cursor_items" ? receipt?.operationId : undefined;
    setResult(value);
    setContextId(response.context_id);
    setOutcome(resultOutcome(response));
    const errors = writeErrorRows(value);
    setWriteErrors((previous) => accumulate ? mergeWriteErrors(previous, errors) : errors);
  }
  function acceptError(e: unknown, continuation?:string) {
    const accumulate=!!continuation && errorCursor.current===continuation;
    if (activity && !activity.alive) return;
    setMessage(errorText(e));
    const info=continuation ? continuationFeedback(e,accumulate ? bulkReceipt.current : undefined)
      : feedbackFor(e,dispatched.current);
    setFeedback(info);
    setOutcome(info?.outcome);
    if (e instanceof ApiError) {
      if (e.operationDetails && (e.operationDetails.redacted || e.operationDetails.writeErrors)) {
        setResult(e.operationDetails);
        const rows = writeErrorRows(e.operationDetails);
        setWriteErrors((previous) => accumulate ? mergeWriteErrors(previous, rows) : rows);
      }
    }
  }
  // Explicit sessions share command receipts. A cancelled confirmation must retain the previous result.
  async function runContext(action:string, send:()=>Promise<Execution>, continuation?:string) {
    if (inFlight.current) return;
    inFlight.current=true;setLoading(true);
    begin(action,continuation);
    try {
      const response=await send();
      if (mounted.current && (!activity || activity.alive)) accept(response,continuation);
      return response;
    } catch (e) {
      if (mounted.current) acceptError(e,continuation);
    } finally {
      inFlight.current=false;
      if (mounted.current) setLoading(false);
    }
  }
  async function invoke(
    database: string,
    command: JsonObject,
    options: {
      preview?: React.ReactNode;
      onOutcome?: (outcome: string) => void;
      target_revision?: string;
      connection_revision?: number;
      onTargetChanged?: () => void;
      beforeDispatch?: () => void;
      onDispatch?: (target: { name:string; database:string; node?:string; context_id?:string }) => void;
      mode?: "operation" | "command";
      node?: string;
      context_id?: string;
    } = {},
  ) {
    if (inFlight.current) return;
    inFlight.current = true;
    const revision = activity?.revision;
    let sent=false;
    setLoading(true);
    try {
      const request = { database, command, mode: options.mode || "operation", node: options.node || undefined, context_id: options.context_id, target_revision: options.target_revision, connection_revision: options.connection_revision };
      const rule = commandReview(connection, request);
      const response = await requestConfirmed(
        confirmation => {
          if (!mounted.current || activity && (!activity.alive || !activity.active || activity.revision !== revision)) throw new Error("已取消");
          options.beforeDispatch?.();
          sent=true;
          begin(Object.keys(command)[0]);
          if (options.onDispatch) {
            // A review that was cancelled must keep the previous command and cursor intact.
            if (!options.context_id || ownedContext.current?.id !== options.context_id) closeOwned();
            else setContextId(undefined);
            options.onDispatch({name:Object.keys(command)[0],database,node:request.node,context_id:request.context_id});
          }
          const result = postOperation<Execution>(connectionPath(connection.id) + "/execute", { ...request, confirmation } satisfies ExecutionInput);
          return manager && (options.context_id || "startSession" in command) ? manager.track(result) : result;
        },
        () => ask(rule, <>
          <Alert type={rule.danger ? 'warning' : 'info'} message={<ConnectionTarget connection={connection}
            resource={commandTarget(database, command) + (request.node ? ' / 节点 ' + request.node : '') +
              (request.context_id ? ' / 上下文 ' + request.context_id : '')}/>}/>
          {options.preview ?? <JsonPreview label="操作预览" value={pretty(redact(command))}/>}
        </>),
        rule.level !== 'direct',
      );
      options.onOutcome?.(resultOutcome(response) || "succeeded");
      if (!options.context_id || ownedContext.current?.id !== options.context_id) closeOwned();
      if (response.context_id && "startSession" in command && manager)
        await manager.register(response.context_id, "session", database);
      void manager?.refresh();
      if (!response.context_id && ownedContext.current?.id === options.context_id) ownedContext.current=undefined;
      if (response.context_id && response.context_id !== options.context_id && !("startSession" in command && manager))
        ownedContext.current = {
          id: response.context_id,
          connectionId: connection.id,
        };
      if (
        !mounted.current || activity &&
        (!activity.alive || !activity.active || activity.revision !== revision)
      ) {
        closeOwned();
        return;
      }
      accept(response);
      return ["partial", "unknown", "pending", "failed"].includes(
        resultOutcome(response) || "",
      )
        ? undefined
        : response;
    } catch (e) {
      if (sent && e instanceof ApiError && e.code === "TARGET_CHANGED") options.onTargetChanged?.();
      if (sent && options.context_id && manager) {
        if (("commitTransaction" in command || "abortTransaction" in command) &&
            (!(e instanceof ApiError) || resultOutcome(e.details) === "unknown"))
          manager.uncertain(options.context_id);
        void manager.refresh();
      }
      if (sent && errorText(e) !== "已取消") options.onOutcome?.(e instanceof ApiError ? resultOutcome(e.details) || (e.status>=500?"unknown":"failed") : "unknown");
      if (e instanceof ApiError && ["CONTEXT_NOT_FOUND","CONTEXT_EXPIRED"].includes(e.code ?? "") && options.context_id)
        manager?.expire(options.context_id);
      if (errorText(e) !== "已取消") acceptError(e);
      return undefined;
    } finally {
      if (sent && (["renameCollection","drop","create","dropDatabase"].includes(Object.keys(command)[0]) ||
          Array.isArray(command.pipeline) && command.pipeline.some(stage=>stage && typeof stage==="object" && "$out" in stage)))
        window.dispatchEvent(new CustomEvent("document-targets-changed",{detail:connection.id}));
      inFlight.current = false;
      setLoading(false);
    }
  }
  async function contextAction(action: "next" | "close_cursor", id = contextId) {
    if (!id || inFlight.current) return;
    inFlight.current = true;
    const revision = activity?.revision;
    setLoading(true);
    begin(action,action==="next"?id:undefined);
    try {
      const response = await postOperation<Execution>(
        connectionPath(connection.id) + "/contexts/" + id + "/action",
        { action },
      );
      void manager?.refresh();
      if (
        mounted.current && (!activity ||
        (activity.alive && activity.active && activity.revision === revision))
      ) {
        if (!response.context_id && ownedContext.current?.id === id) ownedContext.current = undefined;
        accept(response, action==='next' ? id : undefined);
        return response;
      }
    } catch (e) {
      if (e instanceof ApiError && ["CONTEXT_NOT_FOUND","CONTEXT_EXPIRED"].includes(e.code ?? "")) {
        if (ownedContext.current?.id === id) ownedContext.current = undefined;
        setContextId(undefined);
      }
      dispatched.current=action;
      acceptError(e, action==='next' ? id : undefined);
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }
  return {
    runContext,
    run: invoke,
    result,
    error, feedback,
    loading,
    contextId,
    setContextId,
    setResult,
    clearFeedback() {
      setError("");
      if (!contextId && outcome === "pending") {
        setOutcome(undefined);
        setResult(undefined);
      }
    },
    setError,
    outcome,
    writeErrors,
    next: () => contextAction("next"),
    nextOwned: () => ownedContext.current ? contextAction("next", ownedContext.current.id) : undefined,
    release: closeOwned,
    closeCursor: () => contextAction("close_cursor"),
  };
}
