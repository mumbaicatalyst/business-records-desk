import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
process.env.DATA_DIR=mkdtempSync(join(tmpdir(),'brd-consulting-'));
const {api}=await import('../server.mjs');
const call=(path,data)=>api('POST','/api/'+path,data);
await call('settings',{business:'Example Business'});
test('subscriptions, allocations and client charges retain a single source expense',async()=>{
 const client=await call('clients',{name:'Example',payment_due_days:'30'});
 const base={name:'Cloud',vendor:'Vendor',currency:'INR',amount:'1000',frequency:'monthly',next_renewal:'2027-01-31',allocations:[{client_id:client.id,percent:50}]};
 const sub=await call('subscriptions/save',base);await call('subscriptions/save',{...base,id:sub.id,amount:'1200'});
 assert.equal((await call('subscriptions/renew',{id:sub.id,expected_date:'2027-01-31'})).next_renewal,'2027-02-28');
 assert.equal((await call('subscriptions/renew',{id:sub.id,expected_date:'2027-02-28'})).next_renewal,'2027-03-31');
 await assert.rejects(()=>call('subscriptions/save',{...base,allocations:[{client_id:client.id,percent:101}]}),/percentages/);
 const expense=await call('expenses',{vendor:'Vendor',date:'2026-11-01',currency:'INR',amount:'1000',category:'Hosting',allocations:[{client_id:client.id,amount:'500'},{amount:'500'}]});
 const charge=await call('billable-expenses/create',{expense_id:expense.id,client_id:client.id,amount:'600',description:'Managed hosting'});
 await assert.rejects(()=>call('billable-expenses/create',{expense_id:expense.id,client_id:client.id,amount:'600',description:'Managed hosting'}),/already/);
 const draft=await call('billable-expenses/invoice',{id:charge.id,date:'2026-11-01',due:'2026-12-01'});
 await assert.rejects(()=>call('billable-expenses/invoice',{id:charge.id,date:'2026-11-01',due:'2026-12-01'}),/already/);
 await assert.rejects(()=>call('invoice-drafts',{id:draft.id,client_id:client.id,date:'2026-11-01',due:'2026-12-01',currency:'INR',rate:'1',lines:[{description:'Changed',amount:'900'}]}),/linked client charge/);
 let s=await api('GET','/api/state');assert.equal(s.expenses.length,1);assert.equal(s.subscriptionPrices.length,2);assert.equal(s.clients[0].payment_due_days,30);assert.equal(s.billableExpenses[0].invoice_id,draft.id);
 await call('delete-invoice',{id:draft.id});s=await api('GET','/api/state');assert.equal(s.billableExpenses[0].invoice_id,null);assert.equal(s.expenses.length,1);
});

test('unlink removes the identified charge line before another invoice can use it',async()=>{
 const client=await call('clients',{name:'Unlink fixture'});
 const expense=await call('expenses',{vendor:'Unlink fixture',date:'2026-11-01',currency:'INR',amount:'100',allocations:[{client_id:client.id,amount:'100'}]});
 const charge=await call('billable-expenses/create',{expense_id:expense.id,client_id:client.id,amount:'100',description:'Reimbursable charge'});
 const first=await call('billable-expenses/invoice',{id:charge.id,date:'2026-11-01',due:'2026-11-30'});
 await call('invoice-drafts',{id:first.id,client_id:client.id,date:'2026-11-01',due:'2026-11-30',currency:'INR',rate:'1',lines:[{description:'Reimbursable charge',amount:'100',charge_id:charge.id},{description:'Consulting',amount:'50'}]});
 await call('billable-expenses/unlink',{id:charge.id});
 const second=await call('billable-expenses/invoice',{id:charge.id,date:'2026-11-01',due:'2026-11-30'});
 const state=await api('GET','/api/state');
 assert.deepEqual(state.invoices.find(i=>i.id===first.id).lines.map(line=>line.description),['Consulting']);
 assert.equal(state.invoices.find(i=>i.id===second.id).lines[0].charge_id,charge.id);
 for(const invoice of [first,second]){const {approval}=await call('invoice-review',{id:invoice.id});await call('invoice-issue',{id:invoice.id,approval});}
 const issued=(await api('GET','/api/state')).invoices.filter(i=>[first.id,second.id].includes(i.id));
 assert.equal(issued.flatMap(i=>i.lines).filter(line=>line.charge_id===charge.id).length,1);
});
