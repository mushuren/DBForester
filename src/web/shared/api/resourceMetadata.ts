import { connectionPath, loginGeneration, pathPart } from './api';
import type { Collection, Connection } from '../types';

export interface CollectionListing {
  collections:Collection[];
  names_only?:boolean;
  has_more?:boolean;
  restricted?:boolean;
}

export function metadataScope(connection:Connection) {
  return JSON.stringify(['metadata',loginGeneration(),connection.id,
    connection.runtime_revision??connection.updated_at,connection.role,!!connection.read_only]);
}

export function collectionPath(id:string,database:string,search='') {
  const params=new URLSearchParams({names_only:'true'});
  if(search)params.set('search',search);
  return connectionPath(id)+'/databases/'+pathPart(database)+'/collections?'+params;
}
