import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
const require=createRequire(import.meta.url);
function runtime(fetch,backend='keychain'){const userData=mkdtempSync(join(tmpdir(),'brd-google-')),handlers={};const app={requestSingleInstanceLock:()=>true,on:()=>{},whenReady:()=>new Promise(()=>{}),getPath:()=>userData};const electron={app,BrowserWindow:function(){},safeStorage:{isEncryptionAvailable:()=>true,...(backend===null?{}:{getSelectedStorageBackend:()=>backend}),encryptString:s=>Buffer.from('encrypted:'+s),decryptString:b=>b.toString().slice(10)},shell:{},ipcMain:{handle:(name,fn)=>handlers[name]=fn}};const context={require:id=>id==='electron'?electron:require(id),Buffer,process:{env:{}},URL,URLSearchParams,AbortSignal,fetch,console,setTimeout,setInterval,clearTimeout,__dirname:join(process.cwd(),'electron')};vm.createContext(context);const src=readFileSync('electron/main.cjs','utf8');vm.runInContext(src+'\nthis.hooks={readAccounts,saveAccounts,readCredential,saveCredential,assignGoogle,gmailStatus,importGmailInvoices,accessTokens,purposeScopes,runGoogleOperation,createGmailDraft,upsertDriveFile};',context);return{...context.hooks,userData};}
test('separate accounts and service assignments survive reload and preserve legacy credentials',async()=>{const r=runtime();const send='first@example.test',inbox='second@example.test';writeFileSync(join(r.userData,'google-credential.bin'),Buffer.from('encrypted:'+JSON.stringify({email:send,refresh_token:'original',client_id:'test'})));let store=r.readAccounts();assert.equal(store.assignments.send,send);store.accounts[inbox]={email:inbox,refresh_token:'inbox-token',client_id:'test',scopes:[r.purposeScopes.inbox]};r.saveAccounts(store);await r.assignGoogle({purpose:'inbox',email:inbox});store=r.readAccounts();assert.equal(store.accounts[send].refresh_token,'original');assert.equal(store.assignments.inbox,inbox);assert.equal(r.readCredential('send').email,send);assert.equal(r.readCredential('inbox').email,inbox);await assert.rejects(()=>r.assignGoogle({purpose:'drive',email:inbox}),/permission/);});
test('invoice collection reads only selected label, filters sender and skips duplicates',async()=>{const calls=[];const reply=(body,ok=true)=>({ok,json:async()=>body});const fetch=async(url,opts={})=>{calls.push(String(url));if(url.includes('/api/state'))return reply({settings:{googleInboxLabel:'Business invoices',googleAllowedSenders:'billing@example.test',googleImportStartDate:'2026-08-01'}});if(url.endsWith('/labels'))return reply({labels:[{id:'L1',name:'Business invoices'}]});if(url.includes('/messages?'))return reply({messages:[{id:'one'},{id:'two'}]});if(url.includes('/messages/one?'))return reply({payload:{headers:[{name:'From',value:'Billing <billing@example.test>'}],parts:[{filename:'invoice.pdf',body:{data:Buffer.from('%PDF-1.7').toString('base64url')}}]}});if(url.includes('/messages/two?'))return reply({payload:{headers:[{name:'From',value:'unapproved@example.test'}]}});if(url.endsWith('/api/documents'))return reply({id:'doc',duplicate:true});throw Error('Unexpected '+url);};const r=runtime(fetch),email='inbox@example.test';r.saveAccounts({accounts:{[email]:{email,client_id:'test',refresh_token:'token',scopes:[r.purposeScopes.inbox]}},assignments:{inbox:email}});r.accessTokens.set(email,{token:'access',expires:Date.now()+3600000});const result=await r.importGmailInvoices();assert.equal(result.duplicates,1);assert.equal(result.skipped,1);assert.equal(result.imported,0);assert(calls.some(x=>x.includes('labelIds=L1')));});
test('Drive backup contains a consistent database and documents and refuses missing files',()=>{const dir=mkdtempSync(join(tmpdir(),'brd-backup-test-')),db=new DatabaseSync(join(dir,'accounts.sqlite'));db.exec('PRAGMA journal_mode=WAL; CREATE TABLE documents(id TEXT,path TEXT);');const id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';db.prepare('INSERT INTO documents VALUES(?,?)').run(id,join(dir,'files',id));db.close();require('node:fs').mkdirSync(join(dir,'files'));writeFileSync(join(dir,'files',id),'receipt');const out=join(dir,'backup.zip');execFileSync('python3',['scripts/backup_local.py',dir,out]);const result=execFileSync('python3',['-c',"import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; assert z.read('files/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') == b'receipt'; print('ok')",out],{encoding:'utf8'});assert.match(result,/ok/);require('node:fs').unlinkSync(join(dir,'files',id));assert.throws(()=>execFileSync('python3',['scripts/backup_local.py',dir,out],{stdio:'pipe'}));});

test('Google operations cannot change accounts while another operation is active',async()=>{const r=runtime();let release;const held=r.runGoogleOperation(()=>new Promise(resolve=>{release=resolve;}));await assert.rejects(()=>r.runGoogleOperation(async()=>{}),/in progress/);release();await held;assert.equal(await r.runGoogleOperation(async()=>42),42);});

test('Gmail recovers a draft after an ambiguous create without posting a second one',async()=>{
  const invoiceId='aabbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',email='qa@example.test';
  const attachment=Buffer.from('%PDF-1.4\nsynthetic QA attachment\n%%EOF');
  let created=0,discovered=false;
  const r=runtime(async (url,options={})=>{
    if(url.includes('/api/state'))return Response.json({invoices:[{id:invoiceId,status:'issued'}]});
    if(url.endsWith('.issued.pdf'))return new Response(attachment,{headers:{'Content-Disposition':'attachment; filename="qa.pdf"'}});
    if(url.includes('/drafts?'))return Response.json({drafts:discovered?[{id:'draft-1'}]:[]});
    assert.equal(options.method,'POST');
    const raw=Buffer.from(JSON.parse(options.body).message.raw,'base64url').toString();
    assert.match(raw,/Content-Disposition: attachment; filename="qa.pdf"/);
    assert(raw.includes(attachment.toString('base64')));
    created++;
    throw Error('Response lost after create');
  });
  r.saveAccounts({accounts:{[email]:{email,refresh_token:'fixture',scopes:[r.purposeScopes.send]}},assignments:{send:email}});
  r.accessTokens.set(email,{token:'fixture',expires:Date.now()+3600000});
  const payload={invoiceId,to:email,subject:'Synthetic test',body:'Controlled test'};
  await assert.rejects(()=>r.createGmailDraft(payload),/Response lost/);
  await assert.rejects(()=>r.createGmailDraft(payload),/unknown result/);
  discovered=true;
  assert.equal((await r.createGmailDraft(payload)).draftId,'draft-1');
  assert.equal(created,1);
});

test('Drive retries use the reserved ID and verify bytes on conflict',async()=>{
  const email='qa@example.test',bytes=Buffer.from('synthetic invoice');
  const seenIds=[];
  const r=runtime(async (url,options={})=>{
    if(url.includes('/generateIds'))return Response.json({ids:['reserved-id']});
    if(url.includes('uploadType=multipart')){
      const id=JSON.parse(options.body.toString().split('\r\n')[3]).id;
      seenIds.push(id);
      if(seenIds.length===1)throw Error('Response lost after upload');
      return Response.json({}, {status:409});
    }
    if(url.includes('/files/reserved-id?'))return Response.json({id:'reserved-id',mimeType:'application/pdf',
      md5Checksum:createHash('md5').update(bytes).digest('hex')});
    return Response.json({files:[]});
  });
  r.saveAccounts({accounts:{[email]:{email,refresh_token:'fixture',scopes:[r.purposeScopes.drive]}},assignments:{drive:email}});
  const item={parentId:'fixture-folder',name:'qa.pdf',mimeType:'application/pdf',bytes,key:'invoiceId',value:'test'};
  await assert.rejects(()=>r.upsertDriveFile('fixture',item),/Response lost/);
  assert.equal((await r.upsertDriveFile('fixture',item)).fileId,'reserved-id');
  assert.deepEqual(seenIds,['reserved-id','reserved-id']);
});


test('macOS protected storage works without the Linux-only backend method',async()=>{
  const r=runtime(undefined,null),email='desktop@example.test';
  r.saveAccounts({accounts:{[email]:{email,refresh_token:'fixture',scopes:[r.purposeScopes.send]}},assignments:{send:email}});
  assert.equal((await r.gmailStatus()).assignments.send,email);
  const linux=runtime(undefined,'basic_text');
  assert.throws(()=>linux.saveAccounts({accounts:{},assignments:{}}),/Protected credential storage/);
});
