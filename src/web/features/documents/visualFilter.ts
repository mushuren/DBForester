import { Decimal128 } from 'bson';
import { checkValues, object, parseField, type Doc } from '../../../shared/document-query';

export const types=['String','Int32','Int64','Double','Decimal128','Boolean','ObjectId','Date','Null'] as const;
export type ValueType=typeof types[number];
export const comparisons={
  eq:'等于',ne:'不等于',gt:'大于',gte:'大于或等于',lt:'小于',lte:'小于或等于',
  in:'属于指定值',nin:'不属于指定值',exists:'字段存在',missing:'字段不存在',
};
export type Operator=keyof typeof comparisons;
export interface Scalar { type:ValueType; text?:string }
export interface Condition { field:string; op:Operator; values:Scalar[] }
export interface ConditionGroup { join:'and'|'or'; rows:(Condition|ConditionGroup)[] }
export const emptyGroup=():ConditionGroup=>({join:'and',rows:[]});
export const emptyCondition=():Condition=>({field:'',op:'eq',values:[{type:'String'}]});
export const multiple=(op:Operator)=>op==='in'||op==='nin';
export const noValue=(op:Operator)=>op==='exists'||op==='missing';
export const compatible=(op:Operator,type:ValueType)=>noValue(op)||multiple(op)||op==='eq'||op==='ne'||(type!=='Null'&&type!=='Boolean');
export const conditionCount=(group:ConditionGroup):number=>group.rows.reduce((n,item)=>n+('rows' in item?conditionCount(item):1),0);

export class ConditionError extends Error {
  constructor(readonly location:string,message:string) {super(message);}
}
function invalid(location:string,reason:string):never {throw new ConditionError(location,reason);}
const numberSyntax=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const integer=/^-?(?:0|[1-9]\d*)$/;
function scalar({type,text}:Scalar,location:string):unknown {
  if(type==='Null')return null;
  if(text===undefined)invalid(location,'请填写条件值，空字符串需要明确选择。');
  switch(type){
    case 'String':return text;
    case 'Boolean':
      if(text!=='true'&&text!=='false')invalid(location,'请选择是或否。');
      return text==='true';
    case 'Int32':
    case 'Int64':{
      if(text.length>20||!integer.test(text))invalid(location,'请输入有效的 '+type+' 整数。');
      const bits=type==='Int32'?32:64;
      const n=BigInt(text);
      if(BigInt.asIntN(bits,n)!==n)invalid(location,'整数超出 '+type+' 范围。');
      return type==='Int32'?{$numberInt:text}:{$numberLong:text};
    }
    case 'Double':
      if(!numberSyntax.test(text)||!Number.isFinite(Number(text))||
         Number(text)===0&&/[1-9]/.test(text.split(/e/i)[0]))invalid(location,'请输入有效的有限 Double 数值。');
      return {$numberDouble:text};
    case 'Decimal128':
      try {
        if(!numberSyntax.test(text))throw new Error();
        Decimal128.fromString(text);
      }catch{invalid(location,'请输入可精确表示的 Decimal128 数值。');}
      return {$numberDecimal:text};
    case 'Date':
      if(!/^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/.test(text))invalid(location,'请输入包含时区的日期时间，例如 2024-02-29T00:00:00Z。');
      try{return parseField('{v:ISODate('+JSON.stringify(text)+')}','日期').v;}
      catch{invalid(location,'日期、时间或时区无效。');}
    case 'ObjectId':
      if(!/^[a-f\d]{24}$/i.test(text))invalid(location,'ObjectId 需要 24 位十六进制字符。');
      return {$oid:text.toLowerCase()};
    default:invalid(location,'此类型请使用 JSON 编辑。');
  }
}

function encodeCondition(item:Condition,path:string) {
  const {field,op,values}=item;
  if(!field.trim()||field.includes('\0')||field.split('.').some(part=>!part||part.startsWith('$')))
    invalid(path+'-field','请输入有效的字段路径。');
  if(!Object.hasOwn(comparisons,op))invalid(path+'-op','请选择比较方式。');
  if(noValue(op))return {[field]:{$exists:op==='exists'}};
  if(!values.length||!multiple(op)&&values.length!==1)invalid(path+'-0','请核对条件值的数量。');
  const items=values.map((value,index)=>{
    if(!compatible(op,value.type))invalid(path+'-'+index,'当前类型不支持该比较方式。');
    return scalar(value,path+'-'+index);
  });
  return {[field]:{['$'+op]:multiple(op)?items:items[0]}};
}

export function buildFilter(root:ConditionGroup):Doc {
  function group(input:ConditionGroup,prefix=''):Doc {
    if(input.join!=='and'&&input.join!=='or')invalid(prefix,'条件组合无效。');
    if(!input.rows.length){
      if(prefix)invalid(prefix+'group','请填写条件组或移除该组。');
      return {};
    }
    const clauses=input.rows.map((item,index)=>{
      const path=prefix+index;
      if(!('rows' in item))return encodeCondition(item,path);
      if(prefix)invalid(path,'仅支持嵌套一层条件组。');
      return group(item,path+'-');
    });
    return clauses.length===1?clauses[0]:{['$'+input.join]:clauses};
  }
  const filter=group(root);
  checkValues(filter);
  return filter;
}

function unsupported(reason:string):never {
  throw new Error(reason+'，已保留原始查询。');
}
const wrappers:Record<string,ValueType>={$oid:'ObjectId',$numberInt:'Int32',$numberLong:'Int64',
  $numberDecimal:'Decimal128',$numberDouble:'Double'};
function readScalar(value:unknown):Scalar {
  if(value===null)return {type:'Null'};
  if(typeof value==='string')return {type:'String',text:value};
  if(typeof value==='boolean')return {type:'Boolean',text:String(value)};
  if(typeof value==='number'&&Number.isFinite(value)){
    if(!Number.isInteger(value))return {type:'Double',text:String(value)};
    if(Number.isSafeInteger(value))return {type:value>=-2147483648&&value<=2147483647?'Int32':'Int64',text:String(value)};
  }
  if(object(value)&&Object.keys(value).length===1){
    const [key]=Object.keys(value),raw=value[key];
    if(Object.hasOwn(wrappers,key)&&typeof raw==='string')return {type:wrappers[key],text:raw};
    if(key==='$date'){
      if(typeof raw==='string')return {type:'Date',text:raw};
      if(object(raw)&&Object.keys(raw).length===1&&typeof raw.$numberLong==='string'&&integer.test(raw.$numberLong)){
        const date=new Date(Number(raw.$numberLong));
        if(Number.isFinite(+date))return {type:'Date',text:date.toISOString()};
      }
    }
  }
  return unsupported('此 BSON 类型、对象或数组不能转换为简单条件');
}

function readField(field:string,value:unknown):Condition[] {
  if(field.startsWith('$'))unsupported('可视化筛选不支持该逻辑表达式');
  if(!object(value)||Object.keys(value).length===1&&(Object.hasOwn(wrappers,Object.keys(value)[0])||Object.hasOwn(value,'$date')))
    return [{field,op:'eq',values:[readScalar(value)]}];
  if(!Object.keys(value).length)unsupported('空对象匹配请使用 JSON');
  return Object.entries(value).map(([key,item]):Condition=>{
    if(key==='$exists'&&typeof item==='boolean')return {field,op:item?'exists':'missing',values:[]};
    const op=key.slice(1) as Operator;
    if(!key.startsWith('$')||!Object.hasOwn(comparisons,op)||noValue(op))
      unsupported('可视化筛选不支持此字段表达式');
    if(multiple(op)){
      if(!Array.isArray(item)||!item.length||item.length>100)unsupported('请在 JSON 中编辑空列表或超过 100 项的列表');
      return {field,op,values:item.map(readScalar)};
    }
    return {field,op,values:[readScalar(item)]};
  });
}

// Keep the original source text until the first edit. Reject the whole conversion
// when even one subexpression cannot be represented by the form.
export function readFilter(filter:Doc):ConditionGroup {
  function parse(source:Doc,depth:number):ConditionGroup {
    if(depth>1)unsupported('可视化筛选只支持一层嵌套条件组');
    const keys=Object.keys(source);
    if(keys.length===1&&(keys[0]==='$and'||keys[0]==='$or')){
      const key=keys[0],list=source[key];
      if(!Array.isArray(list)||!list.length)unsupported('逻辑条件不能为空');
      return {join:key==='$and'?'and':'or',rows:list.map((part):Condition|ConditionGroup=>{
        if(!object(part)||!Object.keys(part).length)unsupported('逻辑条件必须是非空对象');
        const fields=Object.keys(part);
        if(fields.length===1&&!fields[0].startsWith('$')){
          const clauses=readField(fields[0],part[fields[0]]);
          if(clauses.length===1)return clauses[0];
        }
        return parse(part,depth+1);
      })};
    }
    return {join:'and',rows:keys.flatMap(field=>readField(field,source[field]))};
  }
  const result=parse(filter,0);
  if(conditionCount(result)>100)unsupported('超过 100 个条件时请使用 JSON');
  try{buildFilter(result);}catch(e){unsupported((e as Error).message);}
  return result;
}
