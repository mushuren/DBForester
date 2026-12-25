import { fromConditions, parseField, print, type Conditions, type Target } from '../../../shared/document-query';
import { buildFilter, readFilter, type ConditionGroup } from './visualFilter';

// A draft contains one filter, either the untouched source or the edited rows.
// Never fall back to the last valid filter while a row is incomplete.
export interface FilterDraft extends Omit<Conditions,'filter'> { filter:string|ConditionGroup }

export function visualForm(filter:FilterDraft['filter']) {
  return typeof filter==='string'?readFilter(parseField(filter,'筛选条件')):filter;
}
export function resolvedFilter(filter:FilterDraft['filter']) {
  return typeof filter==='string'?parseField(filter,'筛选条件'):buildFilter(filter);
}
export function filterText(filter:FilterDraft['filter']) {
  return typeof filter==='string'?filter:print(buildFilter(filter));
}
export function emptyFilter(filter:FilterDraft['filter']){
  return typeof filter==='string'?filter.replace(/\s/g,'')==='{}':filter.rows.length===0;
}
export function formQuery(target:Target,draft:FilterDraft) {
  return fromConditions(target,{...draft,filter:resolvedFilter(draft.filter)});
}

// Resolve lazily so typing a long JSON filter does not require a parse on every
// keystroke. Each revision has its own reader, with no fallback to an older one.
export function conditionReader(target:Target,draft:FilterDraft){
  let query:ReturnType<typeof formQuery>|undefined;
  return ()=>query??=formQuery(target,draft);
}
