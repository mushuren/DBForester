import { createContext } from 'react';
import { allDatabases, database, type Rule } from '../../../shared/permissions';
import { groupInventory, principalRule, roleDeletionChecks, userChange } from '../../../shared/principal-permissions';
import type { RoleRef } from '../../../shared/contracts';
import type { Connection } from '../../shared/types';
import { buildPrincipalPlan, type PrincipalAction, type PrincipalDraft, type PrincipalIdentity, type PrincipalRecord } from './principalModel';

export const PrincipalConnection=createContext<Connection|undefined>(undefined);
export function principalAccess(target:PrincipalIdentity, action?:PrincipalAction, command?:Record<string,unknown>): Rule {
  const users=target.kind==='users',db=target.database;
  // The editor loads and verifies the original, even for creation or deletion.
  const view=database(users?'viewUser':'viewRole',db);
  const rule:Rule={minimum:'admin',write:!!action,primary:!!action,needs:[view]};
  if(command){
    const write=principalRule(db,command);
    return {...write,needs:[view,...write.needs??[]]};
  }
  if(action==='create')rule.needs!.push(database(users?'createUser':'createRole',db));
  if(action==='delete')rule.needs!.push(database(users?'dropUser':'dropRole',db), ...(users ? [] : roleDeletionChecks(db)));
  if(action==='reset_password')rule.needs!.push(userChange('changePassword',db,target.name));
  if(action==='replace_roles'||action==='privileges'||(action==='attributes'&&!users))
    rule.needs!.push(allDatabases('revokeRole'));
  return rule;
}

export function draftAccess(draft:PrincipalDraft, before?:PrincipalRecord, command?:Record<string,unknown>) {
  if(!command){
    try {command=buildPrincipalPlan(draft,before).command;}
    catch { /* incomplete form fields are validated by the editor */ }
  }
  const rule=principalAccess(draft.target,draft.action,command);
  for (const db of new Set(draft.groups?.map(group => group.db))) rule.needs!.push(database('viewRole', db));
  return rule;
}

export function groupAccess(action: 'create' | 'members' | 'delete' | 'update', db: string, options: {
  users?: string[]; add?: RoleRef[]; remove?: RoleRef[]; command?: Record<string, unknown>;
} = {}): Rule {
  const needs: NonNullable<Rule['needs']> = [...groupInventory(db).needs!];
  if (action === 'create') {
    needs.push(database('createRole', db));
    if (options.command) needs.push(...principalRule(db, options.command).needs ?? []);
  }
  if (action === 'delete') needs.push(database('dropRole', db), ...roleDeletionChecks(db));
  if (action === 'members') {
    for (const authDb of new Set(options.users)) needs.push(database('viewUser', authDb));
    for (const roleDb of new Set(options.add?.map(r => r.db))) needs.push(database('grantRole', roleDb));
    for (const roleDb of new Set(options.remove?.map(r => r.db))) needs.push(database('revokeRole', roleDb));
    if (options.command) needs.push(...principalRule(db, options.command).needs ?? []);
  }
  return { minimum: 'admin', write: true, primary: action !== 'update', needs };
}
