import { Alert, Button, Empty, List, Space, Tag, Typography } from "antd";
import { SideDrawer, useAppConfirm } from "./overlays";
import { HistoryOutlined } from "@ant-design/icons";
import { useEffect, useRef, useState } from "react";
import type { Evidence, OperationState, OperationStatus } from "../../../shared/operations";
import { reads } from "../api/queries";
import { mutationAffects } from "../api/readCache";
import { api, connectionPath, operationEvent, showOperationsEvent, post } from "../api/api";
import { operationKey, recordFeedback } from "../api/feedback";
import { useFailure } from "../workspace/useFailure";
import { FailureAlert, TechnicalDetails } from "./FailureAlert";

const labels: Record<OperationState, string> = {
  queued: "等待执行", running: "执行中", succeeded: "成功", failed: "失败", partial: "部分完成", unknown: "结果待核对",
};
const observations: Record<Evidence, string> = {
  expected: "当前文档与预期内容一致。", original: "当前文档仍与原文一致。",
  absent: "当前未找到目标。", present: "当前目标存在。", different: "当前数据与预期不一致。",
  metadata: "核对的集合或索引元数据与预期一致。", manual: "需要手动核对目标及各项结果。",
  unavailable: "暂时无法读取目标，请检查连接和权限。", target_changed: "连接配置已变化，请在原目标手动核对。",
};
const countLabels: Record<string, string> = {
  n: "匹配或处理", nModified: "修改", nInserted: "插入", nMatched: "匹配", nDeleted: "删除",
  nUpserted: "新增", total: "总数", succeeded: "成功", failed: "失败", unattempted: "未执行", reported: "已返回",
  unknown:"结果未确认", unreported:"未返回明细",
};
type Page = { operations: OperationStatus[]; pending: number; has_more: boolean };

export default function OperationRecords({ connection, name }: { connection: string; name: string }) {
  const base = connectionPath(connection) + "/operations";
  const [open, setOpen] = useState(false), [refresh, setRefresh] = useState(0), [offset, setOffset] = useState(0);
  const [page,setPage]=useState<Page>(), [busy,setBusy]=useState("");
  const [target,setTarget]=useState<string>();
  const [error,setError,feedback]=useFailure();
  const [actionError,setActionError,actionFeedback]=useFailure();
  const requestedCheck=useRef<string>();
  const confirmDialog = useAppConfirm();
  const mounted = useRef(true);
  const background = useRef(new Set<string>());
  const reload = () => setRefresh(n => n + 1);
  useEffect(() => {
    mounted.current = true;
    const show = (event:Event) => {
      const detail=(event as CustomEvent).detail;
      const id=operationKey(detail?.id ?? detail);
      requestedCheck.current=detail?.check===true?id:undefined;
      setActionError(""); setError(""); setPage(undefined);
      setTarget(id); setOffset(0); setOpen(true); reload();
    };
    window.addEventListener(showOperationsEvent, show);
    window.addEventListener(operationEvent, reload);
    window.addEventListener("focus", reload);
    return () => {
      mounted.current = false;
      window.removeEventListener(showOperationsEvent, show);
      window.removeEventListener(operationEvent, reload);
      window.removeEventListener("focus", reload);
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      let active = false;
      try {
        const next = await api<Page>(base + "?offset=" + offset, { signal: controller.signal });
        if (controller.signal.aborted) return;
        active = next.operations.some(row => row.state === "running" || row.state === "queued");
        if (!offset) {
          const running = new Set(next.operations.filter(row => row.code === "BACKGROUND").map(row => row.operation_id));
          if ([...background.current].some(id => !running.has(id))) {
            reads.invalidate(path => mutationAffects(connectionPath(connection) + "/execute", path), true);
            window.dispatchEvent(new CustomEvent("document-targets-changed", { detail: connection }));
          }
          background.current = running;
        }
        if (open && target) {
          // Fetch by ID even when the record has moved to a different page.
          let item=next.operations.find(row=>row.operation_id===target) ??
            await api<OperationStatus>(base+"/"+target,{signal:controller.signal});
          if (controller.signal.aborted) return;
          active ||= item.state==="running" || item.state==="queued";
          if (requestedCheck.current===target) {
            // Only an explicit user click can request verification, never a poll or a re-render.
            requestedCheck.current=undefined;
            if (item.needs_attention && (item.state==="unknown" || item.state==="partial")) {
              try { item=await post<OperationStatus>(base+"/"+target+"/verify",{}); }
              catch(e){ if(!controller.signal.aborted)setActionError(e); }
            }
          }
          if (controller.signal.aborted) return;
          setPage({...next,operations:[item]});
        } else setPage(next);
        setError("");
      } catch (e) {
        if (!controller.signal.aborted) { requestedCheck.current=undefined;setError(e); }
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, active ? 2000 : open ? 10000 : 30000);
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [base, offset, refresh, open, target]);

  async function act(row: OperationStatus, action: "verify" | "resolve" | "received") {
    if (busy) return;
    setActionError("");
    setBusy(row.operation_id);
    try {
      if (action === "resolve") {
        const accepted = await confirmDialog({
          title: "确认已核对原操作？", zIndex: 1300,
          content: "原操作可能已经生效。再次提交可能重复写入，批量操作只能提交确认未执行的项目。此处仅解除拦截，不会执行写入。",
          okText: "已核对并接受风险", okButtonProps: { danger: true }, cancelText: "继续保留",
        });
        if (!accepted || !mounted.current) return;
      }
      await post(base + "/" + row.operation_id + "/" + action, action === "resolve" ? { confirm: true, review: row.review } : {});
      reload();
    } catch (e) { setActionError(e); }
    finally { setBusy(""); }
  }
  function allRecords() {
    requestedCheck.current=undefined;setPage(undefined);setTarget(undefined);
    setOffset(0);setActionError("");setError("");setOpen(true);reload();
  }
  return <>
    <Button type={page?.pending ? "default" : "text"} aria-label="操作记录" title="操作记录" icon={<HistoryOutlined/>}
      onClick={allRecords}>{page?.pending ? "待核对或执行 " + page.pending : null}</Button>
    <SideDrawer zIndex={1200} title={"操作记录 · " + name} width={540} open={open} onClose={()=>{requestedCheck.current=undefined;setTarget(undefined);setOpen(false);}}
      extra={<Space>{target&&<Button onClick={allRecords}>全部记录</Button>}<Button onClick={reload}>刷新</Button></Space>}>
      {error && <FailureAlert title="操作记录读取失败" error={error} feedback={feedback}>
        {target&&<div>操作编号 {target}，暂时无法核对，请勿重复提交。</div>}
      </FailureAlert>}
      {actionError && <FailureAlert title="核对记录更新失败" error={actionError} feedback={actionFeedback}/>}
      {(!target||!error)&&<>
      <List loading={!page && !error} dataSource={page?.operations ?? []} rowKey="operation_id"
        locale={{ emptyText: <Empty description="暂无操作记录"/> }} renderItem={row => {
          const uncertain = row.state === "partial" || row.state === "unknown";
          const details=recordFeedback(row);
          const zero = ["update", "delete"].includes(row.command) && row.counts?.n === 0;
          return <List.Item><Space direction="vertical" size={5} style={{width:"100%"}}>
            <Space wrap><Tag color={uncertain ? "orange" : row.state === "failed" ? "red" : "blue"}>
              {row.code === "BULK_CURSOR" ? "尚有批量结果未读取" :
                row.state === "running" && (row.code === "BACKGROUND" || row.code === "SLOW_QUERY") ? "后台执行中" : zero && row.state === "succeeded" ? "未匹配文档" : labels[row.state]}
            </Tag><Typography.Text strong>{row.command} · {row.database}{row.collection && "." + row.collection}</Typography.Text></Space>
            <Typography.Text type="secondary">{new Date(row.created_at * 1000).toLocaleString()} {row.transaction && "· 事务内操作，以最终事务处置为准"}</Typography.Text>
            <Typography.Text copyable>{row.operation_id}</Typography.Text>
            {row.counts && Object.keys(row.counts).length>0 && <span>{Object.entries(row.counts).map(([k, v]) => (countLabels[k]??k) + " " + v).join(" · ")}</span>}
            {!!row.failed_indices?.length && <span>已知失败项索引（从 0 起） {row.failed_indices.join("、")}</span>}
            {row.failed_indices && row.failed_indices.length<(row.counts?.failed??0) &&
              <span>仅保留前 {row.failed_indices.length} 个失败项索引。</span>}
            {details?.info && <span>{details.info.reason}{!uncertain&&details.info.hint}</span>}
            {details && <TechnicalDetails feedback={details}/>}
            {row.code==="SHUTTING_DOWN"&&<span>服务在发送前停止，操作未执行。</span>}
            {uncertain && <Alert type="warning" showIcon message={row.evidence ? observations[row.evidence] : "请先核对，勿重复提交。"}
              description={row.resolved ? "已人工确认风险，原结果保留。" : row.evidence ? "当前数据可能由其他客户端修改，不能证明原操作结果。" :
                row.state === "partial" ? "请只处理确认失败或未执行的项目。" : undefined}/>}
            {row.needs_attention && <Space wrap>
              {uncertain && <Button disabled={!!busy} loading={busy === row.operation_id} onClick={() => void act(row, "verify")}>核对结果</Button>}
              {uncertain && row.review && <Button danger disabled={!!busy} onClick={() => void act(row, "resolve")}>确认已核对</Button>}
              {row.state === "succeeded" && <Button disabled={!!busy} onClick={() => void act(row, "received")}>已查看结果</Button>}
            </Space>}
          </Space></List.Item>;
        }}/>
      {!target&&<Space><Button disabled={!offset} onClick={() => setOffset(offset - 50)}>上一页</Button>
        <Button disabled={!page?.has_more} onClick={() => setOffset(offset + 50)}>下一页</Button></Space>}</>}
    </SideDrawer>
  </>;
}
