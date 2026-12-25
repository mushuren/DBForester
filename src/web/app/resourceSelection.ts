export type ResourceSelection = { database: string; collection: string; initialized: boolean };
export const initialResourceSelection: ResourceSelection = { database: 'admin', collection: '', initialized: false };
type Action = {type:'target';database:string;collection:string} | { type: 'reset' | 'edit' } | { type: 'initialize'; names: string[] } | { type: 'database' | 'collection'; value: string };
export function resourceSelection(state: ResourceSelection, action: Action): ResourceSelection {
  switch (action.type) {
    case 'target':return {database:action.database,collection:action.collection,initialized:true};
    case 'reset': return initialResourceSelection;
    case 'edit': return state.initialized ? state : { ...state, initialized: true };
    case 'initialize':
      return state.initialized ? state : { ...state, initialized: true, database: action.names.includes('admin') ? 'admin' : action.names[0] ?? 'admin' };
    case 'database':
      return { ...state, initialized: true, database: action.value || state.database, collection: action.value && action.value !== state.database ? '' : state.collection };
    case 'collection': return { ...state, initialized: true, collection: action.value };
  }
}
