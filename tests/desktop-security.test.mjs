import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';

test('direct server launch fails before creating a data store',()=>{
 const dir=mkdtempSync(join(tmpdir(),'brd-direct-'));
 const data=join(dir,'data');
 const result=spawnSync(process.execPath,['server.mjs'],{env:{...process.env,DATA_DIR:data,BRD_DESKTOP_API_TOKEN:''},encoding:'utf8'});
 assert.notEqual(result.status,0);
 assert.match(result.stderr,/desktop application/);
 assert.equal(existsSync(data),false);
 rmSync(dir,{recursive:true,force:true});
});

test('desktop protects financial routes with its per-launch token',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'brd-security-'));
 process.env.DATA_DIR=dir;
 process.env.BRD_DESKTOP_API_TOKEN='test-secret-token';
 const {server}=await import('../server.mjs');
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const root=`http://127.0.0.1:${server.address().port}`;
  for(const path of ['/api/state','/documents/missing','/invoice/missing.pdf','/proposal/missing']){
   assert.equal((await fetch(root+path)).status,401,path);
   assert.equal((await fetch(root+path,{headers:{'x-brd-app-token':'wrong'}})).status,401,path);
  }
  assert.equal((await fetch(root+'/proposal/missing',{headers:{'x-brd-app-token':'test-secret-token'}})).status,404);
 }finally{await new Promise(resolve=>server.close(resolve));rmSync(dir,{recursive:true,force:true});}
});
