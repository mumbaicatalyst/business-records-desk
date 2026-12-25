import {createHash} from 'node:crypto';
import {currency, date, minor, text} from './money.mjs';

export function financialYear(day) {
  date(day);
  const year = Number(day.slice(0, 4)), month = Number(day.slice(5, 7));
  const start = month >= 4 ? year : year - 1;
  return { start, key: `${String(start).slice(-2)}${String(start + 1).slice(-2)}`, label: `${start}-${start + 1}` };
}

export function validateInvoiceTemplate(source) {
  const html = String(source ?? '');
  if (!html || html.length > 200_000) throw new Error('Invoice template must be under 200 KB.');
  if (/<\s*(?:script|iframe|object|embed|svg|math|base|link|form|input|button|img|video|audio|source|a)\b|\bon[a-z]+\s*=|javascript\s*:|@import\b|url\s*\(|http-equiv\s*=/i.test(html)) {
    throw new Error('Invoice template contains active content or external references.');
  }
  const tokens = [...html.matchAll(/{{\s*([A-Z0-9_]+)\s*}}/g)].map(m => m[1]);
  const allowed = new Set(['BRAND_LOGO_IMG','INVOICE_NUMBER','CLIENT_NAME','CLIENT_ADDRESS','CLIENT_ATTENTION','CLIENT_EMAIL','CLIENT_GSTIN','CLIENT_PAN','CURRENCY','DUE_DATE','FINANCIAL_YEAR','GROSS_AMOUNT_FMT','SUBTOTAL_AMOUNT_FMT','GST_AMOUNT_FMT','GST_STATUS','GST_TREATMENT','VENDOR_GSTIN','NET_PAYABLE_FMT','ISSUE_DATE','LINE_ITEMS_HTML','TDS_AMOUNT_FMT','TDS_PERCENT','TDS_SECTION','TDS_CERTIFICATE','VENDOR_ADDRESS','VENDOR_EMAIL','VENDOR_PAN','VENDOR_PHONE','VENDOR_LEGAL_NAME','BUSINESS_NAME','BANK_ACCOUNT_NAME','BANK_ACCOUNT_NO','BANK_BRANCH','BANK_IFSC','BANK_NAME','UPI_ID','BILLING_CODE','BILLING_TYPE_LABEL','PROJECT_CODE','PROPOSAL_REF','SERVICE_PERIOD','INVOICE_NOTES','INVOICE_TERMS','GST_DETAILS']);
  if (tokens.some(token => !allowed.has(token)) || /{{|}}/.test(html.replace(/{{\s*[A-Z0-9_]+\s*}}/g, ''))) throw new Error('Invoice template contains an unsupported placeholder.');
  if (/<[^>]*{{|<style\b[^>]*>[^<]*{{/i.test(html)) throw new Error('Put invoice placeholders in text content.');
  return html;
}

export const gstTreatments = ['disabled','intra_state','inter_state','export','reverse_charge','manual'];
export const indiaCertificate = day => day < '2026-04-01' ? 'Form 16A' : 'Form 131';
export const invoiceDigest = bytes => createHash('sha256').update(bytes).digest('hex');

export function estimateWithholding(amount, percent) {
  const basisPoints = BigInt(minor(percent));
  if (basisPoints < 0n || basisPoints > 10000n) throw Error('Withholding rate must be between 0 and 100%.');
  return Number((BigInt(amount) * basisPoints + 5000n) / 10000n);
}

export function validateIssuedInvoice(source) {
  if (!source || source.schema_version !== '1.0' || source.status !== 'ISSUED') throw Error('Choose an issued invoice JSON v1.0.');
  if (typeof source.invoice_number !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_/-]{1,79}$/.test(source.invoice_number)) throw Error('Invoice number is invalid.');
  const day = date(source.issue_date), due = date(source.due_date);
  if (due < day) throw Error('Invoice due date cannot precede its issue date.');
  currency(source.currency);
  if (source.financial_year && ![financialYear(day).label, financialYear(day).label.slice(0, 5) + financialYear(day).label.slice(-2)].includes(source.financial_year)) throw Error('Invoice financial year disagrees with the issue date.');
  if (!source.client?.name || typeof source.client.name !== 'string') throw Error('The issued invoice must identify its client.');
  for (const party of [source.client, source.vendor, source.payment]) {
    if (party == null) continue;
    if (typeof party !== 'object' || Array.isArray(party) || Object.values(party).some(value => value != null && !['string','boolean','number'].includes(typeof value))) throw Error('Check invoice party and payment fields.');
  }
  if (!Array.isArray(source.line_items) || !source.line_items.length || source.line_items.length > 200) throw Error('Invoice JSON needs 1 to 200 service lines.');
  const lines = source.line_items.map(line => {
    if (!line || typeof (line.title || line.description) !== 'string') throw Error('Each invoice service line needs a description.');
    const description = text(line.title || line.description, 500), amount = minor(line.amount);
    if (!description || amount <= 0) throw Error('Each invoice service line needs a positive amount.');
    if (line.qty != null || line.unit_price != null) {
      if (line.qty == null || line.unit_price == null || Number(line.qty) <= 0 || convertLinePrice(line.unit_price, line.qty) !== amount) throw Error('Invoice line quantity and unit price do not reconcile.');
    }
    return {description, amount};
  });
  const totals = source.totals || {};
  const tax = minor(totals.gst_amount ?? 0), gross = minor(totals.gross_amount);
  const subtotal = lines.reduce((sum, line) => sum + line.amount, 0);
  if (tax < 0 || subtotal + tax !== gross || totals.line_subtotal != null && minor(totals.line_subtotal) !== subtotal) throw Error('Invoice line items and GST do not reconcile with gross.');
  const percent = Number(totals.tds_rate_percent ?? 0), estimate = minor(totals.tds_amount ?? 0);
  estimateWithholding(gross, percent);
  if (estimate < 0 || estimate > gross || totals.net_payable != null && minor(totals.net_payable) !== gross - estimate) throw Error('Invoice withholding and net amount do not reconcile.');
  if (source.terms != null && (!Array.isArray(source.terms) || source.terms.some(term => typeof term !== 'string'))) throw Error('Invoice terms must be an array of text.');
  return {number:source.invoice_number, day, due, lines, gross, tax, percent, estimate};
}

function convertLinePrice(price, quantity) {
  const count = String(quantity);
  if (!/^\d+(\.\d{1,6})?$/.test(count)) return NaN;
  const [integer, decimal = ''] = count.split('.');
  const millionths = BigInt(integer) * 1000000n + BigInt(decimal.padEnd(6, '0'));
  return Number((BigInt(minor(price)) * millionths + 500000n) / 1000000n);
}

export function invoiceJSON({invoice, client, settings, taxProfile, project, contract, withholding = 0, form16a = false}) {
  const fy = financialYear(invoice.date);
  const terms = JSON.parse(invoice.terms || '[]');
  const lines = JSON.parse(invoice.lines || '[]').map(line => ({title: line.description, description: line.description, qty: 1, unit_price: line.amount / 100, amount: line.amount / 100}));
  const gross = invoice.total / 100;
  const tax = taxProfile || {tdsPercent:settings.tdsPercent||0,tdsSection:settings.tdsSection||''};
  const pct = Number(tax.tdsPercent || 0);
  return {
    schema_version: '1.0', invoice_number: invoice.number, billing_code: invoice.billing_code || '', financial_year: fy.label,
    client_code: invoice.client_code || '', project_code: project?.code || '', billing_type: invoice.recurring_id ? 'RECURRING' : 'ONE_TIME',
    status: String(invoice.status || '').toUpperCase(), issue_date: invoice.date, due_date: invoice.due, service_period: invoice.service_period || null,
    reference_document: contract?.title || null, currency: invoice.currency, vendor: {brand: settings.business || '', legal_name: settings.proprietor || '', pan: settings.vendorPan || '', gstin: settings.vendorGstin || '', gst_registered: Boolean(settings.gstRegistered), address: settings.address || '', email: settings.email || '', phone: settings.phone || ''},
    client: {name: client?.name || '', attention: client?.contact_name || '', email: client?.email || '', address: client?.address || '', pan: client?.pan || '', gstin: client?.gstin || '', tax_id: client?.tax_id || ''},
    payment: {bank_name: settings.bankName || '', bank_branch: settings.bankBranch || '', account_name: settings.bankAccountName || '', account_number: settings.bankAccountNo || '', ifsc: settings.bankIfsc || '', swift: settings.bankSwift || '', upi_id: settings.upiId || ''},
    line_items: lines,
    totals: {line_subtotal: (invoice.total - (invoice.tax || 0)) / 100, gross_amount: gross, gst_amount: invoice.tax / 100 || 0, tds_rate_percent: pct, tds_section: tax.tdsSection || '', tds_amount: (invoice.tds_estimate || 0) / 100, actual_withholding: withholding / 100, form_16a_received: Boolean(form16a), net_payable: (invoice.total - (invoice.tds_estimate || 0)) / 100},
    india_tax: {gst_treatment:tax.gstTreatment || 'disabled', certificate:tax.certificate || indiaCertificate(invoice.date), withholding_basis:tax.tdsBasis || 'subtotal', place_of_supply:tax.placeOfSupply || '', sac:tax.sac || '', gst_breakdown_minor:tax.gstBreakdown || {}},
    exchange_rate: {original_currency: invoice.currency, rate: invoice.rate, date: invoice.rate_date, source: invoice.rate_source}, terms
  };
}
