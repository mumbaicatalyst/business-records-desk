import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {ElicitRequestSchema} from '@modelcontextprotocol/sdk/types.js';

const dir=mkdtempSync(join(tmpdir(),'accounting-mcp-test-'));
const transport=new StdioClientTransport({command:process.execPath,args:[resolve('server.mjs')],env:{...process.env,MUMBAI_MCP_DATA_DIR:dir},stderr:'pipe'});
const client=new Client({name:'test-client',version:'1.0.0'},{capabilities:{elicitation:{form:{}}}});
let approve=false;
client.setRequestHandler(ElicitRequestSchema,async()=>approve?{action:'accept',content:{confirm:true}}:{action:'decline'});
await client.connect(transport);
async function call(name,args){
 const response=await client.callTool({name,arguments:args});
 return {error:Boolean(response.isError),value:response.isError?response.content[0].text:JSON.parse(response.content[0].text)};
}

test('tools support safe intake, retry and reports',async()=>{
 try{
  const tools=await client.listTools();
  assert(tools.tools.some(t=>t.name==='record_expense'));
  assert(tools.tools.some(t=>t.name==='issue_invoice'));
  await call('setup_workspace',{request_key:'setup-0',business:'Synthetic Studio'});
  const customer={request_key:'client-1',name:'Synthetic Client',email:'example@example.test'};
  const first=await call('create_client',customer),repeat=await call('create_client',customer);
  assert.equal(first.error,false);assert.deepEqual(repeat.value,first.value);
  assert.equal((await call('create_client',{...customer,name:'Different client'})).error,true);
  const receipt='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aWQAAAAASUVORK5CYII=';
  const doc=await call('upload_document',{source_key:'gmail:message-1:attachment-1',name:'receipt.png',mime:'image/png',data_base64:receipt});
  assert.equal(doc.error,false);
  assert.equal((await call('upload_document',{source_key:'gmail:message-1:attachment-1',name:'receipt.png',mime:'image/png',data_base64:receipt})).value.duplicate,true);
  assert.equal((await call('upload_document',{source_key:'gmail:message-1:attachment-1',name:'other.pdf',mime:'application/pdf',data_base64:Buffer.from('%PDF-other').toString('base64')})).error,true);
  assert.equal((await call('find_document_source',{source_key:'gmail:message-1:attachment-1'})).value.document.document_id,doc.value.id);
  assert.equal((await call('read_document',{document_id:doc.value.id})).value.data_base64,receipt);
  const expense={request_key:'email-1-receipt',vendor:'Synthetic Vendor',description:'Software',category:'Software',date:'2026-12-01',currency:'INR',amount:'123.45',document_id:doc.value.id};
  const saved=await call('record_expense',expense),again=await call('record_expense',expense);
  assert.equal(saved.error,false);assert.deepEqual(again.value,saved.value);
  assert.equal((await call('record_expense',{...expense,amount:'999.00'})).error,true);
  const summary=await call('expense_report',{from:'2026-12-01',to:'2026-12-31'});
  assert.equal(summary.value.count,1);assert.equal(summary.value.totals_minor_units['INR / Software'],'12345');
  const draft={request_key:'invoice-1',client_id:first.value.id,date:'2026-12-01',due:'2026-12-15',currency:'INR',lines:[{description:'Work',amount:'2500.00'}]};
  const invoice=await call('create_invoice_draft',draft);
  assert.equal(invoice.error,false);assert.deepEqual((await call('create_invoice_draft',draft)).value,invoice.value);
  const list=await call('search_records',{type:'invoices',query:'',limit:10});
  assert.equal(list.value.total,1);assert.equal(list.value.records[0].status,'draft');
  const review=await call('review_invoice_draft',{invoice_id:invoice.value.id});
  assert.equal(review.error,false,JSON.stringify(review));
  const issuance={invoice_id:invoice.value.id,review_token:review.value.review_token};
  assert.equal((await call('issue_invoice',issuance)).error,true);
  assert.equal((await call('search_records',{type:'invoices'})).value.records[0].status,'draft');
  approve=true;
  const issued=await call('issue_invoice',issuance);
  assert.equal(issued.error,false,JSON.stringify(issued));
  assert.equal((await call('issue_invoice',issuance)).value.alreadyIssued,true);
  assert.equal((await call('read_issued_invoice_copy',{invoice_id:invoice.value.id,format:'pdf'})).error,false);
  const secondTransport=new StdioClientTransport({command:process.execPath,args:[resolve('server.mjs')],env:{...process.env,MUMBAI_MCP_DATA_DIR:dir},stderr:'pipe'});
  const second=new Client({name:'second-test-client',version:'1.0.0'});
  await second.connect(secondTransport);
  try{
   const input={request_key:'concurrent-1',vendor:'Other Vendor',category:'Software',date:'2026-12-02',currency:'INR',amount:'9.00'};
   const responses=await Promise.all([client.callTool({name:'record_expense',arguments:input}),second.callTool({name:'record_expense',arguments:input})]);
   assert(responses.every(response=>!response.isError));
   assert.deepEqual(JSON.parse(responses[0].content[0].text),JSON.parse(responses[1].content[0].text));
   assert.deepEqual(JSON.parse((await second.callTool({name:'record_expense',arguments:expense})).content[0].text),saved.value);
   assert.equal((await call('expense_report',{from:'2026-12-01',to:'2026-12-31'})).value.count,2);
  }finally{await second.close();}
 }finally{await client.close();rmSync(dir,{recursive:true,force:true});}
});
