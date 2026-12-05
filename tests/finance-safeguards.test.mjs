import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import vm from 'node:vm';
process.env.DATA_DIR=mkdtempSync(join(tmpdir(),'brd-safeguards-'));
const {api,server}=await import('../server.mjs');
const call=(path,body)=>api('POST','/api/'+path,body);
await call('settings',{business:'Example Business'});
const issue=async (id,pdfBase64)=>{
 const {approval}=await call('invoice-review',{id});
 return call('invoice-issue',{id,approval,pdfBase64});
};
test('invoice numbering survives a removed historical row and remains monotonic',async()=>{
 const c=await call('clients',{name:'Client'});const draft=()=>call('invoice-drafts',{client_id:c.id,date:'2026-11-01',due:'2026-11-15',currency:'INR',rate:'1',lines:[{description:'Service',amount:'100'}]});
 const a=await draft(),first=await issue(a.id);
 const db=new DatabaseSync(join(process.env.DATA_DIR,'accounts.sqlite'));db.prepare('DELETE FROM fx_evidence WHERE source_id=?').run(a.id);db.prepare('DELETE FROM invoice_history WHERE invoice_id=?').run(a.id);db.prepare('DELETE FROM invoices WHERE id=?').run(a.id);db.close();
 const b=await draft(),second=await issue(b.id);assert.notEqual(first.number,second.number);assert.match(second.number,/-002$/);
});
test('UPI links use only the outstanding balance and disappear after payment',async()=>{
 await call('settings',{upiId:'example@upi'});const c=await call('clients',{name:'Client'});
 const i=await call('invoice-drafts',{client_id:c.id,date:'2026-11-01',due:'2026-11-15',currency:'INR',rate:'1',lines:[{description:'Service',amount:'100'}]});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const url=`http://127.0.0.1:${server.address().port}/invoice/${i.id}`;
 try{let html=await (await fetch(url)).text();assert(!html.includes('upi://pay?'));await issue(i.id);await call('payments',{invoice_id:i.id,date:'2026-11-02',amount:'40',rate:'1'});html=await (await fetch(url)).text();assert.match(html,/&am=60\.00/);await call('payments',{invoice_id:i.id,date:'2026-11-03',amount:'60',rate:'1'});html=await (await fetch(url)).text();assert(!html.includes('upi://pay?'));}finally{await new Promise(resolve=>server.close(resolve));}
});
test('historical revenue follows journal dates and project operating costs exclude capital purchases',()=>{
 const source=readFileSync('app/app.mjs','utf8');const part=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
 const state={journal:[{account:'Consulting revenue',date:'2026-01-01',source:'old',amount:-10000},{account:'Consulting revenue',date:'2026-02-01',source:'reversal:old',amount:10000},{account:'Consulting revenue',date:'2026-02-01',source:'new',amount:-12000}],invoices:[{id:'old',client_id:'c',status:'superseded'},{id:'new',client_id:'c',status:'issued',project_id:'p',base:12000,total:12000,currency:'INR'}],payments:[],expenses:[{expenditure_type:'CAPEX',currency:'INR',allocations:[{project_id:'p',amount:5000,base:5000}]},{expenditure_type:'OPEX',currency:'INR',allocations:[{project_id:'p',amount:2000,base:2000}]}]};
 const context={state,from:'2026-01-01',to:'2026-01-31'};vm.createContext(context);vm.runInContext('const inRange=x=>x.date>=from&&x.date<=to;'+part('function journalRevenue(', 'function onboarding(')+part('function projectFinancials(', 'function projectDetail('),context);assert.equal(context.journalRevenue('c'),10000);const p=context.projectFinancials({id:'p',currency:'INR'});assert.equal(p.costs,2000);assert.equal(p.capex,5000);
});
test('a receipt already attached to an expense cannot be silently moved to an invoice',async()=>{
 const client=await call('clients',{name:'Evidence client'});
 const data='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aWQAAAAASUVORK5CYII=';
 const doc=await call('documents',{name:'receipt.png',mime:'image/png',data});
 const expense=await call('expenses',{vendor:'Evidence vendor',date:'2026-11-01',currency:'INR',amount:'10',category:'Other',document_id:doc.id,allocations:[{amount:'10'}]});
 const draft=await call('invoice-drafts',{client_id:client.id,date:'2026-11-01',due:'2026-11-15',currency:'INR',rate:'1',lines:[{description:'Service',amount:'10'}]});
 await assert.rejects(()=>call('link-document',{document_id:doc.id,target_type:'invoice',target_id:draft.id,role:'source'}),/already attached/);
 const state=await api('GET','/api/state');assert.equal(state.expenses.find(e=>e.id===expense.id).document_id,doc.id);
});

test('capitalisation preserves earlier journal and export classification',async()=>{
 const expense=await call('expenses',{vendor:'Reclassification fixture',date:'2026-07-10',currency:'INR',amount:'100',category:'Other',allocations:[{amount:'100'}]});
 const period={jurisdiction:'IN',from:'2026-07-01',to:'2026-07-31'};
 const before=await call('accountant-export',period);
 await call('assets',{expense_id:expense.id,asset_class:'computer',asset_name:'Fixture computer',acquired_on:'2026-07-10',put_to_use:'2026-08-01',reclassification_date:'2026-08-01'});
 const after=await call('accountant-export',period);
 assert.deepEqual(after.journal.filter(row=>row.source===expense.id),before.journal.filter(row=>row.source===expense.id));
 assert.equal(after.expenses.find(row=>row.id===expense.id).expenditure_type,'OPEX');
 const august=await call('accountant-export',{jurisdiction:'IN',from:'2026-08-01',to:'2026-08-31'});
 assert.deepEqual(august.journal.filter(row=>row.source==='capitalisation:'+expense.id).map(row=>[row.account,row.amount]),[['Expense:Other',-10000],['Assets:Fixed assets',10000]]);
});

test('number registry retains issued numbers when an invoice row is missing',async()=>{
 await call('settings',{invoicePrefix:'QZ',invoiceStartingNumber:17});
 const client=await call('clients',{name:'Number registry fixture'});
 const draft=await call('invoice-drafts',{client_id:client.id,date:'2027-05-01',due:'2027-05-15',currency:'INR',rate:'1',lines:[{description:'Service',amount:'20'}]});
 const result=await issue(draft.id);
 assert.equal(result.number,'QZ-2728-017');
 const db=new DatabaseSync(join(process.env.DATA_DIR,'accounts.sqlite'));
 assert.deepEqual({...db.prepare('SELECT number,invoice_id FROM invoice_number_registry WHERE number=?').get(result.number)},{number:result.number,invoice_id:draft.id});
 db.prepare('DELETE FROM fx_evidence WHERE source_id=?').run(draft.id);
 db.prepare('DELETE FROM invoice_history WHERE invoice_id=?').run(draft.id);
 db.prepare('DELETE FROM invoices WHERE id=?').run(draft.id);
 db.prepare('UPDATE invoice_fy_counters SET last_value=0 WHERE fy=?').run('2728');
 db.close();
 const next=await call('invoice-drafts',{client_id:client.id,date:'2027-05-02',due:'2027-05-16',currency:'INR',rate:'1',lines:[{description:'Next service',amount:'20'}]});
 assert.equal((await issue(next.id)).number,'QZ-2728-018');
});

test('one payment document can support multiple invoices without changing payments',async()=>{
 const client=await call('clients',{name:'Shared payment fixture'});
 const draft=()=>call('invoice-drafts',{client_id:client.id,date:'2026-11-01',due:'2026-11-15',currency:'INR',rate:'1',lines:[{description:'Service',amount:'10'}]});
 const a=await draft(),b=await draft(),c=await draft();
 const data='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aWQAAAAASUVORK5CYII=';
 const doc=await call('documents',{name:'shared.png',mime:'image/png',data:Buffer.concat([Buffer.from(data,'base64'),Buffer.from('shared-payment-fixture')]).toString('base64')});
 await call('link-document',{document_id:doc.id,target_type:'invoice',target_id:a.id});
 const before=await api('GET','/api/state');
 await assert.rejects(()=>call('link-document',{document_id:doc.id,target_type:'invoice',target_ids:[b.id,'missing']}),/Invoice not found/);
 let state=await api('GET','/api/state');assert(!state.invoices.find(i=>i.id===b.id).documents.some(d=>d.id===doc.id));
 await call('link-document',{document_id:doc.id,target_type:'invoice',target_ids:[a.id,b.id,c.id]});
 await call('link-document',{document_id:doc.id,target_type:'invoice',target_id:b.id});
 state=await api('GET','/api/state');for(const id of [a.id,b.id,c.id])assert.equal(state.invoices.find(i=>i.id===id).documents.filter(d=>d.id===doc.id).length,1);
 assert.equal(state.payments.length,before.payments.length);
 await call('delete-invoice',{id:a.id});state=await api('GET','/api/state');for(const id of [b.id,c.id])assert(state.invoices.find(i=>i.id===id).documents.some(d=>d.id===doc.id));
});
