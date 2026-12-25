import test from 'node:test';
import assert from 'node:assert/strict';
import {listQuery, timeFilter, nextPositions} from '../../src/web/shared/ui/listFilters';

test('UX-014 dates are local, exclusive at the end, and exact filters survive encoding',()=>{
 const now=new Date(2026,0,3,23,30);
 assert.deepEqual(timeFilter(''),{});
 assert.equal(timeFilter('7','','',now).from,String(new Date(2025,11,28).getTime()/1000));
 assert.equal(timeFilter('custom','2026-01-01T11:50','2026-01-02T12:00').to,String(new Date(2026,0,2,12).getTime()/1000));
 assert.throws(()=>timeFilter('custom','2026-01-01T10:00','2026-01-01T10:00'));
 assert.throws(()=>timeFilter('custom'));
 assert.deepEqual(Object.fromEntries(new URLSearchParams(listQuery({collection:'a+b & c', action:undefined, database:''}))),{collection:'a+b & c'});
 assert.deepEqual(nextPositions([''],'42:0','42:22'),['42:0','42:22']);
 assert.deepEqual(nextPositions(['42:0','42:22'],'42:0','42:2'),['42:0','42:22','42:2']);
});
