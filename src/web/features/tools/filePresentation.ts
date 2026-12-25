import {fileCategories, type ManagedFile} from '../../../shared/managed-files';
import type {Connection} from '../../shared/types';
import {formatFileSize} from '../../shared/ui/presentation';

export const bytes=(n:number)=>formatFileSize(n).text;
export const fileTime=(seconds?:number)=>seconds?new Date(seconds*1000).toLocaleString('zh-CN',{hour12:false}):'未记录';
export const fileType=(file:ManagedFile)=>(file.kind==='copy'?'复制 · ':'')+fileCategories[file.purpose];
export function originLabel(file:ManagedFile){
  const o=file.origin;
  if(file.restricted)return '原来源受限';
  return [o?.name?'['+(o.environment?.name||'未标记')+'] '+o.name:'来源未记录',
    [o?.database,o?.collection].filter(Boolean).join('.')].filter(Boolean).join(' · ');
}
export function originNotice(file:ManagedFile,connection:Connection){
  if(file.restricted)return '原来源受限，请核对文件内容和当前目标。';
  if(!file.origin?.source_id||!connection.source_id)return '来源未记录，请核对文件内容和当前目标。';
  if(file.origin.source_id!==connection.source_id)return '来自其他数据来源，请核对原始来源和当前目标。';
  if(file.purpose==='upload')return '上传位置已记录，文件原始数据来源需自行核对。';
  return '';
}
export function fileLabel(file:ManagedFile) {
  return [file.name,originLabel(file),fileTime(file.generated_at),bytes(file.size),'#'+file.id.slice(0,8)].join(' · ');
}

export function referencedIds(input:string,options:Record<string,unknown>) {
  return [...new Set([input,options.manifest_file_id,options.query_file_id,options.fields_file_id,options.oplog_file_id]
    .filter((id):id is string=>typeof id==='string'&&!!id))];
}

export function verifyPair(archive?:ManagedFile,manifest?:ManagedFile) {
  if(!archive||!manifest||archive.id===manifest.id)throw new Error('归档和备份清单必须分别选择。');
  if(archive.origin?.paired&&manifest.origin?.paired&&archive.origin.job_id!==manifest.origin.job_id)
    throw new Error('归档和备份清单来自不同任务，请重新选择配套文件。');
  if(archive.purpose==='manifest'||manifest.purpose==='backup')
    throw new Error('请核对归档和备份清单的选择位置。');
}
