import assert from 'node:assert/strict';
import test from 'node:test';
import { gridPage } from '../../src/web/features/gridfs/gridPage.ts';

test('BUG-020 GridFS honors server has_more at batch boundaries and falls back when the last file disappears',()=>{
  for(const total of [0,99,100,101,200]){
    const pages:number[]=[];
    let offset=0;
    do {
      const count=Math.max(0,Math.min(100,total-offset));
      const page=gridPage(offset,{offset,limit:100,has_more:total>offset+count,files:Array(count)},true);
      assert.equal(page.offset,offset);
      pages.push(...Array.from({length:count},(_,i)=>offset+i));
      if(page.next===undefined)break;
      assert.equal(page.next,offset+100);
      offset=page.next;
    } while(offset<300);
    assert.equal(offset,total>100?100:0);
    assert.deepEqual(pages,Array.from({length:total},(_,i)=>i));
  }
  const empty={offset:100,limit:100,has_more:false,files:[]};
  assert.equal(gridPage(100,empty,true).offset,0);
  assert.equal(gridPage(100,empty,false).offset,100);
  assert.equal(gridPage(100,{...empty,offset:0},true).offset,100);
  assert.equal(gridPage(0,{...empty,offset:0,files:Array(100)},true).next,undefined);
  assert.equal(gridPage(0,{...empty,offset:0,files:Array(100),has_more:true},false).next,undefined);
  assert.equal(gridPage(0,undefined,false).next,undefined);
});
