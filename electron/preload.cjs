const {contextBridge,ipcRenderer}=require('electron');

contextBridge.exposeInMainWorld('desktop',Object.freeze({
  issueReviewedInvoice:payload=>ipcRenderer.invoke('invoice:issue-reviewed',payload),
  importGoogleClient:()=>ipcRenderer.invoke('google:import-client'),
  getGoogleStatus:()=>ipcRenderer.invoke('google:status'),
  connectGoogle:payload=>ipcRenderer.invoke('google:connect',payload),
  assignGoogle:payload=>ipcRenderer.invoke('google:assign',payload),
  importGmailInvoices:()=>ipcRenderer.invoke('google:import-invoices'),
  backupToDrive:()=>ipcRenderer.invoke('google:backup-drive'),
  onBackupResult:handler=>{if(typeof handler==='function')ipcRenderer.on('google:backup-result',(_event,result)=>handler(result));},
  onRecurringPrepared:handler=>{if(typeof handler==='function')ipcRenderer.on('invoice:recurring-prepared',(_event,result)=>handler(result));},
  onInboxSync:handler=>{if(typeof handler!=='function')return;ipcRenderer.on('google:inbox-sync',(_event,result)=>handler(result));},
  disconnectGoogle:email=>ipcRenderer.invoke('google:disconnect',email),
  createInvoiceDraft:payload=>ipcRenderer.invoke('google:create-invoice-draft',payload),
  saveInvoiceToDrive:payload=>ipcRenderer.invoke('google:save-invoice-drive',payload),
  finalizeInvoicePdf:payload=>ipcRenderer.invoke('invoice:finalize-template-pdf',payload),
  saveContractToDrive:payload=>ipcRenderer.invoke('google:save-contract-drive',payload),
  createCalendarReminder:payload=>ipcRenderer.invoke('google:create-calendar-reminder',payload),
  openExternal:url=>ipcRenderer.invoke('app:open-external',url)
}));
