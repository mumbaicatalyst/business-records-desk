import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import net from 'node:net';
import http from 'node:http';
import {once} from 'node:events';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';

test('HTTP transport requires authentication and uses isolated data',async()=>{
 const probe=net.createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
 const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
 const dir=mkdtempSync(join(tmpdir(),'accounting-mcp-http-'));
 const token='test-token-0123456789-0123456789-0123456789';
 const child=spawn(process.execPath,[resolve('http.mjs')],{env:{...process.env,MUMBAI_MCP_DATA_DIR:dir,MUMBAI_MCP_HTTP_PORT:String(port),MUMBAI_MCP_HTTP_TOKEN:token},stdio:['ignore','ignore','pipe']});
 let output='';child.stderr.on('data',data=>{output+=data.toString();});
 const url=`http://127.0.0.1:${port}/mcp`;
 let client;
 try{
  for(let i=0;i<100&&!output.includes('listening on');i++){
   if(child.exitCode!==null)throw Error('MCP HTTP process exited: '+output);
   await new Promise(resolve=>setTimeout(resolve,30));
  }
  assert.match(output,/listening on/);
  assert.equal((await fetch(url,{method:'POST'})).status,401);
  assert.equal((await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+token,Origin:'https://example.test'}})).status,403);
  // Adversarial DNS rebinding & cross-site auth matrix
  const rawReq=(method,path,headers)=>new Promise((resolveReq,rejectReq)=>{
   const req=http.request({host:'127.0.0.1',port,path,method,headers},(res)=>{res.resume();resolveReq(res.statusCode);});
   req.on('error',rejectReq);
   req.end(method==='POST'?'{}':undefined);
  });
  assert.equal(await rawReq('POST','/mcp',{Host:`evil.example:${port}`,Authorization:'Bearer '+token}),403);
  assert.equal(await rawReq('POST','/mcp',{Host:`127.0.0.1.evil.example:${port}`,Authorization:'Bearer '+token}),403);
  assert.equal(await rawReq('POST','/mcp',{Host:'127.0.0.1:9999',Authorization:'Bearer '+token}),403);
  assert.equal(await rawReq('GET','/.well-known/oauth-protected-resource',{Host:`evil.example:${port}`}),403);
  assert.equal(await rawReq('POST','/mcp',{Host:`127.0.0.1:${port}`,'Sec-Fetch-Site':'cross-site',Authorization:'Bearer '+token}),403);
  assert.equal(await rawReq('POST','/mcp',{Host:`127.0.0.1:${port}`,Authorization:'Bearer wrong-token-000000000000000000000000000'}),401);
  const transport=new StreamableHTTPClientTransport(new URL(url),{requestInit:{headers:{Authorization:'Bearer '+token}}});
  client=new Client({name:'http-test',version:'1.0.0'});
  await client.connect(transport);
  const tools=await client.listTools();assert(tools.tools.some(item=>item.name==='expense_report'));
  const result=await client.callTool({name:'workspace_status',arguments:{}});
  assert.equal(JSON.parse(result.content[0].text).expenses,0);
 }finally{
  if(client)await client.close();
  child.kill('SIGTERM');
  if(child.exitCode===null)await once(child,'exit');
  rmSync(dir,{recursive:true,force:true});
 }
});
