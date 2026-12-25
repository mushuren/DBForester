export function pretty(value: unknown) { return JSON.stringify(value, null, 2) ?? ''; }
function assertSafeNumbers(value: unknown): void {
 if (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))) {
  throw new Error('整数超出 JavaScript 安全范围，请使用 Extended JSON，例如 {"$numberLong":"9223372036854775807"}，避免精度损失。');
 }
 if (Array.isArray(value)) value.forEach(assertSafeNumbers);
 else if (value && typeof value === 'object') Object.values(value).forEach(assertSafeNumbers);
}
// Scan object keys while the source still retains duplicate members. Native JSON.parse
// remains responsible for strict grammar, string escapes and the values themselves.
function assertUniqueKeys(text: string, label: string) {
  type Frame = {path:string; keys?:Set<string>; key:string; index:number};
  const stack:Frame[] = [];
  const part = (frame: Frame) => frame.keys ? '['+JSON.stringify(frame.key)+']' : '['+frame.index+']';
  for (let i=0; i<text.length; i++) {
    const c=text[i], parent=stack.at(-1);
    if (c === '"') {
      const start=i;
      while (++i<text.length && text[i]!=='"') if (text[i]==='\\') i++;
      if (!parent?.keys) continue;
      let next=i+1;
      while(next<text.length && /[ \t\r\n]/.test(text[next])) next++;
      if (text[next]!==':') continue;
      let key:string;
      try { key=JSON.parse(text.slice(start,i+1)); }
      catch { return; } // Let JSON.parse report malformed source.
      parent.key=key;
      if (parent.keys.has(key)) {
        const lines=text.slice(0,start).split(/\r\n?|\n/);
        throw new Error(label+' 第 '+lines.length+' 行，第 '+(lines.at(-1)!.length+1)+' 列字段重复 '+parent.path+part(parent));
      }
      parent.keys.add(key);
    } else if (c==='{' || c==='[') {
      if (stack.length>=110) throw new Error(label+' 嵌套过深');
      stack.push({path:parent?parent.path+part(parent):'$',keys:c==='{'?new Set():undefined,key:'',index:0});
    } else if (c==='}' || c===']') stack.pop();
    else if (c===',' && parent && !parent.keys) parent.index++;
  }
}
export function parseJson<T = Record<string, unknown>>(value: string, label = 'JSON'): T {
 assertUniqueKeys(value,label);
 let parsed: T;
 try { parsed = JSON.parse(value) as T; } catch (e) {
   // V8 may include document fragments in its message. Only keep a verified offset.
   const offset=e instanceof SyntaxError ? Number(e.message.match(/at position (\d+)(?: \(line \d+ column \d+\))?$/)?.[1]) : NaN;
   const lines=offset>=0 && offset<=value.length ? value.slice(0,offset).split(/\r\n?|\n/) : undefined;
   const point=lines ? '第 '+lines.length+' 行，第 '+(lines.at(-1)!.length+1)+' 列，' : '';
   throw new Error(label + ' 格式无效，'+point+'请检查编辑器中的语法。');
 }
 assertSafeNumbers(parsed); return parsed;
}
export function rowsFrom(result: unknown): Record<string, unknown>[] {
 const r = result as Record<string, unknown> | null;
 if (Array.isArray(result)) return result as Record<string, unknown>[];
 if (Array.isArray(r?.documents)) return r.documents as Record<string, unknown>[];
 const cursor = r?.cursor as Record<string, unknown> | undefined;
 if (Array.isArray(cursor?.firstBatch)) return cursor.firstBatch as Record<string, unknown>[];
 if (Array.isArray(cursor?.nextBatch)) return cursor.nextBatch as Record<string, unknown>[];
 return [];
}
export function redact(value: unknown): unknown {
 if(Array.isArray(value))return value.map(redact);
 if(value && typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,/^(pwd|password|uri|connectionString|secret|token)$/i.test(key)?'••••••':redact(item)]));
 return value;
}
export function hasPlaceholder(value: unknown): boolean {
 if(typeof value==='string')return /__REQUIRED_[A-Za-z0-9_]+__|<[^>]+>/.test(value);
 if(Array.isArray(value))return value.some(hasPlaceholder);
 if(value&&typeof value==='object')return Object.entries(value).some(([key,item])=>hasPlaceholder(key)||hasPlaceholder(item));
 return false;
}

export function resultOutcome(value:unknown):string|undefined {
 if(!value||typeof value!=='object')return undefined;
 const r=value as Record<string,unknown>;
 const direct=r.outcome;
 const nested=r.result&&typeof r.result==='object'?(r.result as Record<string,unknown>).outcome:undefined;
 const outcome=typeof direct==='string'?direct:nested;
 return typeof outcome==='string'&&['pending','partial','unknown','succeeded','failed'].includes(outcome)?outcome:undefined;
}
export function scalarText(value:unknown):string {
 if(value&&typeof value==='object'){
  const r=value as Record<string,unknown>;
  for(const key of ['$numberInt','$numberLong','$numberDecimal','$numberDouble'])if(typeof r[key]==='string')return r[key];
  return pretty(value);
 }
 return value===null||value===undefined?'—':String(value);
}
export function operationErrorDetails(value:unknown):Record<string,unknown>|undefined {
 if(!value||typeof value!=='object')return undefined;
 const r=value as Record<string,unknown>;
 const details=(r.error as {details?:unknown}|undefined)?.details;
 return details&&typeof details==='object'&&!Array.isArray(details)?details as Record<string,unknown>:undefined;
}
export function writeErrorRows(value:unknown):Record<string,unknown>[] {
 if(!value||typeof value!=='object')return [];
 const r=operationErrorDetails(value)||value as Record<string,unknown>;
 if(Array.isArray(r.writeErrors))return r.writeErrors.filter((row):row is Record<string,unknown>=>!!row&&typeof row==='object'&&!Array.isArray(row));
 if(r.counts_scope!=='returned_cursor_items')return [];
 return rowsFrom(r).filter(row=>{
  const flag=scalarText(row.ok);
  return flag.trim()!=='' && Number(flag)===0;
 });
}
export function truncatedErrors(row:Record<string,unknown>,received:number) {
 const total=Number(scalarText(row.writeErrorsTotal));
 if(Number.isSafeInteger(total) && total>received)
  return {total,received,missing:total-received};
 if(row.writeErrorsTruncated===true) return {received};
}

export function writeConcernRows(value:unknown):Record<string,unknown>[] {
 if(!value||typeof value!=='object')return [];
 const r=operationErrorDetails(value)||value as Record<string,unknown>;
 const values=Array.isArray(r.writeConcernErrors)?r.writeConcernErrors:r.writeConcernError?[r.writeConcernError]:[];
 return values.filter((row):row is Record<string,unknown>=>!!row&&typeof row==='object'&&!Array.isArray(row));
}
export function mergeWriteErrors(previous:Record<string,unknown>[],current:Record<string,unknown>[]):Record<string,unknown>[] {
 const found=new Map<string,Record<string,unknown>>();
 for(const row of [...previous,...current]){const index=row.idx??row.index;found.set(index===undefined?pretty(row):scalarText(index),row);}
 return [...found.values()];
}

/** Explicit sessions survive the last page. An idle change stream still has_more. */
export function canReadCursor(value: unknown, id?: string, open?: boolean) {
  if (!id || open === false || !value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return row.has_more === true && Array.isArray(row.documents);
}
