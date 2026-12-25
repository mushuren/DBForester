import { Tag } from 'antd';
import { statusPresentation } from './presentation';
export function StatusTag({state}:{state:unknown}){
 const status=statusPresentation(state);
 return <Tag color={status.color} data-state={typeof state==='string'?state:undefined} style={{whiteSpace:'nowrap'}}>{status.label}</Tag>;
}
