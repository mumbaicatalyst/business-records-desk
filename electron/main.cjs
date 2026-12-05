const {app,BrowserWindow,safeStorage,shell,ipcMain,dialog}=require('electron');
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');

let PORT;
let windowRef;
let serverRef;
const accessTokens=new Map();
const purposeScopes={send:'https://www.googleapis.com/auth/gmail.compose',inbox:'https://www.googleapis.com/auth/gmail.readonly',drive:'https://www.googleapis.com/auth/drive.file',calendar:'https://www.googleapis.com/auth/calendar.events'};
const apiToken=crypto.randomBytes(32).toString('base64url');
const profileOverride=process.env.BRD_DESKTOP_PROFILE;
if(profileOverride&&path.isAbsolute(profileOverride))app.setPath('userData',profileOverride);
const credentialFile=()=>path.join(app.getPath('userData'),'google-credential.bin');
const accountsFile=()=>path.join(app.getPath('userData'),'google-accounts.bin');

const hasSingleInstanceLock=app.requestSingleInstanceLock();
if(!hasSingleInstanceLock)app.quit();
else app.on('second-instance',()=>{if(windowRef){if(windowRef.isMinimized())windowRef.restore();windowRef.show();windowRef.focus();}});

function isAppUrl(value){try{const u=new URL(value);return u.origin===`http://127.0.0.1:${PORT}`;}catch{return false;}}
function isSafeExternalUrl(value){try{const u=new URL(value);return u.protocol==='https:'&&['accounts.google.com','mail.google.com','drive.google.com','calendar.google.com'].includes(u.hostname);}catch{return false;}}
function isSafeUpiUrl(value){try{const u=new URL(value);const amount=u.searchParams.get('am')||'';return u.protocol==='upi:'&&u.hostname==='pay'&&u.searchParams.get('cu')==='INR'&&/^[A-Za-z0-9._-]{2,128}@[A-Za-z0-9.-]{2,128}$/.test(u.searchParams.get('pa')||'')&&/^(?:0|[1-9]\d{0,8})(?:\.\d{1,2})?$/.test(amount)&&Number(amount)>0;}catch{return false;}}
function assertTrustedSender(event){if(event.senderFrame!==event.sender.mainFrame||!isAppUrl(event.senderFrame.url))throw new Error('Untrusted application frame.');}
const trustedIpc=handler=>(event,...args)=>{assertTrustedSender(event);return handler(event,...args);};
let googleOperationInProgress=false;
async function runGoogleOperation(operation){if(googleOperationInProgress)throw Error('Another Google operation is in progress. Please wait and try again.');googleOperationInProgress=true;try{return await operation();}finally{googleOperationInProgress=false;}}

function canProtectCredentials(){
  return safeStorage.isEncryptionAvailable()&&safeStorage.getSelectedStorageBackend?.()!=='basic_text';
}
function readAccounts(){
  if(!fs.existsSync(accountsFile())&&!fs.existsSync(credentialFile()))return{accounts:{},assignments:{}};
  if(!canProtectCredentials())throw new Error('Protected credential storage is unavailable on this computer.');
  if(fs.existsSync(accountsFile()))return JSON.parse(safeStorage.decryptString(fs.readFileSync(accountsFile())));
  if(fs.existsSync(credentialFile())){const legacy=JSON.parse(safeStorage.decryptString(fs.readFileSync(credentialFile())));if(legacy?.refresh_token&&legacy.email){const email=legacy.email.toLowerCase();return{accounts:{[email]:{...legacy,scopes:[purposeScopes.send,purposeScopes.drive,purposeScopes.calendar]}},assignments:{send:email,drive:email,calendar:email}};}}
  return{accounts:{},assignments:{}};
}
function saveAccounts(value){if(!canProtectCredentials())throw new Error('Protected credential storage is unavailable on this computer.');const p=accountsFile(),tmp=p+'.tmp';fs.writeFileSync(tmp,safeStorage.encryptString(JSON.stringify(value)),{mode:0o600});fs.renameSync(tmp,p);}
function readCredential(purpose='send'){const store=readAccounts(),email=store.assignments[purpose],account=store.accounts[email];if(!account?.refresh_token)throw new Error(`Choose a connected Google account for ${purpose} in Settings.`);return account;}
function saveCredential(value,purpose='send'){const store=readAccounts(),email=store.assignments[purpose];if(!email||!store.accounts[email])throw Error('Google account is not connected.');store.accounts[email]=value;saveAccounts(store);}
async function readState(){
  const r=await fetch('http://127.0.0.1:'+PORT+'/api/state',{headers:{'X-BRD-App-Token':apiToken}});
  if(!r.ok)throw new Error('Could not read workspace settings.');
  return r.json();
}
function randomUrlSafe(n=48){return crypto.randomBytes(n).toString('base64url');}
function sha256url(s){return crypto.createHash('sha256').update(s).digest('base64url');}
async function importGoogleClient(){
  const chosen=await dialog.showOpenDialog(windowRef,{title:'Choose the Google Desktop OAuth client JSON',
    properties:['openFile'],filters:[{name:'Google OAuth client JSON',extensions:['json']}]});
  if(chosen.canceled)return null;
  const file=chosen.filePaths[0];
  if(fs.statSync(file).size>64*1024)throw Error('Choose the Google Desktop OAuth client JSON.');
  const config=JSON.parse(fs.readFileSync(file,'utf8')).installed;
  if(!config||!/^[-.a-zA-Z0-9]+\.apps\.googleusercontent\.com$/.test(config.client_id||'')||!config.client_secret)
    throw Error('Choose a Desktop app OAuth client JSON downloaded from Google Cloud.');
  const store=readAccounts();
  store.clients={...store.clients,[config.client_id]:config.client_secret};
  saveAccounts(store);
  return{clientId:config.client_id};
}
async function connectGoogle(request={}){
  const s=await readState(),clientId=s.settings.googleClientId?.trim(),secret=readAccounts().clients?.[clientId];
  if(!clientId)throw new Error('Add a Google OAuth client ID in Settings before connecting.');
  if(!canProtectCredentials())throw new Error('Protected credential storage is unavailable on this computer.');
  const requested=Array.isArray(request.purposes)?[...new Set(request.purposes)]:[];if(!requested.length||requested.some(x=>!purposeScopes[x]))throw Error('Choose at least one Google feature.');const state=randomUrlSafe(32),verifier=randomUrlSafe(64),challenge=sha256url(verifier);
  let callbackServer;
  const callbackResult=new Promise((resolve,reject)=>{
    callbackServer=http.createServer((req,res)=>{
      const u=new URL(req.url,'http://127.0.0.1');
      if(u.pathname!=='/'){res.writeHead(404).end();return;}
      if(u.searchParams.get('state')!==state){res.writeHead(400).end('Authorization state mismatch. You can close this window.');reject(new Error('Google authorization state did not match.'));return;}
      if(u.searchParams.has('error')){res.writeHead(200,{'Content-Type':'text/html'}).end('<h2>Google connection was cancelled.</h2><p>You can close this tab.</p>');reject(new Error('Google authorization was cancelled.'));return;}
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}).end('<h2>Google connected</h2><p>You can return to Business Records Desk.</p>');
      resolve({code:u.searchParams.get('code'),redirectUri:'http://127.0.0.1:'+callbackServer.address().port});
    });
    callbackServer.once('error',reject);
    callbackServer.listen(0,'127.0.0.1');
    callbackServer.on('listening',async()=>{
      const redirectUri='http://127.0.0.1:'+callbackServer.address().port;
      const q=new URLSearchParams({client_id:clientId,redirect_uri:redirectUri,response_type:'code',scope:['openid','email',...requested.map(x=>purposeScopes[x])].join(' '),state,code_challenge:challenge,code_challenge_method:'S256',access_type:'offline',prompt:'consent'});
      try{await shell.openExternal('https://accounts.google.com/o/oauth2/v2/auth?'+q.toString());}catch(e){reject(e);}
    });
    setTimeout(()=>reject(new Error('Google authorization timed out. Please try again.')),180000).unref();
  });
  try{
    const {code,redirectUri}=await callbackResult;
    const tokenResponse=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:clientId,...(secret?{client_secret:secret}:{}),code,code_verifier:verifier,grant_type:'authorization_code',redirect_uri:redirectUri})});
    const token=await tokenResponse.json();
    if(!tokenResponse.ok)throw new Error(token.error_description||'Google could not issue an authorization token.');
    const profileResponse=await fetch('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:'Bearer '+token.access_token}});
    const profile=profileResponse.ok?await profileResponse.json():{};
    const email=String(profile.email||'').trim().toLowerCase();if(!email)throw Error('Google did not return an account email.');const store=readAccounts(),old=store.accounts[email]||{},refresh=token.refresh_token||(old.client_id===clientId?old.refresh_token:null);if(!refresh)throw Error('Google did not return a refresh token. Reconnect this account and grant access.');const scopes=String(token.scope||'').split(' ').filter(Boolean);if(old.scopes?.some(scope=>!scopes.includes(scope)))throw Error('To add a feature to this account, reconnect and select its existing features as well, so no access is lost.');for(const purpose of requested)if(!scopes.includes(purposeScopes[purpose]))throw Error('Google did not grant all selected permissions.');store.accounts[email]={...old,refresh_token:refresh,client_id:clientId,email,scopes};for(const purpose of requested)if(!store.assignments[purpose])store.assignments[purpose]=email;saveAccounts(store);accessTokens.set(email,{token:token.access_token,expires:Date.now()+(token.expires_in||3600)*1000});return{connected:true,email};
  }finally{callbackServer?.close();}
}
async function getAccessToken(purpose='send'){
  const c=readCredential(purpose),cached=accessTokens.get(c.email);if(!c.scopes?.includes(purposeScopes[purpose]))throw Error(`Reconnect ${c.email} and grant the ${purpose} permission.`);if(cached&&Date.now()<cached.expires-60000)return cached.token;
  const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:c.client_id,...(readAccounts().clients?.[c.client_id]?{client_secret:readAccounts().clients[c.client_id]}:{}),refresh_token:c.refresh_token,grant_type:'refresh_token'})});const d=await r.json();if(!r.ok)throw new Error(d.error_description||'Google authorization expired. Reconnect your account.');accessTokens.set(c.email,{token:d.access_token,expires:Date.now()+(d.expires_in||3600)*1000});return d.access_token;
}
async function gmailStatus(){try{const store=readAccounts();return{available:true,accounts:Object.values(store.accounts).map(c=>({email:c.email,purposes:Object.keys(purposeScopes).filter(p=>c.scopes?.includes(purposeScopes[p]))})),assignments:store.assignments,lastBackupAt:store.accounts[store.assignments.drive]?.lastBackupAt||null};}catch(e){return{available:true,accounts:[],assignments:{},error:e.message};}}
async function assignGoogle(payload){const store=readAccounts(),purpose=String(payload?.purpose||''),email=String(payload?.email||'').toLowerCase();if(!purposeScopes[purpose])throw Error('Unsupported Google feature.');if(email&&(!store.accounts[email]||!store.accounts[email].scopes?.includes(purposeScopes[purpose])))throw Error('Connect that account with permission for this feature first.');if(email)store.assignments[purpose]=email;else delete store.assignments[purpose];saveAccounts(store);return gmailStatus();}
function b64url(input){return Buffer.from(input).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
function appFetch(resource,options={}){
  return fetch('http://127.0.0.1:'+PORT+resource,{...options,headers:{...options.headers,'X-BRD-App-Token':apiToken}});
}
async function appPost(resource,body){
  const response=await appFetch('/api/'+resource,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const result=await response.json();
  if(!response.ok||result.error)throw Error(result.error||'Could not complete the invoice operation.');
  return result;
}
async function issuedPdf(invoiceId){
  if(typeof invoiceId!=='string'||!/^[-a-f0-9]{36}$/.test(invoiceId))throw Error('Invoice identifier is invalid.');
  const pdf=await appFetch('/invoice/'+invoiceId+'.issued.pdf');
  if(!pdf.ok)throw Error('The original issued PDF is unavailable. Add it or finish preparing it in the app.');
  const filename=(pdf.headers.get('content-disposition')?.match(/filename="([^"]+)"/i)?.[1]||'invoice.pdf').replace(/[\r\n"\\]/g,'_');
  return {filename,bytes:Buffer.from(await pdf.arrayBuffer())};
}
async function createGmailDraft(payload){
  const {invoiceId}=payload;
  const to=String(payload.to||'').trim(),subject=String(payload.subject||'').trim(),body=String(payload.body||'');
  if(!/^[^\s@<>,";]+@[^\s@<>,";]+\.[^\s@<>,";]+$/.test(to))throw Error('Add a single valid email address.');
  if(!subject||subject.length>250||body.length>30_000)throw Error('Check the length of the email subject and message.');
  const state=await readState();
  if(!state.invoices.some(invoice=>invoice.id===invoiceId&&invoice.status==='issued'))
    throw Error('Select an active issued invoice to prepare an email.');
  const {filename,bytes}=await issuedPdf(invoiceId);
  const token=await getAccessToken('send'),credential=readCredential('send');
  const reminder=payload.reminder===true,key=invoiceId+(reminder?'-reminder':'');
  const messageId=`<brd-invoice-${key}@accounting.local>`;
  const base='https://gmail.googleapis.com/gmail/v1/users/me/drafts';
  const headers={Authorization:'Bearer '+token},records=credential.invoiceDrafts||{};
  const cached=records[key];
  const url='https://mail.google.com/mail/?authuser='+encodeURIComponent(credential.email)+'#drafts';
  const saved=typeof cached==='string'?cached:cached?.id;
  if(saved){
    const current=await fetch(base+'/'+encodeURIComponent(saved),{headers,signal:AbortSignal.timeout(30000)});
    if(current.ok)return{draftId:saved,url,reused:true};
    if(current.status===404)throw Error('The earlier draft is no longer in Gmail. Check whether it was sent or removed.');
    throw Error('Could not verify the earlier Gmail draft.');
  }
  const query=new URLSearchParams({q:`in:drafts rfc822msgid:${messageId}`,maxResults:'5'});
  const listed=await fetch(base+'?'+query,{headers,signal:AbortSignal.timeout(30000)});
  const found=await listed.json();
  if(!listed.ok)throw Error(found.error?.message||'Could not check Gmail drafts.');
  if(found.drafts?.length>1)throw Error('Multiple Gmail drafts match this invoice. Review them in Gmail.');
  const knownId=found.drafts?.[0]?.id;
  if(knownId){
    saveCredential({...credential,invoiceDrafts:{...records,[key]:{id:knownId}}},'send');
    return{draftId:knownId,url,reused:true};
  }
  if(cached?.pending)throw Error('The previous Gmail request had an unknown result. Check Gmail before trying again. The app will recover the draft when Gmail finds it.');
  const boundary='mumb-'+crypto.randomBytes(16).toString('hex');
  const encoded=bytes=>Buffer.from(bytes).toString('base64').replace(/.{1,76}/g,'$&\r\n');
  const subjectWords=(subject.match(/.{1,12}/gu)||[]).map(part=>'=?UTF-8?B?'+Buffer.from(part).toString('base64')+'?=').join('\r\n ');
  const mime=['From: '+credential.email,'To: '+to,'Subject: '+subjectWords,'Message-ID: '+messageId,
    'MIME-Version: 1.0','Content-Type: multipart/mixed; boundary="'+boundary+'"','','--'+boundary,
    'Content-Type: text/plain; charset="UTF-8"','Content-Transfer-Encoding: base64','',encoded(body),'--'+boundary,
    'Content-Type: application/pdf; name="'+filename+'"','Content-Disposition: attachment; filename="'+filename+'"',
    'Content-Transfer-Encoding: base64','',encoded(bytes),'--'+boundary+'--',''].join('\r\n');
  saveCredential({...credential,invoiceDrafts:{...records,[key]:{pending:true}}},'send');
  const response=await fetch(base,{method:'POST',headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify({message:{raw:b64url(mime)}}),signal:AbortSignal.timeout(45000)});
  const draft=await response.json();
  if(!response.ok){
    if([400,401,403,404,413,429].includes(response.status))saveCredential({...credential,invoiceDrafts:records},'send');
    throw Error(draft.error?.message||'Gmail could not create the draft.');
  }
  if(!draft.id)throw Error('Gmail did not return a draft identifier.');
  saveCredential({...credential,invoiceDrafts:{...records,[key]:{id:draft.id}}},'send');
  return {draftId:draft.id,url};
}
async function printInvoiceHtml(html){
  const {session}=require('electron');
  const isolated=session.fromPartition('invoice-'+crypto.randomUUID());
  isolated.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','file://*/*']},(_details,done)=>done({cancel:true}));
  const printWindow=new BrowserWindow({show:false,webPreferences:{session:isolated,sandbox:true,contextIsolation:true,nodeIntegration:false,javascript:false}});
  const contents=printWindow.webContents;
  contents.setWindowOpenHandler(()=>({action:'deny'}));
  contents.on('will-navigate',event=>event.preventDefault());
  contents.on('will-redirect',event=>event.preventDefault());
  try{
    await printWindow.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
    return await contents.printToPDF({pageSize:'A4',printBackground:true,preferCSSPageSize:true});
  }finally{if(!printWindow.isDestroyed())printWindow.destroy();}
}
async function issueReviewedInvoice(payload){
  const {invoiceId:id,approval}=payload;
  const review=await appPost('invoice-review',{id});
  if(review.approval!==approval)throw Error('The draft changed. Review the current invoice again.');
  const pdfBase64=review.html?(await printInvoiceHtml(review.html)).toString('base64'):undefined;
  return appPost('invoice-issue',{id,approval,pdfBase64});
}
async function finalizeInvoicePdf(payload){
  const invoiceId=String(payload?.invoiceId||'');if(!/^[\w-]+$/.test(invoiceId))throw Error('Invoice identifier is invalid.');
  const response=await fetch(`http://127.0.0.1:${PORT}/invoice/${encodeURIComponent(invoiceId)}.html`,{headers:{'X-BRD-App-Token':apiToken}});
  if(!response.ok)throw Error('Could not render the validated invoice template.');
  const pdf=await printInvoiceHtml(await response.text());
  return appPost('invoice-pdf-finalize',{id:invoiceId,pdfBase64:pdf.toString('base64')});
}
const driveApi='https://www.googleapis.com/drive/v3/files';
const driveUpload='https://www.googleapis.com/upload/drive/v3/files';
const driveFields='id,name,webViewLink,md5Checksum,size,parents,appProperties,mimeType,trashed';
const folderMime='application/vnd.google-apps.folder';
const driveQuote=value=>String(value).replace(/\\/g,'\\\\').replace(/'/g,"\\'");

async function driveFetch(token,url,options={}){
  return fetch(url,{...options,headers:{Authorization:'Bearer '+token,...options.headers},signal:AbortSignal.timeout(60000)});
}

async function findDriveItem(token, query){
  const search=new URLSearchParams({q:query+' and trashed=false',fields:`incompleteSearch,files(${driveFields})`,pageSize:'10'});
  const response=await driveFetch(token,driveApi+'?'+search),result=await response.json();
  if(!response.ok||result.incompleteSearch)throw Error(result.error?.message||'The Drive lookup was incomplete. Retry filing.');
  if(result.files?.length>1)throw Error('More than one Drive item matches this filing. Review the folder in Drive.');
  return result.files?.[0];
}

async function reservedDriveId(token, key){
  const credential=readCredential('drive'),ids=credential.driveReservations||{};
  if(ids[key])return ids[key];
  const response=await driveFetch(token,driveApi+'/generateIds?count=1&space=drive'),result=await response.json();
  if(!response.ok||!result.ids?.[0])throw Error(result.error?.message||'Drive could not reserve a file ID.');
  const id=result.ids[0];
  saveCredential({...credential,driveReservations:{...ids,[key]:id}},'drive');
  return id;
}

async function createDriveItem(token,key,metadata,bytes){
  const id=await reservedDriveId(token,key);
  const body=JSON.stringify({id,...metadata});
  const boundary='mumb-'+crypto.randomBytes(16).toString('hex');
  const multipart=bytes&&Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${body}\r\n--${boundary}\r\nContent-Type: ${metadata.mimeType}\r\n\r\n`),
    bytes,Buffer.from(`\r\n--${boundary}--\r\n`)]);
  const url=(bytes?driveUpload+'?uploadType=multipart&':driveApi+'?')+'fields='+encodeURIComponent(driveFields);
  let response=await driveFetch(token,url,{method:'POST',headers:{'Content-Type':bytes?`multipart/related; boundary=${boundary}`:'application/json'},body:multipart||body});
  if(response.status===409){
    response=await driveFetch(token,driveApi+'/'+encodeURIComponent(id)+'?fields='+encodeURIComponent(driveFields));
  }
  const item=await response.json();
  if(!response.ok||item.trashed||item.mimeType!==metadata.mimeType)throw Error(item.error?.message||'Could not verify the reserved Drive item.');
  return item;
}

async function ensureDriveFolder(token,parentId,name){
  const query=`'${driveQuote(parentId)}' in parents and name='${driveQuote(name)}' and mimeType='${folderMime}'`;
  const existing=await findDriveItem(token,query);
  if(existing)return existing.id;
  const folder=await createDriveItem(token,'folder:'+parentId+':'+name,{name,mimeType:folderMime,parents:[parentId]});
  return folder.id;
}
async function upsertDriveFile(token,{parentId,name,mimeType,bytes,key,value}){
  const checksum=crypto.createHash('md5').update(bytes).digest('hex');
  const query=`'${driveQuote(parentId)}' in parents and appProperties has { key='${key}' and value='${driveQuote(value)}' } and appProperties has { key='format' and value='${mimeType}' }`;
  let file=await findDriveItem(token,query);
  if(!file){
    file=await createDriveItem(token,[parentId,key,value,mimeType].join(':'),{name,mimeType,parents:[parentId],
      appProperties:{[key]:value,format:mimeType}},bytes);
  }else if(file.md5Checksum!==checksum&&Number(file.size||0)===0){
    // Resume the older metadata-first upload if it stopped before content was written.
    const uploaded=await driveFetch(token,driveUpload+'/'+encodeURIComponent(file.id)+'?uploadType=media&fields='+encodeURIComponent(driveFields),
      {method:'PATCH',headers:{'Content-Type':mimeType},body:bytes});
    file=await uploaded.json();
    if(!uploaded.ok)throw Error(file.error?.message||`Could not upload ${name} to Drive.`);
  }
  if(file.md5Checksum!==checksum)throw Error(`The Drive copy of ${name} differs from the retained original. Review the existing file.`);
  return {fileId:file.id,name:file.name||name,url:file.webViewLink||`https://drive.google.com/file/d/${encodeURIComponent(file.id)}/view`};
}
async function driveRoot(token){
  const credential=readCredential('drive');
  if(credential.driveFolderId)return credential.driveFolderId;
  const id=await ensureDriveFolder(token,'root','Business Records Desk');
  saveCredential({...readCredential('drive'),driveFolderId:id},'drive');
  return id;
}
const folderLabel=(value,fallback)=>String(value||'').replace(/[^A-Za-z0-9_-]+/g,'-').replace(/^-|-$/g,'').slice(0,80)||fallback;

async function saveInvoiceToDrive(payload){
  const {invoiceId}=payload;
  const {filename,bytes}=await issuedPdf(invoiceId);
  const jsonResponse=await appFetch('/invoice/'+invoiceId+'.issued.json');
  if(!jsonResponse.ok)throw Error('The original issued JSON is unavailable.');
  const jsonBytes=Buffer.from(await jsonResponse.arrayBuffer()),data=JSON.parse(jsonBytes.toString('utf8').replace(/^\uFEFF/,''));
  const token=await getAccessToken('drive'),root=await driveRoot(token);
  const invoices=await ensureDriveFolder(token,root,'Invoices');
  const year=folderLabel(data.financial_year,'Unassigned-FY').replace(/^(\d{4})-\d{2}(\d{2})$/,'$1-$2');
  const yearFolder=await ensureDriveFolder(token,invoices,year);
  const parentId=await ensureDriveFolder(token,yearFolder,folderLabel(data.client_code||data.client?.name,'Unassigned'));
  const pdfFile=await upsertDriveFile(token,{parentId,name:filename,mimeType:'application/pdf',bytes,key:'invoiceId',value:invoiceId});
  const jsonFile=await upsertDriveFile(token,{parentId,name:filename.replace(/\.pdf$/i,'.json'),mimeType:'application/json',bytes:jsonBytes,key:'invoiceId',value:invoiceId});
  return {...pdfFile,jsonFile};
}

async function saveContractToDrive(payload){
  const {contractId}=payload;
  const state=await readState(),contract=state.contracts.find(record=>record.id===contractId);
  if(!contract)throw Error('Contract record not found.');
  const document=state.documents.find(item=>item.id===contract.document_id);
  if(!document)throw Error('Original contract file not found.');
  const original=await appFetch('/documents/'+encodeURIComponent(document.id));
  if(!original.ok)throw Error('Could not read the original contract file.');
  const originalBytes=Buffer.from(await original.arrayBuffer()),client=state.clients.find(item=>item.id===contract.client_id);
  const token=await getAccessToken('drive'),root=await driveRoot(token);
  const contracts=await ensureDriveFolder(token,root,'Contracts');
  const parentId=await ensureDriveFolder(token,contracts,folderLabel(contract.contract_json?.client_code||client?.name,'Client'));
  const filename=String(document.name||'Contract.pdf').replace(/[\r\n"\\]/g,'_');
  const file=await upsertDriveFile(token,{parentId,name:filename,mimeType:document.mime,bytes:originalBytes,key:'contractId',value:contractId});
  if(!contract.contract_json)return file;
  const jsonName=folderLabel(contract.contract_json.contract_id,contractId)+'_contract.json';
  const jsonFile=await upsertDriveFile(token,{parentId,name:jsonName,mimeType:'application/json',
    bytes:Buffer.from(JSON.stringify(contract.contract_json,null,2)),key:'contractId',value:contractId});
  return {...file,jsonFile};
}
async function createCalendarReminder(payload){
  const token=await getAccessToken('calendar');
  if(!payload.invoiceId||!/^[\w-]+$/.test(payload.invoiceId))throw new Error('Invoice identifier is invalid.');
  const r=await fetch('http://127.0.0.1:'+PORT+'/api/state',{headers:{'X-BRD-App-Token':apiToken}});if(!r.ok)throw new Error('Could not read invoice details.');
  const state=await r.json(),invoice=state.invoices.find(x=>x.id===payload.invoiceId);if(!invoice||invoice.status!=='issued')throw new Error('Choose an active issued invoice before adding a payment reminder.');
  const payments=state.payments.filter(x=>x.invoice_id===invoice.id).reduce((sum,x)=>sum+x.amount,0),withheld=(invoice.withholdings||[]).reduce((sum,x)=>sum+x.amount,0),outstanding=Math.max(0,invoice.total-payments-withheld);if(!outstanding)throw new Error('This invoice is fully paid; no payment reminder is needed.');
  const client=state.clients.find(x=>x.id===invoice.client_id),allDay=invoice.due,credential=readCredential('calendar'),prior=credential.calendarEvents?.[invoice.id];
  const start=new Date(`${allDay}T09:00:00+05:30`),end=new Date(start.getTime()+30*60000),zone='Asia/Kolkata';
  const event={summary:`Invoice due · ${invoice.number||client?.name||'Client'}`,description:`Follow up on invoice ${invoice.number||''} for ${client?.name||'client'}. Outstanding amount: ${invoice.currency} ${(outstanding/100).toFixed(2)}.\n\nOpen Business Records Desk to record payment.`,start:{dateTime:start.toISOString(),timeZone:zone},end:{dateTime:end.toISOString(),timeZone:zone},reminders:{useDefault:false,overrides:[{method:'popup',minutes:60*24}]}};
  const eventUrl='https://www.googleapis.com/calendar/v3/calendars/primary/events';
  let method=prior?'PATCH':'POST';
  let response=await fetch(eventUrl+(prior?'/'+encodeURIComponent(prior):'')+'?sendUpdates=none',{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(event)});
  if(prior&&response.status===404)response=await fetch(eventUrl+'?sendUpdates=none',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(event)});
  const created=await response.json();if(!response.ok)throw new Error(created.error?.message||'Google Calendar could not add the reminder.');saveCredential({...credential,calendarEvents:{...(credential.calendarEvents||{}),[invoice.id]:created.id}},'calendar');return{id:created.id,url:created.htmlLink};
}
async function disconnectGoogle(email){const store=readAccounts(),key=String(email||'').trim().toLowerCase(),account=store.accounts[key];if(!account)throw Error('Choose a connected account.');if(account.refresh_token)await fetch('https://oauth2.googleapis.com/revoke',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:account.refresh_token})}).catch(()=>{});delete store.accounts[key];for(const purpose of Object.keys(store.assignments))if(store.assignments[purpose]===key)delete store.assignments[purpose];saveAccounts(store);accessTokens.delete(key);return gmailStatus();}
let inboxImportInFlight=null;
async function importGmailInvoices(){
 if(inboxImportInFlight)return inboxImportInFlight;
 inboxImportInFlight=(async()=>{
  const token=await getAccessToken('inbox'),state=await readState(),settings=state.settings,label=String(settings.googleInboxLabel||'Business invoices').trim(),start=String(settings.googleImportStartDate||'').trim();
  if(!label)throw Error('Enter the Gmail label to scan in Settings.');if(start&&!/^\d{4}-\d{2}-\d{2}$/.test(start))throw Error('Choose a valid import start date.');
  const allowed=String(settings.googleAllowedSenders||'').split(/[\n,;]+/).map(x=>x.trim().toLowerCase()).filter(Boolean);if(allowed.some(x=>!(/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(x))))throw Error('Check the approved sender email addresses.');
  const google=async(url)=>{const r=await fetch(url,{headers:{Authorization:'Bearer '+token}}),data=await r.json();if(!r.ok)throw Error(data.error?.message||'Gmail could not be read.');return data;};
  const labels=await google('https://gmail.googleapis.com/gmail/v1/users/me/labels'),match=(labels.labels||[]).find(x=>x.name.toLowerCase()===label.toLowerCase());if(!match)throw Error('Gmail label "'+label+'" was not found in the chosen account. Create it in Gmail and add a filter.');
  const q='has:attachment'+(start?' after:'+start.replaceAll('-','/'):'');let pageToken='',messages=[],more=false;
  do{const params=new URLSearchParams({labelIds:match.id,q,maxResults:'100'});if(pageToken)params.set('pageToken',pageToken);const list=await google('https://gmail.googleapis.com/gmail/v1/users/me/messages?'+params);messages.push(...(list.messages||[]));pageToken=list.nextPageToken||'';more=Boolean(pageToken);}while(pageToken);
  let imported=0,duplicates=0,failed=0,skipped=0;const errors=[];
  for(const item of messages){try{const msg=await google('https://gmail.googleapis.com/gmail/v1/users/me/messages/'+encodeURIComponent(item.id)+'?format=full'),from=(msg.payload?.headers||[]).find(h=>h.name.toLowerCase()==='from')?.value||'',sender=(from.match(/<([^<>]+)>/)?.[1]||from.match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/i)?.[0]||'').trim().toLowerCase();if(allowed.length&&!allowed.includes(sender)){skipped++;continue;}
   const pending=[msg.payload];while(pending.length){const part=pending.pop();if(!part)continue;pending.push(...(part.parts||[]));const name=String(part.filename||'');if(!name)continue;const ext=name.toLowerCase().split('.').pop(),mime=({'pdf':'application/pdf','jpg':'image/jpeg','jpeg':'image/jpeg','png':'image/png','webp':'image/webp'})[ext];if(!mime){skipped++;continue;}if((part.body?.size||0)>10*1024*1024){failed++;errors.push(name+': file exceeds 10 MB');continue;}let data=part.body?.data;if(!data&&part.body?.attachmentId){const att=await google('https://gmail.googleapis.com/gmail/v1/users/me/messages/'+encodeURIComponent(item.id)+'/attachments/'+encodeURIComponent(part.body.attachmentId));data=att.data;}if(!data){failed++;errors.push(name+': attachment unavailable');continue;}const bytes=Buffer.from(data,'base64url');if(!bytes.length||bytes.length>10*1024*1024){failed++;continue;}const upload=await fetch('http://127.0.0.1:'+PORT+'/api/documents',{method:'POST',headers:{'X-BRD-App-Token':apiToken,'Content-Type':'application/json'},body:JSON.stringify({name,mime,data:bytes.toString('base64')})}),uploaded=await upload.json();if(!upload.ok||uploaded.error)throw Error(uploaded.error||'Could not save document');if(uploaded.duplicate){duplicates++;const existing=state.documents.find(d=>d.id===uploaded.id);if(!existing)continue;const prior=existing.draft?JSON.parse(existing.draft):{};if(existing.draft&&!prior.local_extraction_failed)continue;}else imported++;const parsed=await fetch('http://127.0.0.1:'+PORT+'/api/extract-local',{method:'POST',headers:{'X-BRD-App-Token':apiToken,'Content-Type':'application/json'},body:JSON.stringify({id:uploaded.id})}),result=await parsed.json();if(!parsed.ok||result.error){await appPost('extraction-failed',{id:uploaded.id});failed++;errors.push(name+': saved, but extraction failed');}
  }}catch(e){failed++;errors.push('A message could not be processed: '+e.message);}}
  return{imported,duplicates,skipped,failed,more,errors:errors.slice(0,5),account:readCredential('inbox').email};
 })();try{return await inboxImportInFlight;}finally{inboxImportInFlight=null;}
}

let driveBackupInFlight=null;
async function backupToDrive(){if(driveBackupInFlight)return driveBackupInFlight;driveBackupInFlight=(async()=>{
 const token=await getAccessToken('drive'),credential=readCredential('drive');let folderId=credential.backupFolderId;
 if(!folderId){const create=await fetch('https://www.googleapis.com/drive/v3/files?fields=id',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({name:'Business Records Desk Backups',mimeType:'application/vnd.google-apps.folder'})}),folder=await create.json();if(!create.ok)throw Error(folder.error?.message||'Could not create a Drive backup folder.');folderId=folder.id;saveCredential({...credential,backupFolderId:folderId},'drive');}
 const tmp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'brd-drive-backup-'));try{const output=path.join(tmp,'backup.zip'),script=path.join(process.env.SCRIPTS_DIR,'backup_local.py');await require('node:util').promisify(require('node:child_process').execFile)('python3',[script,process.env.DATA_DIR,output],{timeout:120000,maxBuffer:1000000});const bytes=fs.readFileSync(output);if(bytes.length>250*1024*1024)throw Error('Backup exceeds the 250 MB upload limit.');const stamp=new Date().toISOString().replace(/[:.]/g,'-'),name='Accounting-backup-'+stamp+'.zip',boundary='brd-'+crypto.randomBytes(18).toString('hex'),body=Buffer.concat([Buffer.from('--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+JSON.stringify({name,mimeType:'application/zip',parents:[folderId]})+'\r\n--'+boundary+'\r\nContent-Type: application/zip\r\n\r\n'),bytes,Buffer.from('\r\n--'+boundary+'--\r\n')]);const response=await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'multipart/related; boundary='+boundary},body});const result=await response.json();if(!response.ok)throw Error(result.error?.message||'Could not upload the backup to Drive.');const current=readCredential('drive');saveCredential({...current,backupFolderId:folderId,lastBackupAt:new Date().toISOString(),lastBackupFileId:result.id},'drive');return{id:result.id,name:result.name,at:new Date().toISOString(),url:result.webViewLink||`https://drive.google.com/file/d/${encodeURIComponent(result.id)}/view`};}finally{fs.rmSync(tmp,{recursive:true,force:true});}
 })();try{return await driveBackupInFlight;}finally{driveBackupInFlight=null;}}

function makeWindow(){
  windowRef=new BrowserWindow({width:1440,height:960,minWidth:900,minHeight:640,backgroundColor:'#101114',webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,webviewTag:false}});
  windowRef.webContents.session.webRequest.onBeforeSendHeaders({urls:[`http://127.0.0.1:${PORT}/*`]},(details,callback)=>callback({requestHeaders:{...details.requestHeaders,'X-BRD-App-Token':apiToken}}));
  secureWebContents(windowRef.webContents);
  windowRef.loadURL('http://127.0.0.1:'+PORT);
}
function secureWebContents(contents){
  contents.setWindowOpenHandler(({url})=>{
    if(isAppUrl(url)){
      const child=new BrowserWindow({width:1100,height:850,minWidth:700,minHeight:550,backgroundColor:'#101114',webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,webviewTag:false,session:contents.session}});
      secureWebContents(child.webContents);child.loadURL(url);
    }else if(isSafeExternalUrl(url)||isSafeUpiUrl(url))shell.openExternal(url).catch(()=>{});
    return{action:'deny'};
  });
  contents.on('will-navigate',(event,url)=>{if(isAppUrl(url))return;event.preventDefault();if(isSafeExternalUrl(url)||isSafeUpiUrl(url))shell.openExternal(url).catch(()=>{});});
  contents.on('will-redirect',(event,url)=>{if(!isAppUrl(url))event.preventDefault();});
  contents.on('will-attach-webview',event=>event.preventDefault());
  contents.session.setPermissionRequestHandler((_webContents,_permission,callback)=>callback(false));
  contents.session.setPermissionCheckHandler(()=>false);
}
async function findOpenPort(){return new Promise((resolve,reject)=>{const probe=http.createServer();probe.once('error',reject);probe.listen(0,'127.0.0.1',()=>{const p=probe.address().port;probe.close(e=>e?reject(e):resolve(p));});});}
app.whenReady().then(async()=>{
  app.setName('Business Records Desk');
  if(!profileOverride)app.setPath('userData',path.join(app.getPath('appData'),'Business Records Desk'));
  fs.mkdirSync(app.getPath('userData'),{recursive:true,mode:0o700});
  try{fs.chmodSync(app.getPath('userData'),0o700);}catch{}
  PORT=await findOpenPort();
  process.env.PORT=String(PORT);
  process.env.DATA_DIR=path.join(app.getPath('userData'),'data');
  const scriptsDir=app.isPackaged?path.join(process.resourcesPath,'scripts'):path.join(__dirname,'..','scripts');
  process.env.SCRIPTS_DIR=scriptsDir;
  const marker=path.join(app.getPath('userData'),'data-version.txt'),currentVersion=app.getVersion(),previousVersion=fs.existsSync(marker)?fs.readFileSync(marker,'utf8').trim():'';
  if(previousVersion!==currentVersion&&fs.existsSync(path.join(process.env.DATA_DIR,'accounts.sqlite'))){const backupDir=path.join(app.getPath('userData'),'pre-update-backups');fs.mkdirSync(backupDir,{recursive:true,mode:0o700});const filename='before-'+currentVersion+'-'+new Date().toISOString().replace(/[:.]/g,'-')+'.zip';try{execFileSync('python3',[path.join(scriptsDir,'backup_local.py'),process.env.DATA_DIR,path.join(backupDir,filename)],{timeout:120000,stdio:'pipe'});}catch(error){throw new Error('A safety backup could not be created before updating your data. Your existing data has not been changed. '+String(error.stderr||error.message));}}
  process.env.BRD_DESKTOP_API_TOKEN=apiToken;
  const {server}=await import('../server.mjs');
  delete process.env.BRD_DESKTOP_API_TOKEN;
  const browserDataDir=process.env.BRD_IMPORT_BROWSER_DATA_DIR;
  if(browserDataDir){
    execFileSync('python3',[path.join(scriptsDir,'import_browser_data.py'),browserDataDir,process.env.DATA_DIR],{stdio:'inherit'});
    delete process.env.BRD_IMPORT_BROWSER_DATA_DIR;
  }
  serverRef=server;
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(PORT,'127.0.0.1',resolve);});
  fs.writeFileSync(marker,currentVersion,{mode:0o600});
  ipcMain.handle('google:import-client',trustedIpc(()=>runGoogleOperation(importGoogleClient)));
  ipcMain.handle('invoice:issue-reviewed',trustedIpc((_,payload)=>issueReviewedInvoice(payload)));
  ipcMain.handle('google:status',trustedIpc(gmailStatus));
  ipcMain.handle('google:connect',trustedIpc((_,payload)=>runGoogleOperation(()=>connectGoogle(payload))));
  ipcMain.handle('google:assign',trustedIpc((_,payload)=>runGoogleOperation(()=>assignGoogle(payload))));
  ipcMain.handle('google:import-invoices',trustedIpc(()=>runGoogleOperation(()=>importGmailInvoices())));
  ipcMain.handle('google:backup-drive',trustedIpc(()=>runGoogleOperation(()=>backupToDrive())));
  ipcMain.handle('google:disconnect',trustedIpc((_,email)=>runGoogleOperation(()=>disconnectGoogle(email))));
  ipcMain.handle('google:create-invoice-draft',trustedIpc((_,payload)=>runGoogleOperation(()=>createGmailDraft(payload))));
  ipcMain.handle('invoice:finalize-template-pdf',trustedIpc((_,payload)=>finalizeInvoicePdf(payload)));
  ipcMain.handle('google:save-invoice-drive',trustedIpc((_,payload)=>runGoogleOperation(()=>saveInvoiceToDrive(payload))));
  ipcMain.handle('google:save-contract-drive',trustedIpc((_,payload)=>runGoogleOperation(()=>saveContractToDrive(payload))));
  ipcMain.handle('google:create-calendar-reminder',trustedIpc((_,payload)=>runGoogleOperation(()=>createCalendarReminder(payload))));
  ipcMain.handle('app:open-external',trustedIpc((_,url)=>{if(typeof url==='string'&&isSafeExternalUrl(url))return shell.openExternal(url);}));
  makeWindow();
  const checkInbox=async()=>{try{const settings=(await readState()).settings;if(!settings.googleAutoImportEnabled)return;const result=await runGoogleOperation(()=>importGmailInvoices());if(result.imported||result.failed||result.more)windowRef?.webContents.send('google:inbox-sync',result);}catch(e){windowRef?.webContents.send('google:inbox-sync',{error:e.message});}};
  const checkBackup=async()=>{try{const settings=(await readState()).settings;if(!settings.googleAutoBackupEnabled)return;const last=Date.parse(readCredential('drive').lastBackupAt||'');if(Number.isFinite(last)&&Date.now()-last<24*60*60*1000)return;const result=await runGoogleOperation(()=>backupToDrive());windowRef?.webContents.send('google:backup-result',result);}catch(e){windowRef?.webContents.send('google:backup-result',{error:e.message});}};
  const checkRecurring=async()=>{
    try{const result=await appPost('recurring-invoices/generate-due',{});if(result.created)windowRef?.webContents.send('invoice:recurring-prepared',result);}
    catch(e){windowRef?.webContents.send('invoice:recurring-prepared',{error:e.message});}
  };
  setInterval(checkRecurring,30*60*1000).unref();
  setTimeout(checkInbox,5000).unref();setInterval(checkInbox,30*60*1000).unref();setTimeout(checkBackup,15000).unref();setInterval(checkBackup,60*60*1000).unref();
}).catch(error=>{dialog.showErrorBox('Could not open accounting app',String(error.message||error));app.quit();});
app.on('activate',()=>{if(BrowserWindow.getAllWindows().length===0)makeWindow();});
app.on('window-all-closed',()=>{if(process.platform!=='darwin')app.quit();});
app.on('before-quit',()=>{serverRef?.close();});
