export function minor(value) {
  const s=String(value??'').trim();
  if(!/^-?\d+(\.\d{1,2})?$/.test(s)) throw Error('Enter a money amount with at most two decimals.');
  const neg=s.startsWith('-'),[a,b='']=s.replace('-','').split('.');
  const n=Number(BigInt(a)*100n+BigInt(b.padEnd(2,'0')));
  if(!Number.isSafeInteger(n)||Math.abs(n)>1e12) throw Error('Amount exceeds supported range.');
  return neg?-n:n;
}
export function convert(amount,rate) {
  if(!Number.isSafeInteger(amount)) throw Error('Invalid amount.');
  const s=String(rate??''); if(!/^\d+(\.\d{1,6})?$/.test(s)||Number(s)<=0) throw Error('A positive exchange rate is required.');
  const [a,b='']=s.split('.'); const r=BigInt(a)*1000000n+BigInt(b.padEnd(6,'0'));
  const abs=BigInt(Math.abs(amount)); const n=Number((abs*r+500000n)/1000000n)*(amount<0?-1:1);
  if(!Number.isSafeInteger(n)||Math.abs(n)>1e14)throw Error('Converted amount exceeds supported range.');return n;
}
export function validateAllocations(lines,total,clientIds,projects=[]) {
  if(!Array.isArray(lines)||!lines.length)throw Error('Add at least one allocation, including overhead if applicable.');
  const out=lines.map(l=>({client_id:l.client_id||null,project_id:l.project_id||null,amount:minor(l.amount)}));
  if(out.some(l=>l.amount<0||l.client_id&&!clientIds.includes(l.client_id)))throw Error('Invalid allocation.');
  if(out.some(l=>l.project_id&&(!l.client_id||!projects.some(p=>p.id===l.project_id&&p.client_id===l.client_id))))throw Error('Choose a project that belongs to the allocated client.');
  if(out.reduce((a,l)=>a+l.amount,0)!==total)throw Error('Allocations must equal the full expense amount.');return out;
}
export function date(value){if(!/^\d{4}-\d{2}-\d{2}$/.test(value||'')||new Date(value+'T00:00:00Z').toISOString().slice(0,10)!==value)throw Error('Use a valid date.');return value;}
export const SUPPORTED_CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'CAD', 'AUD', 'SGD'];
export function currency(v){if(!SUPPORTED_CURRENCIES.includes(v))throw Error(`Choose a supported currency (${SUPPORTED_CURRENCIES.join(', ')}).`);return v;}
export function text(v,max=500){return String(v??'').trim().slice(0,max);}
export function balanced(lines){if(lines.some(l=>!Number.isSafeInteger(l.amount)))throw Error('Journal amounts must be integers.');if(lines.reduce((s,l)=>s+l.amount,0)!==0)throw Error('Journal does not balance.');return lines;}
export function apportion(total,weights){const sum=weights.reduce((a,w)=>a+BigInt(w),0n);if(sum<=0n)throw Error('Positive allocation weights required.');const parts=weights.map((w,i)=>({i,n:Number(BigInt(total)*BigInt(w)/sum),r:BigInt(total)*BigInt(w)%sum}));let remaining=total-parts.reduce((s,p)=>s+p.n,0);const ranked=[...parts].sort((a,b)=>a.r===b.r?a.i-b.i:a.r>b.r?-1:1);for(let j=0;j<remaining;j++)ranked[j%ranked.length].n++;return parts.map(p=>p.n);}
