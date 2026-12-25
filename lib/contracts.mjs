import {currency, date, minor, text} from './money.mjs';

export function clientMatches(clients, candidate) {
  const nameKey = value => text(value).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').replace(/(?:privatelimited|pvtltd|limited)$/, '');
  const email = text(candidate.email).toLowerCase();
  const name = nameKey(candidate.name);
  return clients.filter(client => (name && nameKey(client.name) === name) ||
    (email && text(client.email).toLowerCase() === email));
}

export function readContract(source) {
  if (source == null) return {};
  if (typeof source !== 'object' || Array.isArray(source) || source.schema_version !== '1.0') {
    throw Error('Choose a contract JSON file with schema version 1.0.');
  }
  const contractCurrency = source.currency ? currency(source.currency) : 'INR';
  const client = source.client || {};
  const milestones = source.milestones ?? [];
  if (!Array.isArray(milestones) || milestones.length > 100) throw Error('Check the contract milestones.');
  const seen = new Set();
  const plans = milestones.flatMap(milestone => {
    const code = text(milestone.billing_code, 80);
    const label = text(milestone.name, 240);
    const planCurrency = milestone.currency ? currency(milestone.currency) : contractCurrency;
    const rawAmount = milestone.amount_inr ?? milestone.amount;
    const amount = minor(rawAmount);
    const trigger = text(milestone.due_trigger, 500);
    if (!code || seen.has(code) || !label || amount <= 0) throw Error('Every milestone needs a unique code, name and amount.');
    seen.add(code);
    const plan = {key:code, label, amount, currency:planCurrency, trigger, invoice_number:text(milestone.invoice_number, 80), previously_billed:milestone.invoiced === true};
    if (plan.previously_billed || plan.invoice_number) return [plan];
    const parts = planCurrency === 'INR'
      ? [...trigger.matchAll(/(\d+(?:\.\d+)?)%\s+on\s+([^(/]+?)\s*\(₹\s*([\d,.]+)\)/gi)]
      : [...trigger.matchAll(/(\d+(?:\.\d+)?)%\s+on\s+([^(/]+?)\s*\(\$\s*([\d,.]+)\)/gi)];
    if (parts.length < 2) return [plan];
    const split = parts.map((part, index) => ({
      ...plan, key:code+'/'+(index+1), label:label+' · '+part[2].trim(),
      trigger:part[2].trim(), amount:minor(part[3].replaceAll(',', ''))
    }));
    if (split.reduce((sum, part) => sum + part.amount, 0) !== amount ||
        parts.reduce((sum, part) => sum + Number(part[1]), 0) !== 100) return [plan];
    return split;
  });
  return {
    name:text(client.name,200), email:text(client.accounts_email,320),
    contact_name:text(client.signatory,160), address:text(client.address,2000),
    currency:contractCurrency,
    signed_date:source.signed_date ? date(source.signed_date) : '', plans
  };
}
