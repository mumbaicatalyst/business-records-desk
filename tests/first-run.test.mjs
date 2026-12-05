import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

process.env.DATA_DIR=mkdtempSync(join(tmpdir(),'brd-first-run-'));
const {api}=await import('../server.mjs');
const post=(path,body)=>api('POST','/api/'+path,body);

test('a fresh workspace needs its own business name before invoice review',async()=>{
  const state=await api('GET','/api/state');
  assert.equal(state.settings.business,'');
  assert.equal(state.clients.length,0);
  assert.equal(state.invoices.length,0);
  const client=await post('clients',{name:'Example Client'});
  const draft=await post('invoice-drafts',{client_id:client.id,date:'2026-11-21',due:'2026-11-28',currency:'INR',rate:'1',lines:[{description:'Service',amount:'100'}]});
  await assert.rejects(()=>post('invoice-review',{id:draft.id}),/business name/i);
  await post('settings',{business:'Example Business'});
  assert.ok((await post('invoice-review',{id:draft.id})).approval);
});
