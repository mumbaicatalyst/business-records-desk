import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {financialYear, validateInvoiceTemplate} from '../lib/invoicing.mjs';

test('Indian financial years cross at 1 April and invoice templates reject active code',()=>{
  assert.equal(financialYear('2026-03-31').key,'2526');
  assert.equal(financialYear('2026-04-01').key,'2627');
  assert.throws(()=>validateInvoiceTemplate('<script>alert(1)</script>'),/active content/);
  assert.throws(()=>validateInvoiceTemplate('<p>{{UNKNOWN}}</p>'),/unsupported placeholder/);
  assert.match(validateInvoiceTemplate('<p>{{INVOICE_NUMBER}}</p>'),/INVOICE_NUMBER/);
});

process.env.DATA_DIR=mkdtempSync(join(tmpdir(),'brd-india-invoice-'));
const {api}=await import('../server.mjs');
const call=(path,body)=>api('POST','/api/'+path,body);
await call('settings',{business:'Example Business'});
const issue=async (id,pdfBase64)=>{
 const {approval}=await call('invoice-review',{id});
 return call('invoice-issue',{id,approval,pdfBase64});
};

test('India invoice numbers, configured TDS, cash and Form 16A remain separate',async()=>{
  const client=await call('clients',{name:'Test Client',email:'accounts@example.test'});
  await call('client-tax-profile',{id:client.id,tds_section:'194J',tds_percent:10,gst_treatment:'disabled',pan:'TESTPAN'});
  const draft=await call('invoice-drafts',{client_id:client.id,date:'2026-11-21',due:'2026-11-28',currency:'INR',rate:'1',lines:[{description:'Phase 1',amount:'60000'}]});
  const issued=await issue(draft.id);
  assert.equal(issued.number,'INV-2627-001');
  let snapshot=await api('GET','/api/state'),issuedRow=snapshot.invoices.find(i=>i.id===draft.id);
  assert(existsSync(issuedRow.issued_pdf_path));assert(existsSync(issuedRow.issued_json_path));
  let issuedJSON=await api('GET','/api/invoice-json/'+draft.id);assert.equal(issuedJSON.totals.tds_rate_percent,10);assert.equal(issuedJSON.totals.actual_withholding,0);
  await call('invoice-withholding',{invoice_id:draft.id,date:'2026-12-01',amount:'6000',section:'194J',form16a_received:true,form16a_reference:'F16A-TEST'});
  await call('payments',{invoice_id:draft.id,date:'2026-12-02',amount:'54000',rate:'1'});
  snapshot=await api('GET','/api/state');const invoice=snapshot.invoices.find(i=>i.id===draft.id);
  assert.equal(invoice.total,6000000);
  assert.equal(invoice.withholdings[0].amount,600000);
  assert.equal(invoice.withholdings[0].form16a_received,1);
  assert.equal(snapshot.payments.find(p=>p.invoice_id===draft.id).amount,5400000);
  assert.equal(snapshot.invoices.filter(i=>i.number===issued.number).length,1);
  assert.equal((await api('POST','/api/accountant-export',{jurisdiction:'IN',from:'2026-04-01',to:'2027-03-31'})).invoices[0].actual_withholding_minor,600000);
});

test('recurring drafts stay manual until opted in after the first invoice is issued',async()=>{
  const client=await call('clients',{name:'Recurring Test Client'});
  const schedule=await call('recurring-invoices',{client_id:client.id,currency:'INR',rate:'1',frequency:'monthly',start_date:'2026-11-20',next_date:'2026-11-20',end_date:'2026-11-20',due_days:7,lines:[{description:'Monthly work',amount:'100'}],terms:[],auto_prepare:false});
  assert.equal((await call('recurring-invoices/generate-due',{})).created,0);
  assert.equal((await call('recurring-invoices/generate-due',{manual:true})).created,1);
  const draft=(await api('GET','/api/state')).invoices.find(i=>i.recurring_id===schedule.id);
  await issue(draft.id);
  const row=(await api('GET','/api/state')).recurringInvoices.find(i=>i.id===schedule.id);
  assert.equal(row.first_issued,1);
});

test('issued invoice JSON imports without renumbering and seeds that FY sequence',async()=>{
  const client=await call('clients',{name:'Example Client Ltd.',email:'accounts@example.test'});
  const source={schema_version:'1.0',invoice_number:'INV-2627-106',billing_code:'EXAMPLE-WEB-01',status:'ISSUED',issue_date:'2026-11-21',due_date:'2026-11-25',currency:'INR',client:{name:'Example Client Ltd.',email:'accounts@example.test'},vendor:{brand:'Business Records Desk',gst_registered:false},line_items:[{title:'Phase 1',amount:60000}],totals:{gross_amount:60000,gst_amount:0,tds_rate_percent:10,tds_section:'194J',tds_amount:6000},exchange_rate:{rate:'1',date:'2026-11-21',source:'INR invoice'}};
  const imported=await call('invoice-import',{client_id:client.id,invoice:source});
  assert.equal(imported.number,'INV-2627-106');
  const duplicate=await call('invoice-import',{client_id:client.id,invoice:source});assert.equal(duplicate.duplicate,true);
  assert(existsSync((await api('GET','/api/state')).invoices.find(i=>i.id===imported.id).issued_json_path));
  const draft=await call('invoice-drafts',{client_id:client.id,date:'2026-11-22',due:'2026-11-28',currency:'INR',rate:'1',lines:[{description:'Phase 2',amount:'30000'}]});
  assert.equal((await issue(draft.id)).number,'INV-2627-107');
});

test('cancellation keeps the issued record and stores a reason',async()=>{
  const client=await call('clients',{name:'Cancellation Client'});
  const draft=await call('invoice-drafts',{client_id:client.id,date:'2026-11-23',due:'2026-11-30',currency:'INR',rate:'1',lines:[{description:'Test work',amount:'100'}]});
  const issued=await issue(draft.id);
  await call('invoice-cancel',{id:draft.id,date:'2026-11-24',reason:'Synthetic test cancellation'});
  const row=(await api('GET','/api/state')).invoices.find(i=>i.id===draft.id);
  assert.equal(row.number,issued.number);assert.equal(row.status,'cancelled');assert.equal(row.cancellation_reason,'Synthetic test cancellation');assert(existsSync(row.issued_pdf_path));
});

test('CA-confirmed manual GST is added to gross and posted separately',async()=>{
  const client=await call('clients',{name:'Manual GST Client'});
  const draft=await call('invoice-drafts',{client_id:client.id,date:'2026-11-24',due:'2026-12-01',currency:'INR',rate:'1',tax:'180',lines:[{description:'Consulting',amount:'1000'}]});
  const issued=await issue(draft.id);
  const state=await api('GET','/api/state'),invoice=state.invoices.find(i=>i.id===draft.id),rows=state.journal.filter(j=>j.source===draft.id);
  assert.equal(invoice.total,118000);assert.equal(invoice.tax,18000);
  assert.equal(rows.find(j=>j.account==='Consulting revenue').amount,-100000);
  assert.equal(rows.find(j=>j.account==='GST collected').amount,-18000);
  const json=await api('GET','/api/invoice-json/'+issued.id);assert.equal(json.totals.gst_amount,180);
});

test('supplied template validates and issued PDF finalization is idempotent',async()=>{
  const template=readFileSync(new URL('../app/invoice-template.html',import.meta.url),'utf8');
  await call('settings',{invoiceTemplate:'supplied',invoiceTemplateHtml:template});
  const client=await call('clients',{name:'Template Client'});
  const draft=await call('invoice-drafts',{client_id:client.id,date:'2026-11-25',due:'2026-12-02',currency:'INR',rate:'1',lines:[{description:'Template service',amount:'100'}]});
  const pdf=Buffer.from('%PDF-1.4\ntest rendered template\n%%EOF','utf8').toString('base64');
  const review=await call('invoice-review',{id:draft.id});
  await assert.rejects(()=>call('invoice-issue',{id:draft.id,approval:review.approval}),/desktop app/);
  await issue(draft.id,pdf);
  assert.deepEqual(await call('invoice-pdf-finalize',{id:draft.id,pdfBase64:pdf}),{ok:true,alreadyFinalized:true});
  const invoice=(await api('GET','/api/state')).invoices.find(i=>i.id===draft.id);
  assert.equal(readFileSync(invoice.issued_pdf_path,'utf8'),Buffer.from(pdf,'base64').toString('utf8'));
});

test('approval expires when the invoice or tax profile changes, and clearing a profile preserves issued files',async()=>{
  await call('settings',{invoiceTemplate:'classic',vendorPan:'SYNTHETIC-PAN'});
  const client=await call('clients',{name:'Review Test',pan:'TEST-ID'});
  const draft=await call('invoice-drafts',{client_id:client.id,date:'2026-11-22',due:'2026-11-29',
    currency:'INR',lines:[{description:'Work',amount:'100'}]});
  await assert.rejects(()=>call('invoice-issue',{id:draft.id}),/Review this invoice/);
  const {approval}=await call('invoice-review',{id:draft.id});
  await call('client-tax-profile',{id:client.id,pan:'CHANGED-ID'});
  await assert.rejects(()=>call('invoice-issue',{id:draft.id,approval}),/Review this invoice/);
  await issue(draft.id);
  const before=(await api('GET','/api/state')).invoices.find(row=>row.id===draft.id);
  const json=readFileSync(before.issued_json_path);
  await call('settings',{vendorPan:''});
  await call('client-tax-profile',{id:client.id,pan:''});
  assert.deepEqual(readFileSync(before.issued_json_path),json);
  const retained=(await api('GET','/api/retention')).find(row=>row.id===draft.id);
  assert(retained.business_fields.includes('vendorPan'));
  assert(retained.client_fields.includes('pan'));
  assert.equal(JSON.parse(json).india_tax.certificate,'Form 131');
});

test('deleted recurring periods regenerate and linked drafts keep schedule ownership',async()=>{
  const client=await call('clients',{name:'Recurring owner'}),other=await call('clients',{name:'Other owner'});
  const schedule=await call('recurring-invoices',{client_id:client.id,currency:'INR',rate:'1',frequency:'monthly',start_date:'2026-11-01',next_date:'2026-11-01',due_days:7,lines:[{description:'Retainer',amount:'100'}]});
  await call('recurring-invoices/generate-due',{manual:true});
  let draft=(await api('GET','/api/state')).invoices.find(i=>i.recurring_id===schedule.id&&i.recurring_period==='2026-11-01');
  await assert.rejects(()=>call('invoice-drafts',{id:draft.id,client_id:other.id,currency:'INR',date:draft.date,due:draft.due,lines:[{description:'Retainer',amount:'100'}]}),/client and currency/);
  await call('delete-invoice',{id:draft.id});
  await call('recurring-invoices/generate-due',{manual:true});
  draft=(await api('GET','/api/state')).invoices.find(i=>i.recurring_id===schedule.id&&i.recurring_period==='2026-11-01');
  assert.equal(draft.recurring_period,'2026-11-01');
});

test('expense reference duplicates are scoped to supplier and can be reviewed',async()=>{
  const expense=(vendor,allowDuplicate=false)=>call('expenses',{vendor,invoice_number:'INV-42',date:'2026-11-01',currency:'INR',amount:'20',allocations:[{amount:'20'}],allowDuplicate});
  await expense('Supplier One');
  await expense('Supplier Two');
  await assert.rejects(()=>expense('Supplier One'),/already attached/);
  await expense('Supplier One',true);
});

test('cancelled milestone can be invoiced again while its history remains',async()=>{
  const client=await call('clients',{name:'Milestone Client'});
  const contract={schema_version:'1.0',client:{name:'Milestone Client'},milestones:[{billing_code:'MILE-1',name:'Work',amount_inr:100}]};
  const file=Buffer.from('<html><body>Proposal</body></html>').toString('base64');
  const saved=await call('contracts/import',{data:file,filename:'milestone.html',contract,title:'Milestone',signed:true,client_id:client.id});
  const payload={client_id:client.id,contract_id:saved.id,plan_key:'MILE-1',date:'2026-11-01',due:'2026-11-08',currency:'INR',lines:[{description:'Work',amount:'100'}]};
  const first=await call('invoice-drafts',payload);
  await issue(first.id);
  await call('invoice-cancel',{id:first.id,date:'2026-11-09',reason:'Replace'});
  const replacement=await call('invoice-drafts',payload);
  const state=await api('GET','/api/state');
  assert.equal(state.contractInvoiceLinks.find(x=>x.contract_id===saved.id).invoice_id,replacement.id);
  assert.equal(state.invoices.find(x=>x.id===first.id).status,'cancelled');
  assert(state.invoices.find(x=>x.id===first.id).history.some(x=>x.event==='cancelled'));
});

test('custom numbering and separate internal references are retained at issuance',async()=>{
  await call('settings',{invoicePrefix:'TEST',numbering:'calendar_year',invoiceStartingNumber:7,invoiceNumberPadding:4,invoiceReferenceDisplay:'both',proposalReferenceDisplay:'internal',gstRegistered:false,vendorGstin:''});
  const client=await call('clients',{name:'Custom code fixture'});
  const draft=await call('invoice-drafts',{client_id:client.id,date:'2030-05-01',due:'2030-05-15',currency:'INR',rate:'1',billing_code:'CLIENT-PROJECT-01',client_code:'CLIENT',lines:[{description:'Service',amount:'100'}]});
  const review=await call('invoice-review',{id:draft.id});
  assert.equal(review.invoice.invoice_number,'TEST-2030-0007');
  assert.equal(review.invoice.billing_code,'CLIENT-PROJECT-01');
  assert.equal(review.invoice.client_code,'CLIENT');
  assert.equal(review.invoice.vendor.gst_registered,false);
  assert.equal(review.invoice.vendor.gstin,'');
  assert.equal((await issue(draft.id)).number,'TEST-2030-0007');
});
