import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {ElicitRequestSchema} from '@modelcontextprotocol/sdk/types.js';

test('confirmed invoice retains a PDF from the supplied template',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'accounting-mcp-template-'));
 let client;
 try{
  execFileSync(process.execPath,['--input-type=module','-e',"import {api} from './server.mjs'; await api('POST','/api/settings',{business:'Synthetic Studio',invoiceTemplate:'supplied'});"],{cwd:resolve('..'),env:{...process.env,DATA_DIR:dir},stdio:'pipe'});
  client=new Client({name:'template-test',version:'1.0.0'},{capabilities:{elicitation:{form:{}}}});
  client.setRequestHandler(ElicitRequestSchema,async()=>({action:'accept',content:{confirm:true}}));
  await client.connect(new StdioClientTransport({command:process.execPath,args:[resolve('server.mjs')],env:{...process.env,MUMBAI_MCP_DATA_DIR:dir},stderr:'pipe'}));
  const call=async(name,args)=>{const r=await client.callTool({name,arguments:args});assert(!r.isError,JSON.stringify(r));return JSON.parse(r.content[0].text);};
  const customer=await call('create_client',{request_key:'client',name:'Synthetic Client'});
  const invoice=await call('create_invoice_draft',{request_key:'invoice',client_id:customer.id,date:'2026-12-01',due:'2026-12-15',currency:'INR',lines:[{description:'Synthetic service',amount:'100.00'}]});
  const review=await call('review_invoice_draft',{invoice_id:invoice.id});
  await call('issue_invoice',{invoice_id:invoice.id,review_token:review.review_token});
  const pdf=await call('read_issued_invoice_copy',{invoice_id:invoice.id,format:'pdf'});
  assert.equal(Buffer.from(pdf.data_base64,'base64').subarray(0,5).toString(),'%PDF-');
 }finally{if(client)await client.close();rmSync(dir,{recursive:true,force:true});}
});
