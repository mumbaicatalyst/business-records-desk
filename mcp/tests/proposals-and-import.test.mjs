import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {ElicitRequestSchema} from '@modelcontextprotocol/sdk/types.js';

const syntheticPdf = (label = 'Synthetic Issued Invoice') => {
  const body = `BT /F1 12 Tf 72 720 Td (${label}) Tj ET`;
  const pdf = `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n4 0 obj << /Length ${body.length} >> stream\n${body}\nendstream endobj\n5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
};

async function openClient(dir, onElicit) {
  const client = new Client({name:'proposals-import-test',version:'1.0.0'},{capabilities:{elicitation:{form:{}}}});
  client.setRequestHandler(ElicitRequestSchema, onElicit || (async () => ({action:'accept',content:{confirm:true}})));
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [resolve('server.mjs')],
    env: {...process.env, MUMBAI_MCP_DATA_DIR: dir},
    stderr: 'pipe',
  }));
  const call = async (name, args) => {
    const r = await client.callTool({name, arguments: args});
    assert(!r.isError, `${name} failed: ${JSON.stringify(r)}`);
    return JSON.parse(r.content[0].text);
  };
  const callErr = async (name, args) => {
    const r = await client.callTool({name, arguments: args});
    assert.equal(r.isError, true, `${name} should have failed`);
    return r.content[0].text;
  };
  return {client, call, callErr};
}

test('create_proposal_draft handles retries, versions, validation, milestone linkage and stays unsigned', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'accounting-mcp-proposal-'));
  let session;
  try {
    session = await openClient(dir);
    const {client, call, callErr} = session;

    const tools = await client.listTools();
    const holdsTool = tools.tools.find(t => t.name === 'list_invoice_number_holds');
    assert.equal(holdsTool?.annotations?.readOnlyHint, true);

    const customer = await call('create_client', {
      request_key: 'prop-client-1',
      name: 'Acme Synthetic Labs Pvt Ltd',
      email: 'accounts@acme-synthetic.test',
    });

    const baseArgs = {
      request_key: 'prop-draft-v1',
      client_id: customer.id,
      title: 'Website & Automation Scope',
      proposal_ref: 'PROP-2627-01',
      version_label: 'v1',
      issue_date: '2026-12-01',
      valid_until: '2026-12-31',
      currency: 'INR',
      scope: 'Design, build, and deploy a synthetic test portal.',
      deliverables: ['Design prototype', 'Deployed site'],
      milestones: [
        {billing_code: 'M1', name: 'Kickoff', amount: '50000.00', due_trigger: 'On sign-off'},
        {billing_code: 'M2', name: 'Launch', amount: '75000.00', due_trigger: 'On delivery'},
      ],
      terms: ['Valid for 30 days', 'Taxes extra if applicable'],
      notes: 'Synthetic test proposal',
    };

    const v1 = await call('create_proposal_draft', baseArgs);
    assert.equal(v1.signed, false);
    assert.equal(v1.total_minor, 12500000);
    assert.ok(v1.document_id);
    assert.equal(v1.contract.schema_version, '1.0');
    assert.equal(v1.contract.milestones.length, 2);

    // Retry with same request_key returns identical result
    const replay = await call('create_proposal_draft', baseArgs);
    assert.equal(replay.id, v1.id);
    assert.equal(replay.sha256, v1.sha256);

    // Unsigned proposal must NOT appear in action centre billing candidates or create invoices
    const status = await call('workspace_status', {});
    assert.equal(status.invoices, 0);
    assert.equal(status.contracts, 1);
    const briefing = await call('financial_action_centre', {days: 30});
    assert.equal(briefing.invoice.count, 0);

    // Changed version creates a new preserved record with distinct hash
    const v2 = await call('create_proposal_draft', {
      ...baseArgs,
      request_key: 'prop-draft-v2',
      version_label: 'v2',
      milestones: [
        {billing_code: 'M1', name: 'Kickoff', amount: '60000.00', due_trigger: 'On sign-off'},
        {billing_code: 'M2', name: 'Launch', amount: '80000.00', due_trigger: 'On delivery'},
      ],
    });
    assert.notEqual(v2.id, v1.id);
    assert.notEqual(v2.sha256, v1.sha256);
    assert.equal(v2.total_minor, 14000000);

    const statusAfter = await call('workspace_status', {});
    assert.equal(statusAfter.contracts, 2);

    // HTML document is retrievable and inert
    const doc = await call('read_document', {document_id: v1.document_id});
    const html = Buffer.from(doc.data_base64, 'base64').toString('utf8');
    assert.match(html, /Draft Proposal/);
    assert.doesNotMatch(html, /<script/i);
    assert.equal(doc.sha256, v1.sha256);

    // Duplicate billing_code rejected
    await callErr('create_proposal_draft', {
      ...baseArgs,
      request_key: 'prop-bad-dup',
      milestones: [
        {billing_code: 'M1', name: 'A', amount: '1000.00'},
        {billing_code: 'M1', name: 'B', amount: '2000.00'},
      ],
    });

    // valid_until before issue_date rejected
    await callErr('create_proposal_draft', {
      ...baseArgs,
      request_key: 'prop-bad-date',
      issue_date: '2026-12-20',
      valid_until: '2026-12-10',
    });

    // Linking an unsigned draft proposal milestone to an invoice draft MUST be blocked
    const linkErr = await callErr('create_invoice_draft', {
      request_key: 'prop-inv-m1-unsigned',
      client_id: customer.id,
      date: '2026-12-10',
      due: '2026-12-25',
      currency: 'INR',
      contract_id: v1.id,
      plan_key: 'M1',
      lines: [{description: 'Kickoff milestone', amount: '50000.00'}],
    });
    assert.match(linkErr, /milestone|signed/i);

    // Re-archiving the same draft bytes with signed=true marks it signed instead of silently no-oping
    const signedSame = await call('archive_proposal', {
      request_key: 'prop-sign-same',
      client_id: customer.id,
      title: 'Website & Automation Scope (v1)',
      filename: v1.filename,
      data_base64: doc.data_base64,
      contract: {...v1.contract, status: 'SIGNED', signed_date: '2026-12-05'},
      signed: true,
    });
    assert.equal(signedSame.id, v1.id);
    assert.equal(signedSame.signed, true);
    assert.equal(signedSame.updated, true);

    // Now linking M1 milestone to an invoice draft succeeds
    const invM1 = await call('create_invoice_draft', {
      request_key: 'prop-inv-m1-signed',
      client_id: customer.id,
      date: '2026-12-10',
      due: '2026-12-25',
      currency: 'INR',
      contract_id: v1.id,
      plan_key: 'M1',
      lines: [{description: 'Kickoff milestone', amount: '50000.00'}],
    });
    assert.ok(invM1.id);

    // mark_proposal_signed marks v2 signed with a separate countersigned PDF without overwriting v2 HTML or polluting receipt queue
    const signedPdf = syntheticPdf('Countersigned v2 Proposal');
    const marked = await call('mark_proposal_signed', {
      request_key: 'prop-mark-v2-signed',
      contract_id: v2.id,
      signed_date: '2026-12-06',
      signer: 'Priya Mehta',
      filename: 'website-scope-v2-signed.pdf',
      data_base64: signedPdf.toString('base64'),
    });
    assert.equal(marked.id, v2.id);
    assert.equal(marked.signed, true);
    assert.ok(marked.signed_document_id);
    assert.notEqual(marked.signed_document_id, v2.document_id);

    // Original draft HTML bytes are preserved AND countersigned PDF is NOT in receipt review queue
    const origV2Doc = await call('read_document', {document_id: v2.document_id});
    assert.equal(origV2Doc.sha256, v2.sha256);
    const queue = await call('receipt_review_queue', {});
    assert.equal(queue.items.length, 0);

    // USD proposals work end-to-end: draft -> mark_proposal_signed -> action centre (USD) -> USD invoice draft
    const usClient = await call('create_client', {
      request_key: 'prop-client-us',
      name: 'Delta Synthetic LLC',
      email: 'finance@delta.test',
    });
    const usdProp = await call('create_proposal_draft', {
      request_key: 'prop-usd-v1',
      client_id: usClient.id,
      title: 'US AI Advisory',
      proposal_ref: 'PROP-US-01',
      version_label: 'v1',
      issue_date: '2026-12-01',
      valid_until: '2026-12-31',
      currency: 'USD',
      scope: 'Advisory and implementation.',
      deliverables: ['Architecture spec'],
      milestones: [{billing_code: 'US-M1', name: 'Phase 1', amount: '2500.00', due_trigger: 'On sign-off'}],
    });
    assert.equal(usdProp.currency, 'USD');
    assert.equal(usdProp.total_minor, 250000);
    await call('mark_proposal_signed', {
      request_key: 'prop-usd-sign',
      contract_id: usdProp.id,
      signed_date: '2026-12-07',
    });
    const facUsd = await call('financial_action_centre', {days: 30});
    const usdCandidate = facUsd.invoice.items.find(i => i.id === usdProp.id);
    assert.equal(usdCandidate?.currency, 'USD');
    assert.equal(usdCandidate?.amount_minor, 250000);

    // Wrong currency (INR) against USD milestone is rejected
    await callErr('create_invoice_draft', {
      request_key: 'prop-usd-wrong-curr',
      client_id: usClient.id,
      date: '2026-12-10',
      due: '2026-12-25',
      currency: 'INR',
      contract_id: usdProp.id,
      plan_key: 'US-M1',
      lines: [{description: 'Phase 1', amount: '2500.00'}],
    });
    // Matching USD currency succeeds
    const usdInv = await call('create_invoice_draft', {
      request_key: 'prop-usd-right-curr',
      client_id: usClient.id,
      date: '2026-12-10',
      due: '2026-12-25',
      currency: 'USD',
      rate: '85.00',
      rateDate: '2026-12-10',
      rateSource: 'RBI reference',
      contract_id: usdProp.id,
      plan_key: 'US-M1',
      lines: [{description: 'Phase 1', amount: '2500.00'}],
    });
    assert.ok(usdInv.id);
  } finally {
    if (session?.client) await session.client.close();
    rmSync(dir, {recursive: true, force: true});
  }
});

test('import_issued_invoice requires approval, preserves bytes, blocks conflicts and handles retries', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'accounting-mcp-hist-'));
  let allow = false;
  let session;
  try {
    session = await openClient(dir, async () =>
      allow ? {action: 'accept', content: {confirm: true}} : {action: 'decline'}
    );
    const {call, callErr} = session;

    const customer = await call('create_client', {
      request_key: 'hist-client-1',
      name: 'Beta Synthetic Corp',
      email: 'ap@beta-synthetic.test',
    });

    const pdf = syntheticPdf('MC-2627-099');
    const pdfHash = createHash('sha256').update(pdf).digest('hex');
    const invoiceObj = {
      schema_version: '1.0',
      status: 'ISSUED',
      invoice_number: 'MC-2627-099',
      financial_year: '2026-2027',
      issue_date: '2026-11-01',
      due_date: '2026-11-15',
      currency: 'INR',
      client: {name: 'Beta Synthetic Corp', email: 'ap@beta-synthetic.test'},
      vendor: {brand: 'Synthetic Studio'},
      line_items: [{title: 'Historical advisory', qty: 1, unit_price: 25000, amount: 25000}],
      totals: {line_subtotal: 25000, gst_amount: 0, gross_amount: 25000, tds_rate_percent: 0, tds_amount: 0, net_payable: 25000},
      terms: ['Historical record'],
    };
    const invoiceJson = JSON.stringify(invoiceObj, null, 2);

    // Declined human approval must block import
    const declined = await callErr('import_issued_invoice', {
      request_key: 'hist-import-1',
      client_id: customer.id,
      invoice_json: invoiceJson,
      pdf_base64: pdf.toString('base64'),
    });
    assert.match(declined, /not approved/i);
    assert.equal((await call('workspace_status', {})).invoices, 0);

    // Malformed PDF rejected before prompt
    allow = true;
    const badPdf = await callErr('import_issued_invoice', {
      request_key: 'hist-bad-pdf',
      client_id: customer.id,
      invoice_json: invoiceJson,
      pdf_base64: Buffer.from('not-a-pdf').toString('base64'),
    });
    assert.match(badPdf, /PDF/i);

    // Approved import succeeds and retains exact PDF + JSON
    const imported = await call('import_issued_invoice', {
      request_key: 'hist-import-1',
      client_id: customer.id,
      invoice_json: invoiceJson,
      pdf_base64: pdf.toString('base64'),
    });
    assert.equal(imported.number, 'MC-2627-099');
    assert.equal((await call('workspace_status', {})).invoices, 1);

    const retainedPdf = await call('read_issued_invoice_copy', {invoice_id: imported.id, format: 'pdf'});
    const retainedHash = createHash('sha256').update(Buffer.from(retainedPdf.data_base64, 'base64')).digest('hex');
    assert.equal(retainedHash, pdfHash);

    const retainedJson = await call('read_issued_invoice_copy', {invoice_id: imported.id, format: 'json'});
    assert.equal(Buffer.from(retainedJson.data_base64, 'base64').toString('utf8'), invoiceJson);

    // Retry with same request_key returns original result (no duplicate revenue)
    const retry = await call('import_issued_invoice', {
      request_key: 'hist-import-1',
      client_id: customer.id,
      invoice_json: invoiceJson,
      pdf_base64: pdf.toString('base64'),
    });
    assert.equal(retry.id, imported.id);
    assert.equal((await call('workspace_status', {})).invoices, 1);

    // Conflicting invoice with same number under a new key is rejected
    const conflictJson = JSON.stringify({
      ...invoiceObj,
      line_items: [{title: 'Changed amount', qty: 1, unit_price: 99999, amount: 99999}],
      totals: {line_subtotal: 99999, gst_amount: 0, gross_amount: 99999, tds_rate_percent: 0, tds_amount: 0, net_payable: 99999},
    });
    await callErr('import_issued_invoice', {
      request_key: 'hist-import-conflict',
      client_id: customer.id,
      invoice_json: conflictJson,
      pdf_base64: pdf.toString('base64'),
    });
  } finally {
    if (session?.client) await session.client.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
