import type { Outcome,TaskState } from '../../../shared/contracts';

export function displayRaw(value:unknown):string {
 if(value===undefined||value===null)return '—';
 return typeof value==='object'?JSON.stringify(value):String(value);
}
export function integerValue(value:unknown):bigint|undefined {
 if(typeof value==='number')return Number.isSafeInteger(value)?BigInt(value):undefined;
 if(typeof value==='string'&&/^-?\d+$/.test(value))return BigInt(value);
 if(value&&typeof value==='object'&&Object.keys(value).length===1){
  const record=value as Record<string,unknown>;
  for(const key of ['$numberInt','$numberLong','$numberDouble','$numberDecimal']){
   const text=record[key];
   if(typeof text!=='string')continue;
   if(/^-?\d+(?:\.0+)?$/.test(text))return BigInt(text.split('.')[0]);
   if((key==='$numberDouble'||key==='$numberDecimal')&&/^-?\d+(?:\.\d+)?[eE][+-]?\d+$/.test(text)){
    const [mantissa,exponent]=text.toLowerCase().split('e');
    const fraction=mantissa.split('.')[1]??'',shift=Number(exponent)-fraction.length;
    if(Math.abs(shift)>1000)return undefined;
    const digits=BigInt(mantissa.replace('.',''));
    if(shift>=0)return digits*10n**BigInt(shift);
    const divisor=10n**BigInt(-shift);
    return digits%divisor===0n?digits/divisor:undefined;
   }
  }
 }
 return undefined;
}
export function formatFileSize(value:unknown):{text:string;exact?:string} {
 const bytes=integerValue(value);
 if(bytes===undefined||bytes<0n)return {text:displayRaw(value)};
 const exact=bytes.toString()+' 字节';
 if(bytes>BigInt(Number.MAX_SAFE_INTEGER))return {text:bytes.toString()+' B',exact};
 let size=Number(bytes),unit=0;
 const units=['B','KiB','MiB','GiB','TiB','PiB'];
 while(size>=1024&&unit<units.length-1){size/=1024;unit++;}
 return {text:new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2}).format(size)+' '+units[unit],exact};
}
export function formatDateValue(value:unknown,timeZone?:string):string {
 let candidate=value;
 if(value&&typeof value==='object'&&!(value instanceof Date)){
  if(Object.keys(value).length!==1||!('$date' in value))return displayRaw(value);
  candidate=(value as {$date:unknown}).$date;
  if(candidate&&typeof candidate==='object'){
   const ms=integerValue(candidate);
   candidate=ms!==undefined&&ms>=-8640000000000000n&&ms<=8640000000000000n?Number(ms):undefined;
  }
 }
 const date=candidate instanceof Date?candidate:
  typeof candidate==='string'&&candidate.trim()?new Date(candidate):
  typeof candidate==='number'&&Number.isSafeInteger(candidate)?new Date(candidate):undefined;
 if(!date||Number.isNaN(date.getTime()))return displayRaw(value);
 return new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',timeZoneName:'short',timeZone}).format(date);
}
export function resolveDisplayName(id:unknown,names:ReadonlyMap<string,string>,recordedName?:unknown):string {
 if(typeof recordedName==='string'&&recordedName)return recordedName;
 const key=id===null||id===undefined?'':String(id);
 return names.get(key)||key||'—';
}
type StatusPresentation={label:string;color:string};
const statuses={
 queued:{label:'等待执行',color:'blue'},running:{label:'执行中',color:'blue'},
 cancelling:{label:'正在取消',color:'orange'},cancelled:{label:'已取消',color:'default'},
 timed_out:{label:'已超时',color:'red'},succeeded:{label:'已完成',color:'green'},
 failed:{label:'失败',color:'red'},partial:{label:'部分完成',color:'orange'},
 unknown:{label:'结果待核实',color:'orange'},needs_verification:{label:'待核验',color:'orange'},
 needs_recovery:{label:'待恢复',color:'red'},verified:{label:'已核验',color:'green'},
 pending:{label:'等待结果',color:'blue'},
} satisfies Record<TaskState|Outcome|'pending',StatusPresentation>;
export function statusPresentation(value:unknown):StatusPresentation {
 const state=typeof value==='string'?value:'';
 return Object.hasOwn(statuses,state)?statuses[state as keyof typeof statuses]:{label:displayRaw(value),color:'default'};
}
const actions:Record<string,string>={
 'member.create':'添加成员','member.update':'更新成员',
 'connection.create':'添加连接','connection.update':'更新连接','connection.delete':'删除连接','connection.reorder':'调整连接顺序',
 'grant.update':'更新连接授权','gridfs.upload':'上传文件','gridfs.delete':'删除文件',
 'group.create':'创建角色组','group.update':'更新角色组','group.delete':'删除角色组','group.members':'更新角色组成员','group.create_user':'创建组内用户','group.adopt':'接管用途分组',
 'context.next':'读取下一批','context.close':'关闭上下文','context.close_cursor':'关闭游标',
 'file.delete':'清理受管文件','transaction.start':'开启事务','transaction.end':'结束事务',
 'context.commit':'提交事务','context.abort':'回滚事务',
};
export function auditActionLabel(value:unknown):string {
 const action=typeof value==='string'?value:'';
 if(Object.hasOwn(actions,action))return actions[action];
 if(action.startsWith('tool.'))return '运行 '+action.slice(5);
 if(/^[A-Za-z][A-Za-z0-9]*$/.test(action))return '执行命令';
 return displayRaw(value);
}
