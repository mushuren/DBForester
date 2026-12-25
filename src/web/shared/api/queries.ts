import { invalidateIndexes, listings } from './indexListings';
import { api, onReadInvalidation } from './api';
import { mutationAffects, ReadCache, isMetadataPath } from './readCache';
export const reads = new ReadCache((path,signal)=>api(path,{signal}));
onReadInvalidation((path,immediate,structure)=>{
  if (!path) { reads.clear(); invalidateIndexes(); listings.clear(); return; }
  const cid=path.match(/^\/connections\/([^/]+)/)?.[1];
  const authorization=path.startsWith('/members') || /^\/connections\/[^/]+(?:\/(?:grants|permissions|test))?$/.test(path);
  if(authorization || structure)invalidateIndexes(cid?decodeURIComponent(cid):undefined,structure?.database,structure?.collection);
  if(authorization)reads.invalidate(candidate=>isMetadataPath(candidate)&&mutationAffects(path,candidate),immediate,true);
  reads.invalidate(candidate=>(!authorization||!isMetadataPath(candidate))&&mutationAffects(path,candidate),immediate);
});
