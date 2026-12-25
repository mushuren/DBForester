import { useEffect, useMemo, useState } from "react";
import { commandRule } from "../../../shared/command-permissions";
import { blocked, collection, relatedTargets, type Decision } from "../../../shared/permissions";
import { listFrom } from "../api/api";
import type { CommandEntry, Connection } from "../types";
import { useRemote } from "./useRemote";
import { usePermissions } from "./usePermissions";

export function useDeployment(connection: Connection, database:string, node: string, text: string,
  fallback?:string, mode:'command'|'operation'='command',managed=false) {
  const catalog = useRemote<unknown>("/catalog");
  const entries = listFrom<CommandEntry>(catalog.data, "commands");
  const [target, setTarget] = useState(node);
  useEffect(() => {
    const timer = setTimeout(() => setTarget(node), 300);
    return () => clearTimeout(timer);
  }, [node]);

  const body=useMemo(()=>{
    const template=fallback?{[fallback]:1}:{};
    if(managed)return template;
    try{return JSON.parse(text);}catch{return template;}
  },[text,fallback,managed]);
  const resources=useMemo(()=>relatedTargets({database,collection:''},commandRule(database,body,mode)),[database,body,mode]);
  const access=usePermissions(target===node?connection:undefined,database,'',node,resources);
  const decision=useMemo(():Decision=>{
    if(!entries.length)return {state:'checking',reason:catalog.error || '正在读取命令目录…'};
    if(target!==node||access.loading)return {state:'checking',reason:'正在核实目标部署和访问权限…'};
    const readable=typeof body?.create==='string' ?
      access.check({needs:[collection('find',database,body.create)]}).state==='available':undefined;
    return access.check(commandRule(database,body,mode,access.context.deployment,entries,readable));
  },[entries,catalog.error,target,node,access,database,body,mode]);
  return {context:access.context,entries,decision,reason:blocked(decision),refreshing:catalog.refreshing||access.loading,
    retry:catalog.error?catalog.reload:access.refresh};
}
