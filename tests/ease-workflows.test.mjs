import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync('app/app.mjs','utf8');
const piece=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
test('attention list gives direct actions for real records',()=>{
 const state={invoices:[{id:'i1',client_id:'c',status:'draft',total:1000,currency:'INR'}],expenses:[{id:'e1',vendor:'Cloud vendor',paid:false,amount:2000,currency:'INR'}],documents:[],subscriptions:[],billableExpenses:[],recurringInvoices:[]};
 const ctx={state,recurringError:'',today:()=> '2026-11-18',status:()=>'',client:()=> 'Example client',money:x=>String(x),paid:()=>0,isDocumentLinked:()=>false,esc:String,panel:(x,y)=>y,Date};vm.createContext(ctx);vm.runInContext(piece('function todayActions()','function overview()'),ctx);const html=ctx.todayActions();assert.match(html,/Example client/);assert.match(html,/data-edit-invoice="i1"/);assert.match(html,/data-bill="e1"/);
});
test('expense form only presents exchange fields for USD',()=>{
 const ctx={state:{clients:[]},today:()=> '2026-11-18',esc:String,field:(label,name)=>`<input name="${name}">`,options:()=>'',categories:[],assetClasses:{},allocationRow:()=>''};vm.createContext(ctx);vm.runInContext(piece('function expenseForm(', 'function review()'),ctx);assert.match(ctx.expenseForm({currency:'INR'}),/class="full expense-exchange" hidden/);assert.doesNotMatch(ctx.expenseForm({currency:'USD'}),/class="full expense-exchange" hidden/);
});
