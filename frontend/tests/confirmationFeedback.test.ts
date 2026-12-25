import assert from 'node:assert/strict';
import test from 'node:test';
import { feedback } from '../../src/web/shared/ui/confirmationFeedback.ts';
test('confirmation feedback distinguishes partial input, IME, case, spaces and Unicode',()=>{
  assert.equal(feedback('office','office',true).kind,'progress');
  assert.match(feedback('office','Of').message,/第 1 位大小写/);
  assert.match(feedback('office','office ').message,/末尾/);
  assert.match(feedback('库🌿甲','库🌿').message,/2 \/ 3/);
  assert.match(feedback('库🌿甲','库🌿乙').message,/第 3 位/);
  assert.equal(feedback('项目资料','项目资料').kind,'ok');
});
