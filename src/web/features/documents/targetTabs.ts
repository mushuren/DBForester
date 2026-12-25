import { sameTarget, type Target } from '../../../shared/document-query';

export interface Tab extends Target { id:string; obsolete?:boolean; kind?:string }
export interface Tabs { list:Tab[]; selected:string }

// Clicking an existing namespace prefers the active tab. Obsolete bindings remain accessible
// through their own tab buttons but can never be picked by name.
export function reusableTab(tabs:Tabs, target:Target) {
  const matches=(tab:Tab)=>!tab.obsolete&&sameTarget(tab,target);
  return tabs.list.find(tab=>tab.id===tabs.selected&&matches(tab)) ?? tabs.list.find(matches);
}

export function markObsolete(tabs:Tabs|null, tab:Tab) {
  if(!tabs||!tabs.list.some(item=>item.id===tab.id&&sameTarget(item,tab)&&!item.obsolete))return tabs;
  return {...tabs,list:tabs.list.map(item=>item.id===tab.id?{...item,obsolete:true}:item)};
}
