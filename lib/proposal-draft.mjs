import {createHash} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {currency as validCurrency, date, minor, text} from './money.mjs';
import {readContract} from './contracts.mjs';
import {STRICT_RENDER_CSP} from './security.mjs';

const brandLogoPath = fileURLToPath(new URL('../app/brand-logo.png', import.meta.url));
const brandLogoDataUri = existsSync(brandLogoPath)
  ? `data:image/png;base64,${readFileSync(brandLogoPath).toString('base64')}`
  : '';

const esc = value => String(value ?? '')
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const CURRENCY_SYMBOLS = { INR: '₹', USD: '$', EUR: '€', GBP: '£', AED: 'AED ', CAD: 'CA$', AUD: 'A$', SGD: 'S$' };
const formatMinor = (amount, currency) => {
  const major = (BigInt(amount) / 100n).toString();
  const frac = (BigInt(amount) % 100n).toString().padStart(2, '0');
  const grouped = major.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${CURRENCY_SYMBOLS[currency] || `${currency} `}${grouped}.${frac}`;
};

const decimalFromMinor = amount => {
  const whole = (BigInt(amount) / 100n).toString();
  const frac = (BigInt(amount) % 100n).toString().padStart(2, '0');
  return `${whole}.${frac}`;
};

const safeFileSlug = value =>
  String(value || 'proposal')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'proposal';

export function buildProposalDraft({
  client,
  business,
  title,
  proposal_ref = '',
  issue_date,
  valid_until,
  currency = 'INR',
  scope,
  deliverables,
  milestones,
  terms = [],
  notes = '',
  version_label = 'v1',
}) {
  if (!client?.name) throw Error('Confirmed client record is required.');
  const cleanTitle = text(title, 200);
  if (!cleanTitle) throw Error('Proposal title is required.');
  const cleanRef = text(proposal_ref, 80);
  const cleanVersion = text(version_label, 40) || 'v1';
  const issueDay = date(issue_date);
  const validDay = date(valid_until);
  if (validDay < issueDay) throw Error('Validity date cannot precede the proposal issue date.');
  const cleanCurrency = validCurrency(currency);
  const cleanScope = text(scope, 4000);
  if (!cleanScope) throw Error('Proposal scope is required.');
  if (!Array.isArray(deliverables) || deliverables.length === 0 || deliverables.length > 50) {
    throw Error('Provide 1 to 50 deliverables.');
  }
  const cleanDeliverables = deliverables.map(item => text(item, 400)).filter(Boolean);
  if (cleanDeliverables.length !== deliverables.length) {
    throw Error('Each deliverable must be non-empty text.');
  }
  if (!Array.isArray(milestones) || milestones.length === 0 || milestones.length > 50) {
    throw Error('Provide 1 to 50 fee milestones.');
  }

  const seenCodes = new Set();
  const normalizedMilestones = milestones.map(milestone => {
    const billing_code = text(milestone?.billing_code, 80);
    const name = text(milestone?.name, 240);
    const amountMinor = minor(milestone?.amount);
    const due_trigger = text(milestone?.due_trigger, 500);
    if (!billing_code) throw Error('Every milestone requires a billing_code.');
    if (seenCodes.has(billing_code)) throw Error(`Duplicate milestone billing_code: ${billing_code}`);
    if (!name) throw Error(`Milestone ${billing_code} requires a name.`);
    if (amountMinor <= 0) throw Error(`Milestone ${billing_code} requires a positive amount.`);
    seenCodes.add(billing_code);
    const formattedAmount = decimalFromMinor(amountMinor);
    return {
      billing_code,
      name,
      amount_minor: amountMinor,
      ...(cleanCurrency === 'INR' ? {amount_inr: formattedAmount} : {amount: formattedAmount, currency: cleanCurrency}),
      ...(due_trigger ? {due_trigger} : {}),
      invoiced: false,
    };
  });

  const cleanTerms = Array.isArray(terms)
    ? terms.map(term => text(term, 400)).filter(Boolean).slice(0, 20)
    : [];
  const cleanNotes = text(notes, 4000);
  const totalMinor = normalizedMilestones.reduce((sum, item) => sum + item.amount_minor, 0);

  const contract = {
    schema_version: '1.0',
    status: 'DRAFT',
    proposal_ref: cleanRef || undefined,
    version_label: cleanVersion,
    issue_date: issueDay,
    valid_until: validDay,
    currency: cleanCurrency,
    client: {
      name: text(client.name, 200),
      accounts_email: text(client.email, 320),
      signatory: text(client.contact_name, 160),
      address: text(client.address, 2000),
    },
    milestones: normalizedMilestones.map(({amount_minor, ...rest}) => rest),
  };

  // Verify compatibility with the core contract reader before rendering.
  readContract(contract);

  const businessName = text(business?.business, 200) || 'Service Provider';
  const brandLogoTag = brandLogoDataUri
    ? `<img alt="${esc(businessName)}" style="height:20px;width:auto;display:block;" src="${brandLogoDataUri}">`
    : '';
  const businessDetails = [
    text(business?.proprietor, 160),
    text(business?.email, 200),
    text(business?.phone, 50),
    text(business?.address, 500),
  ].filter(Boolean);

  const clientDetails = [
    client.contact_name ? `Attention: ${client.contact_name}` : '',
    client.email || '',
    client.address || '',
  ].filter(Boolean);

  const deliverableRows = cleanDeliverables.map(item => `<li>${esc(item)}</li>`).join('\n');
  const milestoneRows = normalizedMilestones.map(m =>
    `<tr>
      <td><code>${esc(m.billing_code)}</code></td>
      <td>${esc(m.name)}</td>
      <td>${esc(m.due_trigger || 'On confirmation')}</td>
      <td class="num">${esc(formatMinor(m.amount_minor, cleanCurrency))}</td>
    </tr>`
  ).join('\n');
  const termsBlock = cleanTerms.length
    ? `<section><h2>Terms &amp; Conditions</h2><ul>${cleanTerms.map(t => `<li>${esc(t)}</li>`).join('\n')}</ul></section>`
    : '';
  const notesBlock = cleanNotes
    ? `<section><h2>Notes</h2><p class="pre">${esc(cleanNotes)}</p></section>`
    : '';

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
${STRICT_RENDER_CSP}
<title>${esc(cleanTitle)} (${esc(cleanVersion)})</title>
<style>
  @page { size: A4; margin: 18mm; }
  body { font: 13px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #16242c; max-width: 780px; margin: 32px auto; padding: 0 24px; }
  .status { display: inline-block; font-size: 11px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: #7a4c00; background: #fff4dd; border: 1px solid #f0d090; padding: 3px 8px; border-radius: 3px; }
  header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2.5px solid #0f2438; padding-bottom: 14px; margin-bottom: 22px; gap: 24px; }
  .brand-row { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
  .brand-divider { width: 1px; height: 16px; background: #dce2e8; }
  h1 { font-size: 26px; margin: 8px 0 4px; line-height: 1.2; }
  h2 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.06em; color: #4a606c; margin: 24px 0 8px; }
  .meta { font-size: 12px; color: #4a606c; }
  .grid { display: flex; justify-content: space-between; gap: 24px; margin-bottom: 20px; }
  .party { flex: 1; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th, td { border-bottom: 1px solid #e2e8ec; padding: 9px 8px; text-align: left; vertical-align: top; }
  th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #4a606c; background: #f6f8f9; }
  .num { text-align: right; white-space: nowrap; }
  .total td { font-weight: 700; border-top: 2px solid #16242c; border-bottom: none; }
  .pre { white-space: pre-line; margin: 0; }
  ul { margin: 6px 0 0; padding-left: 18px; }
  code { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px; }
  footer { margin-top: 32px; padding-top: 12px; border-top: 1px solid #d5dde1; font-size: 11px; color: #5c717d; }
</style>
</head>
<body>
  <header>
    <div>
      ${brandLogoTag ? `<div class="brand-row">${brandLogoTag}<div class="brand-divider"></div><span class="status">Draft Proposal — Not Signed</span></div>` : `<span class="status">Draft Proposal — Not Signed</span>`}
      <h1>${esc(cleanTitle)}</h1>
      <div class="meta">${cleanRef ? `Ref: ${esc(cleanRef)} · ` : ''}Version: ${esc(cleanVersion)} · Issued: ${esc(issueDay)} · Valid until: ${esc(validDay)}</div>
    </div>
    <div style="text-align:right">
      <strong>${esc(businessName)}</strong>
      <div class="meta">${businessDetails.map(esc).join('<br>')}</div>
    </div>
  </header>

  <div class="grid">
    <div class="party">
      <h2>Prepared For</h2>
      <strong>${esc(client.name)}</strong>
      <div class="meta">${clientDetails.map(esc).join('<br>')}</div>
    </div>
    <div class="party">
      <h2>Summary</h2>
      <div class="meta">Currency: ${esc(cleanCurrency)}<br>Total Fee: <strong>${esc(formatMinor(totalMinor, cleanCurrency))}</strong><br>Milestones: ${normalizedMilestones.length}</div>
    </div>
  </div>

  <section>
    <h2>Scope</h2>
    <p class="pre">${esc(cleanScope)}</p>
  </section>

  <section>
    <h2>Deliverables</h2>
    <ul>
      ${deliverableRows}
    </ul>
  </section>

  <section>
    <h2>Fees &amp; Milestones</h2>
    <table>
      <thead>
        <tr>
          <th>Billing Code</th>
          <th>Milestone</th>
          <th>Trigger</th>
          <th class="num">Amount (${esc(cleanCurrency)})</th>
        </tr>
      </thead>
      <tbody>
        ${milestoneRows}
        <tr class="total">
          <td colspan="3">Total Proposed Fee</td>
          <td class="num">${esc(formatMinor(totalMinor, cleanCurrency))}</td>
        </tr>
      </tbody>
    </table>
  </section>

  ${termsBlock}
  ${notesBlock}

  <footer>
    Draft proposal generated locally (${esc(cleanVersion)}). This document is not an invoice and does not recognise revenue. Review and confirm all details before sending or marking signed.
  </footer>
</body>
</html>
`;

  const bytes = Buffer.from(html, 'utf8');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const filename = `${safeFileSlug(cleanRef || cleanTitle)}-${safeFileSlug(cleanVersion)}.html`;

  return {
    title: cleanTitle,
    version_label: cleanVersion,
    proposal_ref: cleanRef || null,
    filename,
    html,
    data_base64: bytes.toString('base64'),
    sha256,
    currency: cleanCurrency,
    total_minor: totalMinor,
    contract,
  };
}
