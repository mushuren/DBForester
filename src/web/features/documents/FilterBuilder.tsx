import { AutoComplete, Button, Input, Popover, Select, Tooltip } from 'antd';
import { CalendarOutlined, CloseOutlined, CodeOutlined, PlusOutlined } from '@ant-design/icons';
import { useEffect, useRef } from 'react';
import { comparisons, compatible, emptyCondition, multiple, noValue, types, type Condition, type ConditionGroup,
  type ConditionError, type Operator, type Scalar, type ValueType } from './visualFilter';
import './visualFilter.css';

interface Props {
  group:ConditionGroup;
  change:(group:ConditionGroup)=>void;
  hints?:Map<string,Set<string>>;
  problem?:ConditionError;
  onInspect:()=>void;
}

const labels:Record<ValueType,string>={String:'字符串',Int32:'Int32',Int64:'Int64',Double:'Double',
  Decimal128:'Decimal128',Boolean:'Boolean',ObjectId:'ObjectId',Date:'Date',Null:'Null'};
const logic=[{value:'and',label:'全部满足 AND'},{value:'or',label:'任一满足 OR'}];
const ops=Object.entries(comparisons).map(([value,label])=>({value:value as Operator,label}));
const fieldMatch=(value:string,option?:{value:string})=>!!option?.value.toLowerCase().includes(value.toLowerCase());

function ValueInput({input,invalid,onChange}:{input:Scalar;invalid:boolean;onChange:(value:Scalar)=>void}) {
  const {type,text}=input;
  const status=invalid?'error':undefined;
  if(type==='Null')return <span className="vf-message">null</span>;
  if(type==='Boolean')return <Select className="vf-input" aria-label="布尔值" placeholder="选择是或否" value={text} status={status}
    options={[{value:'true',label:'是 · true'},{value:'false',label:'否 · false'}]} onChange={next=>onChange({type,text:next})}/>;
  if(type==='String')return <div className="vf-input vf-string">
    <Input.TextArea aria-label="条件值" value={text??''} autoSize={{minRows:1,maxRows:3}} status={status}
      placeholder={text===''?'空字符串':'输入值'} onChange={e=>onChange({type,text:e.target.value||undefined})}/>
    {!text&&<Button type={text===''?'primary':'text'} size="small" aria-pressed={text===''} aria-label="空字符串"
      onClick={()=>onChange({type,text:text===''?undefined:''})}>空字符串</Button>}
  </div>;
  return <Input className="vf-input" aria-label="条件值" status={status} value={text??''}
    placeholder={type==='Date'?'2024-02-29T00:00:00Z':type==='ObjectId'?'24 位十六进制':type.startsWith('Int')?'精确整数':'输入数值'}
    onChange={e=>onChange({type,text:e.target.value})}
    suffix={type==='Date'?<Popover trigger="click" title="选择日期和时间 (UTC)"
      content={<input type="datetime-local" step="0.001" aria-label="日期时间 UTC"
        onChange={e=>{if(e.target.value)onChange({type,text:e.target.value+'Z'});}}/>}>
      <Button type="text" size="small" aria-label="选择 UTC 日期" icon={<CalendarOutlined/>}/>
    </Popover>:undefined}/>;
}

export function FilterBuilder({group,change,hints,problem,onInspect}:Props) {
  const container=useRef<HTMLDivElement>(null);
  const toFocus=useRef<string>();
  const options=Array.from(hints??[],([value,kinds])=>({value,label:
    <div className="vf-option"><span>{value}</span><small>{[...kinds].join(' / ')}</small></div>}));
  useEffect(()=>{
    const path=problem?.location??toFocus.current;
    if(!path)return;
    toFocus.current=undefined;
    const item=container.current?.querySelector<HTMLElement>('[data-condition="'+path+'"]');
    item?.scrollIntoView({block:'nearest'});
    const input=item?.querySelector<HTMLElement>('.vf-input input,.vf-input textarea,input.vf-input') ??
      item?.querySelector<HTMLElement>('input,textarea,button');
    input?.focus({preventScroll:true});
  },[problem,group]);

  function row(item:Condition,path:string,update:(item:Condition)=>void,remove:()=>void,placeholder:boolean){
    const list=multiple(item.op),selected=item.values[0]?.type;
    const hint=hints?.get(item.field);
    const invalid=problem?.location;
    const opOptions=ops.map(opt=>({...opt,disabled:item.values.length>1&&!multiple(opt.value)||
      !!selected&&!compatible(opt.value,selected)}));
    const setOperator=(op:Operator)=>{
      const values=noValue(op)?[]:!item.values.length?[{type:'String' as const}]:multiple(op)?item.values:item.values.slice(0,1);
      update({...item,op,values});
    };
    return <div className="vf-row" key={path}>
      <div className="vf-field" data-condition={path+'-field'}>
        <AutoComplete aria-label="查询字段" value={item.field} options={options} filterOption={fieldMatch} popupMatchSelectWidth={300}
          defaultActiveFirstOption={false} onInputKeyDown={event=>{
            // Native search inputs clear their text when Escape dismisses suggestions.
            if(event.key==='Escape'&&!event.nativeEvent.isComposing)event.preventDefault();
          }} status={invalid===path+'-field'?'error':undefined} placeholder="输入或选择字段" onChange={field=>update({...item,field})}/>
        {hint&&hint.size>1&&<small>多种类型，请核对</small>}
      </div>
      <div data-condition={path+'-op'} className="vf-op">
        <Select aria-label="比较方式" value={item.op} options={opOptions} popupMatchSelectWidth={175} onChange={setOperator}/>
      </div>
      <div className="vf-values">
        {noValue(item.op)?<div className="vf-message">无需填写值</div>:<>
          {item.values.map((value,i)=>{
            const id=path+'-'+i;
            const replace=(next:Scalar)=>update({...item,values:item.values.map((v,n)=>n===i?next:v)});
            return <div key={id} className="vf-value" data-condition={id}>
              <Select aria-label="值类型" value={value.type} options={types.map(type=>({value:type,
                label:labels[type],disabled:!compatible(item.op,type)}))} popupMatchSelectWidth={132}
                onChange={type=>replace({type,text:type==='Null'||type==='Boolean'||value.type==='Boolean'||value.text===''?undefined:value.text})}/>
              <ValueInput input={value} invalid={invalid===id} onChange={replace}/>
              {list&&<Button type="text" aria-label="移除值" icon={<CloseOutlined/>} disabled={item.values.length===1}
                onClick={()=>update({...item,values:item.values.filter((_,n)=>n!==i)})}/>}
            </div>;
          })}
          {list&&<Button type="link" size="small" icon={<PlusOutlined/>} onClick={()=>{
            toFocus.current=path+'-'+item.values.length;
            update({...item,values:[...item.values,{type:item.values.at(-1)?.type??'String'}]});
          }}>添加值</Button>}
          {item.values.length>1&&<small>切换至单值比较前请先移除多余值</small>}
          {item.op==='eq'&&selected==='Null'&&<small>包含字段缺失的文档</small>}
        </>}
      </div>
      <Button type="text" aria-label="移除条件" disabled={placeholder} icon={<CloseOutlined/>} onClick={remove}/>
    </div>;
  }

  function render(input:ConditionGroup,update:(g:ConditionGroup)=>void,prefix='',remove?:()=>void) {
    const {rows,join}=input;
    const shown=rows.length?rows:[emptyCondition()];
    return <div className={prefix?'vf-group':'vf-main'}>
      <div className="vf-controls" data-condition={prefix+'group'}>
        <Select aria-label={prefix?'组内条件关系':'条件关系'} size="small" value={join} options={logic}
          onChange={next=>update({...input,join:next})}/>
        <Button type="text" size="small" icon={<PlusOutlined/>} aria-label={prefix?'添加组内条件':'添加条件'}
          onClick={()=>{toFocus.current=prefix+rows.length+'-field';update({...input,rows:[...rows,emptyCondition()]});}}>
          添加条件</Button>
        {!prefix&&<Button type="text" size="small" aria-label="添加条件组" icon={<PlusOutlined/>}
          onClick={()=>{toFocus.current=rows.length+'-0-field';update({...input,rows:[...rows,{join:'or',rows:[emptyCondition()]}]});}}>
          添加条件组</Button>}
        {prefix?<Button type="text" size="small" aria-label="移除条件组" onClick={remove}>移除组</Button>:
          <Tooltip title="查看本次条件、目标和选项生成的查询语句">
            <Button className="vf-inspect" type="link" size="small" icon={<CodeOutlined/>} onClick={onInspect}>查看原生查询</Button>
          </Tooltip>}
      </div>
      {shown.map((child,index)=>{
        const path=prefix+index;
        const replace=(next:Condition|ConditionGroup)=>update({...input,rows:shown.map((v,n)=>n===index?next:v)});
        const drop=()=>update({...input,rows:rows.filter((_,n)=>index!==n)});
        return 'rows' in child?<div key={path}>{render(child,replace,path+'-',drop)}</div>:
          row(child,path,replace,drop,!rows.length);
      })}
    </div>;
  }

  return <div className="visual-filter" role="group" aria-label="可视化筛选" ref={container}>
    {render(group,change)}
    {problem&&<div role="alert" className="vf-error">{problem.message}</div>}
  </div>;
}
