import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

process.env.DATA_DIR=mkdtempSync(join(tmpdir(),'brd-contract-'));
const {api}=await import('../server.mjs');
const call=(path,body)=>api('POST','/api/'+path,body);
await call('settings',{business:'Example Business'});
const state=()=>api('GET','/api/state');
const pdf=Buffer.from('%PDF-1.7\ncontract fixture').toString('base64');
const contract={
  schema_version:'1.0',signed_date:'2026-11-20',
  client:{name:'Example Tours Pvt Ltd',accounts_email:'billing@example.test'},
  milestones:[
    {billing_code:'EXA-WEB-OT-01',name:'Phase 1',amount_inr:60000,invoiced:true,invoice_number:'INV-2627-106'},
    {billing_code:'EXA-WEB-OT-02',name:'Phase 2',amount_inr:120000,due_trigger:'25% on Kickoff (₹30,000) / 75% on Go-Live (₹90,000)'}
  ]
};
test('proposal review is read-only, detects duplicate clients, and links a single editable draft per milestone',async()=>{
  const request={pdf,contract,title:'Website proposal',filename:'Proposal.pdf',signed:true};
  const review=await call('contracts/inspect',request);
  assert.deepEqual(review.matches,[]);
  assert.equal((await state()).contracts.length,0);
  const existing=await call('clients',{name:'Example Tours Private Limited',email:'office@example.test'});
  assert.deepEqual((await call('contracts/inspect',request)).matches,[existing.id]);
  await assert.rejects(call('contracts/import',{...request,client:review.details}),/already exists/);
  const saved=await call('contracts/import',{...request,client:review.details,client_id:existing.id});
  assert.equal((await call('contracts/import',{...request,client_id:existing.id})).duplicate,true);
  const snapshot=await state();
  assert.equal(snapshot.clients.length,1);
  assert.equal(snapshot.clients[0].email,'office@example.test');
  assert.equal(snapshot.contracts[0].document_id,snapshot.documents[0].id);
  assert.deepEqual(snapshot.contracts[0].plans.map(p=>p.amount),[6000000,3000000,9000000]);
  assert.equal(snapshot.invoices.length,0);
  const draft={contract_id:saved.id,plan_key:'EXA-WEB-OT-02/1',client_id:existing.id,
    date:'2026-12-01',due:'2026-12-07',currency:'INR',lines:[{description:'Kickoff',amount:'30000'}]};
  const first=await call('invoice-drafts',draft);
  await assert.rejects(call('invoice-drafts',draft),/already has an invoice/);
  await assert.rejects(call('invoice-drafts',{...draft,plan_key:'EXA-WEB-OT-01'}),/unbilled milestone/);
  assert.equal((await state()).invoices.find(x=>x.id===first.id).number,null);
});
test('a proposal can create a confirmed customer and file the PDF together',async()=>{
  const saved=await call('contracts/import',{
    pdf:Buffer.from('%PDF-1.7\nsecond fixture').toString('base64'),title:'Discovery work',
    filename:'Discovery.pdf',client:{name:'New client',email:'accounts@example.test'}
  });
  const snapshot=await state();
  assert.equal(snapshot.clients.find(c=>c.id===saved.client_id).name,'New client');
  assert.equal(snapshot.contracts.find(c=>c.id===saved.id).signed,0);
});

test('HTML proposals extract visible text and are served as inert source',async()=>{
  const html='<html><head><style>PRIVATE_CSS</style></head><body><p>Prepared for: HTML Client</p><script>PRIVATE_SCRIPT</script></body></html>';
  const file={data:Buffer.from(html).toString('base64'),filename:'Proposal.html'};
  const review=await call('contracts/inspect',file);
  assert.equal(review.details.name,'HTML Client');
  assert.doesNotMatch(review.sourceText,/PRIVATE_/);
  const saved=await call('contracts/import',{...file,title:'HTML proposal',client:{name:'HTML Client'}});
  const {server}=await import('../server.mjs');
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const documentId=(await state()).contracts.find(c=>c.id===saved.id).document_id;
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/documents/'+documentId);
    assert.match(response.headers.get('content-type'),/^text\/plain/);
    assert.equal(await response.text(),html);
  }finally{await new Promise(resolve=>server.close(resolve));}
});
