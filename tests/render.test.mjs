import{test}from'node:test';import assert from'node:assert/strict';import vm from'node:vm';import{readFileSync,writeFileSync,mkdirSync}from'node:fs';
const source=readFileSync('app/app.mjs','utf8');
test('all eight screens render in both themes with an empty workspace',async()=>{
for(const theme of ['light','dark'])for(const page of ['overview','inbox','clients','proposals','invoices','expenses','subscriptions','accounts','reports','settings']){
 const s={settings:{business:'Business Records Desk',theme},clients:[],projects:[],assets:[],proposals:[],recurringInvoices:[],subscriptions:[],subscriptionPrices:[],billableExpenses:[],fx:[],expenses:[],invoices:[],payments:[],documents:[],bank:[],audit:[],journal:[]};
 const root={innerHTML:'',querySelector:()=>null,querySelectorAll:()=>[],addEventListener:()=>{}};
 const dialog={...root,open:false},toast={style:{},textContent:''};
 const context={document:{querySelector:q=>q==='#root'?root:q==='#dialog'?dialog:q==='#toast'?toast:null,querySelectorAll:()=>[],addEventListener:()=>{},documentElement:{dataset:{}}},location:{hash:'#'+page},window:{addEventListener:()=>{}},fetch:async url=>({ok:true,json:async()=>url.includes('health')?{ok:true,ai:false}:s}),Intl,Date,console,setTimeout:()=>{},URL,Blob};
 vm.runInNewContext(source,context);await new Promise(r=>setTimeout(r,5));
 assert(!root.innerHTML.includes('Cannot load the workspace'),page+': '+root.innerHTML);assert(root.innerHTML.includes('class="shell"'),page);
 if(page==='overview'){mkdirSync('tmp',{recursive:true});writeFileSync('tmp/layout-'+theme+'.html','<!doctype html><html lang="en" data-theme="'+theme+'"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Business Records Desk layout preview</title><style>'+readFileSync('app/style.css','utf8')+'</style></head><body>'+root.innerHTML+'</body></html>');}
}
});
