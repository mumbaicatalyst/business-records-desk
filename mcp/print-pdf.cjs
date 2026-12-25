const {app,BrowserWindow,session}=require('electron');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'accounting-mcp-print-'));
app.setPath('userData',profile);
app.disableHardwareAcceleration();
// Keep Electron alive until the complete PDF has drained into the pipe.
app.on('window-all-closed',()=>{});
let html='';
process.stdin.setEncoding('utf8');
process.stdin.on('data',chunk=>{html+=chunk;if(html.length>2_000_000)process.exit(1);});
process.stdin.on('end',async()=>{
 try{
  await app.whenReady();
  const isolated=session.fromPartition('invoice-'+crypto.randomUUID());
  isolated.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','file://*/*']},(_details,done)=>done({cancel:true}));
  const window=new BrowserWindow({show:false,webPreferences:{session:isolated,sandbox:true,contextIsolation:true,nodeIntegration:false,javascript:false}});
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',event=>event.preventDefault());
  window.webContents.on('will-redirect',event=>event.preventDefault());
  await window.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
  const pdf=await window.webContents.printToPDF({pageSize:'A4',printBackground:true,preferCSSPageSize:true});
  window.destroy();
  process.stdout.write(pdf,()=>app.quit());
 }catch(error){console.error('Invoice PDF generation failed:',error.message);app.exit(1);}
});
app.on('will-quit',()=>{try{fs.rmSync(profile,{recursive:true,force:true});}catch{}});
