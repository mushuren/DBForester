import type {User} from '../../shared/types';
import type {setupPayload} from './setupLink';

export type SetupRequest = ReturnType<typeof setupPayload>;
export type SetupSession = {user: User; csrf_token: string};
type Services = {
  create: (values: SetupRequest) => Promise<unknown>;
  status: () => Promise<{initialized: boolean}>;
  me: () => Promise<SetupSession>;
};
export type SetupResult =
  | {state:'signed-in'; session:SetupSession}
  | {state:'login'|'not-created'|'unknown'|'session-unknown'};

function statusOf(error:unknown) {
  return (error as {status?:number}|null)?.status;
}

// Only the explicit form submission carries a password. A retry of the
// verification path has no payload and can only issue read requests.
export async function checkSetup(services:Services, values?:SetupRequest):Promise<SetupResult>{
  let created=false;
  if(values){
    try {
      await services.create(values);
      created=true;
    }catch(error){
      const code=statusOf(error);
      if(code===403)throw new Error('首次设置链接无效或已过期，请使用当前实例的首次设置链接。');
      if(code&&code>=400&&code<500&&code!==409&&code!==408)throw error;
    }
  }
  if(!created){
    try{
      const response=await services.status();
      if(response?.initialized===false)return {state:'not-created'};
      if(response?.initialized!==true)return {state:'unknown'};
    }catch{return {state:'unknown'};}
  }
  try{
    const session=await services.me();
    if(!session?.user?.id||!session.csrf_token)return {state:'session-unknown'};
    return {state:'signed-in',session};
  }catch(error){
    return {state:statusOf(error)===401?'login':'session-unknown'};
  }
}
