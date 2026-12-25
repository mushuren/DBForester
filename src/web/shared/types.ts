import type {Connection} from '../../../src/shared/api-model';
export * from '../../../src/shared/api-model';
export interface Workspace {
  collectionType?: string;
  intent?: import('../features/resources/treeModel').ResourceIntent;
  explicitSelection?: boolean;
  accessEpoch?: number;
  openResources?:()=>void;
  selectTarget:(target:{database:string;collection:string})=>void;
  connection:Connection;database:string;collection:string;refresh:()=>void;selectDatabase:(name:string)=>void;selectCollection:(name:string)=>void;navigate:(page:string)=>void}
