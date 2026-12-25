import { allDatabases, cluster, database, type Rule, type Requirement } from './permissions.js';

export const groupInventory = (db: string): Rule => ({ minimum: 'admin', needs: [database('viewRole', db)] });
export function roleDeletionChecks(db: string): Requirement[] {
  return [cluster('viewUser'), database('viewRole', db), ...(db === 'admin' ? [] : [database('viewRole', 'admin')])];
}
export const allUsersRule:Rule={minimum:'admin',needs:[cluster('viewUser')]};

function asObject(value:unknown):Record<string,unknown>{
  return value && typeof value==='object' && !Array.isArray(value)?value as Record<string,unknown>:{};
}

export function userChange(action:'changePassword'|'changeCustomData',db:string,user:unknown):Requirement[]{
  const own = action==='changePassword'?'changeOwnPassword':'changeOwnCustomData';
  return [database(action,db),{...database(own,db),ownUser:typeof user==='string'?user:''}];
}

export function principalRule(db:string,command:Record<string,unknown>):Rule {
  const name=Object.keys(command)[0], needs:(Requirement|Requirement[])[]=[];
  const read=name==='usersInfo'||name==='rolesInfo';
  const rule:Rule={minimum:'admin',write:!read,primary:!read,needs};
  const need=(action:string,scope=db)=>needs.push(database(action,scope));
  if(read){
    const target=command[name];
    if(name==='usersInfo' && asObject(target).forAllDBs===true)return allUsersRule;
    if(target===1 || asObject(target).$numberInt==='1')need(name==='usersInfo'?'viewUser':'viewRole');
    else rule.uncertain='指定身份可能具有自查权限，执行时由 MongoDB 核验。';
    return rule;
  }
  if(name==='invalidateUserCache')return {...rule,needs:[cluster('invalidateUserCache')]};
  if(name==='dropUser'||name==='dropAllUsersFromDatabase')need('dropUser');
  if(name==='dropRole'||name==='dropAllRolesFromDatabase'){
    need('dropRole');
    needs.push(...roleDeletionChecks(db));
  }
  if(name==='createUser'||name==='createRole')need(name);
  if(name==='updateRole'||(name==='updateUser' && 'roles' in command))needs.push(allDatabases('revokeRole'));
  if(name==='updateUser'){
    if('pwd' in command || 'mechanisms' in command)needs.push(userChange('changePassword',db,command.updateUser));
    if('customData' in command)needs.push(userChange('changeCustomData',db,command.updateUser));
  }
  if('authenticationRestrictions' in command)need('setAuthenticationRestriction');
  const action=name.startsWith('revoke')?'revokeRole':'grantRole';
  if(Array.isArray(command.roles)){
    for(const role of command.roles){
      const source=asObject(role).db;
      need(action,typeof source==='string'?source:db);
    }
  }
  if(Array.isArray(command.privileges)){
    for(const item of command.privileges){
      const resource=asObject(asObject(item).resource);
      const target=resource.db;
      need(action,typeof target==='string'&&target?target:'admin');
    }
  }
  if(!needs.length)rule.uncertain='所需权限取决于具体变更。';
  return rule;
}
