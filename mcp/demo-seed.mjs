/**
 * Seeds a realistic synthetic demo workspace (fictional company, clients, invoices,
 * expenses, recurring retainer, and subscription) so first-time users can explore
 * the MCP tools and Apache ECharts Analytics Dashboard immediately via `--demo`.
 *
 * Defaults to US (`USD`, calendar year). Pass `{ country: "IN" }` (or `--country IN`)
 * to seed the India (`INR`, FY Apr-Mar, TDS/GST) demo instead.
 */
export async function seedDemoWorkspace(api, { country = process.env.BRD_DEMO_COUNTRY || "US" } = {}) {
  const state = await api("GET", "/api/state");
  if (state.clients.length > 0 || state.invoices.length > 0) return;

  const issueDemoInvoice = async (draftBody) => {
    const draft = await api("POST", "/api/invoice-drafts", draftBody);
    const rev = await api("POST", "/api/invoice-review", { id: draft.id });
    return api("POST", "/api/invoice-issue", { id: draft.id, approval: rev.approval });
  };

  if (String(country).toUpperCase() === "IN") {
    await api("POST", "/api/workspace/setup", {
      business: "Northstar Studio India (Demo)",
      proprietor: "Alex Rivera",
      email: "billing@northstar-demo.example",
      address: "120 Market Street, Suite 400, Bengaluru",
      baseCurrency: "INR",
      taxJurisdiction: "IN",
      invoicePrefix: "NS",
      numbering: "financial_year",
      invoiceTemplate: "classic",
    });

    const c1 = await api("POST", "/api/clients", {
      name: "Acme Robotics Pvt Ltd",
      email: "ap@acme-robotics.example",
      contact_name: "Meera Shah",
      payment_due_days: 15,
      tds_section: "194J",
      tds_percent: 10,
    });
    const c2 = await api("POST", "/api/clients", {
      name: "Harbor Logistics LLC",
      email: "finance@harbor-demo.example",
      contact_name: "Jordan Lee",
      payment_due_days: 14,
    });
    const c3 = await api("POST", "/api/clients", {
      name: "Verdant Foods India",
      email: "accounts@verdant-demo.example",
      contact_name: "Rohan Desai",
      payment_due_days: 15,
    });

    const p1 = await api("POST", "/api/projects", {
      client_id: c1.id,
      name: "AI Support Automation",
      currency: "INR",
      billing_type: "fixed_fee",
      start_date: "2026-09-01",
    });

    const inv1 = await issueDemoInvoice({
      client_id: c1.id,
      project_id: p1.id,
      date: "2026-09-10",
      due: "2026-09-25",
      currency: "INR",
      rate: "1",
      lines: [{ description: "Discovery & Architecture Sprint", amount: "120000.00" }],
    });
    await api("POST", "/api/payments", {
      invoice_id: inv1.id,
      date: "2026-09-22",
      amount: "108000.00",
      reference: "NEFT-DEMO-001",
    });
    await api("POST", "/api/invoice-withholding", {
      invoice_id: inv1.id,
      date: "2026-09-22",
      amount: "12000.00",
      section: "194J",
      certificate_type: "Form 16A",
      form16a_received: true,
      form16a_reference: "TRACES-DEMO-Q2",
    });

    const inv2 = await issueDemoInvoice({
      client_id: c2.id,
      date: "2026-10-12",
      due: "2026-10-26",
      currency: "USD",
      rate: "84.50",
      rateDate: "2026-10-12",
      rateSource: "RBI reference rate",
      lines: [{ description: "Workflow Automation Advisory (USD)", amount: "2000.00" }],
    });
    await api("POST", "/api/payments", {
      invoice_id: inv2.id,
      date: "2026-10-24",
      amount: "1975.00",
      bank_charges: "25.00",
      rate: "84.80",
      rate_date: "2026-10-24",
      rate_source: "Bank wire credit advice",
      reference: "SWIFT-DEMO-002",
    });

    await issueDemoInvoice({
      client_id: c3.id,
      date: "2026-11-05",
      due: "2026-11-20",
      currency: "INR",
      rate: "1",
      lines: [{ description: "Brand Portal & Analytics Setup", amount: "75000.00" }],
    });

    await issueDemoInvoice({
      client_id: c1.id,
      project_id: p1.id,
      date: "2026-12-15",
      due: "2026-12-30",
      currency: "INR",
      rate: "1",
      lines: [{ description: "Phase 2 Launch Milestone", amount: "150000.00" }],
    });

    await api("POST", "/api/expenses", {
      vendor: "Cloudflare",
      description: "Edge hosting & DNS",
      category: "Hosting",
      date: "2026-10-05",
      currency: "USD",
      amount: "45.00",
      rate: "84.50",
      rateDate: "2026-10-05",
      rateSource: "Card statement",
      paid: true,
      paid_date: "2026-10-05",
      allocations: [{ client_id: c1.id, project_id: p1.id, amount: "45.00" }],
    });
    await api("POST", "/api/expenses", {
      vendor: "Google Workspace",
      description: "Business email & Drive",
      category: "Software",
      date: "2026-11-02",
      currency: "INR",
      amount: "2400.00",
      rate: "1",
      paid: true,
      paid_date: "2026-11-02",
      allocations: [{ amount: "2400.00" }],
    });
    await api("POST", "/api/expenses", {
      vendor: "Anthropic / OpenAI",
      description: "AI model usage",
      category: "AI tools",
      date: "2026-12-03",
      currency: "USD",
      amount: "180.00",
      rate: "85.00",
      rateDate: "2026-12-03",
      rateSource: "Card statement",
      paid: true,
      paid_date: "2026-12-03",
      allocations: [{ amount: "180.00" }],
    });

    await api("POST", "/api/recurring-invoices", {
      name: "Monthly Support Retainer",
      client_id: c1.id,
      project_id: p1.id,
      currency: "INR",
      frequency: "monthly",
      start_date: "2026-12-01",
      due_days: 15,
      lines: [{ description: "Monthly AI & Web Retainer", amount: "35000.00" }],
      auto_prepare: false,
    });
    await api("POST", "/api/subscriptions/save", {
      name: "Cloud & AI Stack",
      vendor: "Cloudflare + Workspace",
      category: "Software",
      currency: "INR",
      amount: "8500.00",
      frequency: "monthly",
      next_renewal: "2027-01-05",
      active: true,
    });
    return;
  }

  // Default: US LLC demo workspace (USD, calendar year)
  await api("POST", "/api/workspace/setup", {
    business: "Northstar Studio LLC (Demo)",
    proprietor: "Alex Rivera",
    email: "billing@northstar-demo.example",
    address: "120 Market Street, Suite 400, San Francisco, CA 94105",
    baseCurrency: "USD",
    taxJurisdiction: "US",
    invoicePrefix: "NS",
    numbering: "calendar_year",
    invoiceTemplate: "classic",
  });

  const c1 = await api("POST", "/api/clients", {
    name: "Acme Robotics Inc",
    email: "ap@acme-robotics.example",
    contact_name: "Maya Lin",
    payment_due_days: 15,
  });
  const c2 = await api("POST", "/api/clients", {
    name: "Harbor Logistics Ltd",
    email: "finance@harbor-uk.example",
    contact_name: "Oliver Grant",
    payment_due_days: 14,
  });
  const c3 = await api("POST", "/api/clients", {
    name: "Verdant Foods Corp",
    email: "accounts@verdant-demo.example",
    contact_name: "Elena Brooks",
    payment_due_days: 15,
  });

  const p1 = await api("POST", "/api/projects", {
    client_id: c1.id,
    name: "AI Support Automation",
    currency: "USD",
    billing_type: "fixed_fee",
    start_date: "2026-07-01",
  });

  // Settled July invoice
  const inv0 = await issueDemoInvoice({
    client_id: c3.id,
    date: "2026-07-14",
    due: "2026-07-29",
    currency: "USD",
    rate: "1",
    lines: [{ description: "Operations Audit & Data Pipeline", amount: "9500.00" }],
  });
  await api("POST", "/api/payments", {
    invoice_id: inv0.id,
    date: "2026-07-25",
    amount: "9500.00",
    reference: "ACH-DEMO-001",
  });

  // Settled Sept invoice
  const inv1 = await issueDemoInvoice({
    client_id: c1.id,
    project_id: p1.id,
    date: "2026-09-10",
    due: "2026-09-25",
    currency: "USD",
    rate: "1",
    lines: [{ description: "Discovery & Architecture Sprint", amount: "14500.00" }],
  });
  await api("POST", "/api/payments", {
    invoice_id: inv1.id,
    date: "2026-09-22",
    amount: "14500.00",
    reference: "ACH-DEMO-002",
  });

  // Settled Oct UK GBP export invoice (with wire fee split & FX rate)
  const inv2 = await issueDemoInvoice({
    client_id: c2.id,
    date: "2026-10-12",
    due: "2026-10-26",
    currency: "GBP",
    rate: "1.28",
    rateDate: "2026-10-12",
    rateSource: "Federal Reserve H.10",
    lines: [{ description: "Workflow Automation Advisory (GBP)", amount: "6000.00" }],
  });
  await api("POST", "/api/payments", {
    invoice_id: inv2.id,
    date: "2026-10-24",
    amount: "5965.00",
    bank_charges: "35.00",
    rate: "1.29",
    rate_date: "2026-10-24",
    rate_source: "Wire credit advice",
    reference: "WIRE-DEMO-003",
  });

  // Overdue Nov invoice
  await issueDemoInvoice({
    client_id: c3.id,
    date: "2026-11-05",
    due: "2026-11-20",
    currency: "USD",
    rate: "1",
    lines: [{ description: "Customer Portal & Analytics Setup", amount: "8400.00" }],
  });

  // Current Dec invoice
  await issueDemoInvoice({
    client_id: c1.id,
    project_id: p1.id,
    date: "2026-12-15",
    due: "2026-12-30",
    currency: "USD",
    rate: "1",
    lines: [{ description: "Phase 2 Launch Milestone", amount: "11200.00" }],
  });

  // Operating expenses (USD)
  await api("POST", "/api/expenses", {
    vendor: "Cloudflare",
    description: "Edge hosting & Workers",
    category: "Hosting",
    date: "2026-09-05",
    currency: "USD",
    amount: "240.00",
    rate: "1",
    paid: true,
    paid_date: "2026-09-05",
    allocations: [{ client_id: c1.id, project_id: p1.id, amount: "240.00" }],
  });
  await api("POST", "/api/expenses", {
    vendor: "Google Workspace",
    description: "Business email & Drive",
    category: "Software",
    date: "2026-10-02",
    currency: "USD",
    amount: "180.00",
    rate: "1",
    paid: true,
    paid_date: "2026-10-02",
    allocations: [{ amount: "180.00" }],
  });
  await api("POST", "/api/expenses", {
    vendor: "Anthropic / OpenAI",
    description: "AI API usage",
    category: "AI tools",
    date: "2026-11-03",
    currency: "USD",
    amount: "640.00",
    rate: "1",
    paid: true,
    paid_date: "2026-11-03",
    allocations: [{ amount: "640.00" }],
  });
  await api("POST", "/api/expenses", {
    vendor: "Harbor CPA Advisory",
    description: "Quarterly bookkeeping review",
    category: "Professional fees",
    date: "2026-12-04",
    currency: "USD",
    amount: "1250.00",
    rate: "1",
    paid: true,
    paid_date: "2026-12-04",
    allocations: [{ amount: "1250.00" }],
  });

  // Active retainer & subscription
  await api("POST", "/api/recurring-invoices", {
    name: "Monthly Support Retainer",
    client_id: c1.id,
    project_id: p1.id,
    currency: "USD",
    frequency: "monthly",
    start_date: "2026-12-01",
    due_days: 15,
    lines: [{ description: "Monthly AI & Web Retainer", amount: "4500.00" }],
    auto_prepare: false,
  });
  await api("POST", "/api/subscriptions/save", {
    name: "Cloud & AI Stack",
    vendor: "Cloudflare + Workspace + AI",
    category: "Software",
    currency: "USD",
    amount: "420.00",
    frequency: "monthly",
    next_renewal: "2027-01-05",
    active: true,
  });
}
