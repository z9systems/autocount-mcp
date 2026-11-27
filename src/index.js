#!/usr/bin/env node
// AutoCount Cloud Accounting MCP server (read-only). Unofficial; not affiliated with Auto Count Sdn Bhd.
// Uses the official Cloud Accounting Integration API with your own Key ID and API Key.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { AutoCountClient, AutoCountError, configFromEnv, PAGE_SIZE } from "./client.js";

const VERSION = "0.1.0";
const client = new AutoCountClient(configFromEnv());

// Document types. party = the code filter the API offers for that type.
const DOCS = {
  sales_invoice: { route: "invoice", label: "Sales invoices", party: "debtorCode", agent: true, knockoff: true },
  credit_note: { route: "creditnote", label: "Credit notes", party: "debtorCode", agent: true, knockoff: true },
  quotation: { route: "quotation", label: "Quotations", party: "debtorCode", agent: true },
  purchase_invoice: { route: "purchaseinvoice", label: "Purchase invoices", party: "creditorCode", knockoff: true },
  purchase_order: { route: "purchaseorder", label: "Purchase orders", party: "creditorCode" },
  purchase_return: { route: "purchasereturn", label: "Purchase returns", party: "creditorCode", knockoff: true },
  payment: { route: "payment", label: "Payment vouchers (PV) and official receipts (OR)", knockoff: true },
  journal_entry: { route: "journalentry", label: "Journal entries", knockoff: true },
  knockoff_entry: { route: "knockoffentry", label: "Knock-off entries", party: "accNo" },
  stock_adjustment: { route: "stockadjustment", label: "Stock adjustments" },
  stock_transfer: { route: "stocktransfer", label: "Stock transfers", locations: true },
};
const DOC_TYPES = Object.keys(DOCS);
const KNOCKOFF_TYPES = DOC_TYPES.filter((t) => DOCS[t].knockoff);

const LOOKUPS = {
  accounts: { route: "account/listing", method: "POST", label: "Chart of accounts (GL accounts)" },
  areas: { route: "area/listing", label: "Areas" },
  departments: { route: "department/listing", label: "Departments" },
  numbering_formats: { route: "docnoformat/listing", label: "Document numbering formats" },
  locations: { route: "location/listing", label: "Stock locations" },
  payment_methods: { route: "paymentmethod/listing", label: "Payment methods" },
  sales_agents: { route: "salesagent/listing", label: "Sales agents" },
  tax_entities: { route: "taxentity/listing", label: "Tax entities (e-Invoice TIN records)" },
};

// Fields kept in list results unless full=true, so 100 documents stay readable.
const SUMMARY_KEYS = [
  "docNo", "docNo2", "docDate", "dueDate", "docType", "debtorCode", "debtorName", "creditorCode", "creditorName",
  "accNo", "companyName", "dealWith", "currencyCode", "ref", "description", "salesAgent", "fromLocation", "toLocation",
  "cancelled", "status", "documentStatus", "netTotal", "finalTotal", "localNetTotal", "total", "totalPayment",
  "totalDR", "totalCR", "outstandingAmount", "paymentMethod", "paymentAmt", "eInvoiceStatus", "lastModified",
];

function compact(v) {
  if (Array.isArray(v)) return v.map(compact);
  if (v && typeof v === "object") {
    const o = {};
    for (const [k, x] of Object.entries(v)) {
      if (x === null || x === undefined || x === "") continue;
      if (Array.isArray(x) && x.length === 0) continue;
      o[k] = compact(x);
    }
    return o;
  }
  return v;
}
function summarize(doc) {
  const m = doc && doc.master ? doc.master : doc;
  const o = {};
  for (const k of SUMMARY_KEYS) if (m && m[k] !== undefined) o[k] = m[k];
  if (doc && Array.isArray(doc.details)) o.lines = doc.details.length;
  return o;
}
const ok = (obj) => ({ content: [{ type: "text", text: JSON.stringify(compact(obj), null, 1) }] });
const fail = (e) => ({ isError: true, content: [{ type: "text", text: String(e && e.message ? e.message : e) }] });
const run = (fn) => async (a) => { try { return ok(await fn(a || {})); } catch (e) { return fail(e); } };

function listing(page, data) {
  const rows = (data && Array.isArray(data.data)) ? data.data : [];
  const total = data && typeof data.totalCount === "number" ? data.totalCount : undefined;
  return {
    page, returned: rows.length, total_count: total,
    more_pages: total !== undefined ? total > page * PAGE_SIZE : rows.length >= PAGE_SIZE,
    rows,
  };
}

// Get one record; a 404 (or a 400 that says it does not exist) becomes found:false.
async function getOne(route, query, what) {
  try {
    const r = await client.request("GET", route, { query });
    if (r.data === null || r.data === undefined || r.data === "") return { found: false, message: `${what} not found.` };
    return { found: true, record: r.data };
  } catch (e) {
    if (e instanceof AutoCountError && (e.status === 404 || (e.status === 400 && /not (exist|found)/i.test(e.message)))) {
      return { found: false, message: `${what} not found.` };
    }
    throw e;
  }
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/, "Use YYYY-MM-DD");
const page = z.number().int().min(1).max(1000000).optional().describe(`Page number, from 1. Each page has up to ${PAGE_SIZE} records.`);
const codes = z.array(z.string().min(1)).max(100);
const range = (from, to) => (from || to ? { from: from || null, to: to || null } : undefined);
const multi = (list) => (list && list.length ? { multiSelect: list } : undefined);

const server = new McpServer({ name: "autocount", version: VERSION }, {
  instructions:
    "Read-only access to one AutoCount Cloud Accounting account book through AutoCount's official Integration API. " +
    "Use list_customers / list_suppliers / list_products to find codes, list_documents (or list_sales_invoices) to find documents, " +
    "and get_document for one document with its lines. get_outstanding_items shows what a customer or supplier account still owes or is owed. " +
    `Lists return up to ${PAGE_SIZE} records per page; ask for the next page when more_pages is true. Dates are YYYY-MM-DD. ` +
    "Amounts are in the document currency; local* fields are in the company's home currency. " +
    "Nothing can be created, changed, voided or deleted through this server.",
});
const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

server.registerTool("get_company_profile", {
  title: "Company profile",
  description: "The account book's company profile: name, registration and tax numbers, address, contacts and home currency.",
  inputSchema: {},
  annotations: RO,
}, run(async () => {
  const r = await client.request("GET", "companyprofile");
  const p = { ...(r.data || {}) };
  delete p.logo; delete p.logoSmall; // large images
  return p;
}));

for (const [tool, route, noun] of [["list_customers", "debtor/listing", "customers (debtors)"], ["list_suppliers", "creditor/listing", "suppliers (creditors)"]]) {
  server.registerTool(tool, {
    title: `List ${noun}`,
    description: `List ${noun}. Each row has the account code (AccNo), company name and currency; ask for more columns with fields ` +
      "(for example creditTerm, address, phone1, emailAddress, salesAgent, creditLimit, isActive).",
    inputSchema: {
      active_only: z.boolean().optional().describe("Only active accounts"),
      fields: z.array(z.string().regex(/^[A-Za-z0-9]+$/)).max(30).optional().describe("Extra field names to include"),
      page,
    },
    annotations: RO,
  }, run(async (a) => {
    const p = a.page || 1;
    const r = await client.request("GET", route, { query: { page: p, activeOnly: a.active_only, field: a.fields } });
    return listing(p, r.data);
  }));
}

server.registerTool("get_customer", {
  title: "Get a customer",
  description: "One customer (debtor) by account code, with address, contacts, credit term, credit limit, sales agent and tax details.",
  inputSchema: { code: z.string().min(1).describe("Customer account code, e.g. 300-A001") },
  annotations: RO,
}, run((a) => getOne("debtor", { code: a.code }, `Customer ${a.code}`)));

server.registerTool("get_supplier", {
  title: "Get a supplier",
  description: "One supplier (creditor) by account code, with address, contacts, credit term and tax details.",
  inputSchema: { code: z.string().min(1).describe("Supplier account code, e.g. 400-B001") },
  annotations: RO,
}, run((a) => getOne("creditor", { code: a.code }, `Supplier ${a.code}`)));

server.registerTool("list_products", {
  title: "List products",
  description: "List products (stock items) with code, name, type, unit, price, cost, category and status. Optional filters: categories, product types, statuses.",
  inputSchema: {
    categories: codes.optional().describe("Product category names"),
    types: z.array(z.enum(["inventory", "non_inventory", "service"])).optional().describe("Product types to include (default all)"),
    statuses: z.array(z.enum(["active", "inactive", "discontinued"])).optional().describe("Statuses to include (default all)"),
    page,
  },
  annotations: RO,
}, run(async (a) => {
  const p = a.page || 1;
  const filter = {};
  if (a.categories && a.categories.length) filter.productCategories = { multiSelect: a.categories };
  if (a.types && a.types.length) filter.productTypes = { inventoryProduct: a.types.includes("inventory"), nonInventoryProduct: a.types.includes("non_inventory"), serviceProduct: a.types.includes("service") };
  if (a.statuses && a.statuses.length) filter.statuses = { active: a.statuses.includes("active"), inactive: a.statuses.includes("inactive"), discontinued: a.statuses.includes("discontinued") };
  const r = await client.request("POST", "product/listing", { body: { page: p, filter } });
  const out = listing(p, r.data);
  out.rows = out.rows.map((x) => (x && x.product ? { ...x.product, image: undefined } : x));
  return out;
}));

server.registerTool("get_product", {
  title: "Get a product",
  description: "One product by product code, with variants, multi-pack units and bundle contents.",
  inputSchema: { code: z.string().min(1).describe("Product code") },
  annotations: RO,
}, run(async (a) => {
  const r = await getOne("product", { code: a.code }, `Product ${a.code}`);
  if (r.found && r.record.product) delete r.record.product.image;
  return r;
}));

server.registerTool("get_stock_balance", {
  title: "Stock balance",
  description: "Balance quantity of one product, per stock location (and per variant if the product has variants).",
  inputSchema: { code: z.string().min(1).describe("Product code") },
  annotations: RO,
}, run(async (a) => {
  const r = await client.request("GET", "product/balancequantity", { query: { code: a.code } });
  const rows = Array.isArray(r.data) ? r.data : [];
  return { product: a.code, total_balance: rows.reduce((s, x) => s + (Number(x.balanceQty) || 0), 0), by_location: rows };
}));

const docFilters = {
  date_from: date.optional().describe("Document date from (YYYY-MM-DD)"),
  date_to: date.optional().describe("Document date to (YYYY-MM-DD)"),
  doc_nos: codes.optional().describe("Exact document numbers"),
  doc_no_from: z.string().optional().describe("Document number range start"),
  doc_no_to: z.string().optional().describe("Document number range end"),
  modified_from: date.optional().describe("Last modified from (YYYY-MM-DD)"),
  modified_to: date.optional().describe("Last modified to (YYYY-MM-DD)"),
  full: z.boolean().optional().describe("Return every field and line instead of a summary per document (much longer)"),
  page,
};

async function listDocs(type, a) {
  const d = DOCS[type];
  const p = a.page || 1;
  const filter = {
    date: range(a.date_from, a.date_to),
    lastModifiedDate: range(a.modified_from, a.modified_to),
    docNo: a.doc_nos && a.doc_nos.length ? { multiSelect: a.doc_nos } : range(a.doc_no_from, a.doc_no_to),
  };
  if (a.party_codes && a.party_codes.length) {
    if (!d.party) throw new AutoCountError(`${type} cannot be filtered by customer/supplier/account code.`);
    filter[d.party] = multi(a.party_codes);
  }
  if (a.sales_agents && a.sales_agents.length) {
    if (!d.agent) throw new AutoCountError(`${type} cannot be filtered by sales agent.`);
    filter.salesAgent = multi(a.sales_agents);
  }
  if (a.from_locations || a.to_locations) {
    if (!d.locations) throw new AutoCountError(`${type} cannot be filtered by location.`);
    filter.fromLocation = multi(a.from_locations);
    filter.toLocation = multi(a.to_locations);
  }
  for (const k of Object.keys(filter)) if (filter[k] === undefined) delete filter[k];
  const body = { page: p, filter };
  if (type === "payment" && a.payment_kind) body.docType = a.payment_kind === "receipt" ? "OR" : "PV";
  const r = await client.request("POST", `${d.route}/listing`, { body });
  const out = listing(p, r.data);
  out.type = type;
  if (!a.full) out.rows = out.rows.map(summarize);
  return out;
}

server.registerTool("list_documents", {
  title: "List documents",
  description: "Search one document type by date, document number, last-modified date and, where the type allows it, " +
    "customer/supplier/account codes, sales agent or stock locations. Types: " + DOC_TYPES.map((t) => `${t} (${DOCS[t].label})`).join(", ") + ". " +
    "party_codes means customer codes for sales_invoice, credit_note and quotation; supplier codes for purchase_*; account codes for knockoff_entry.",
  inputSchema: {
    type: z.enum(DOC_TYPES),
    party_codes: codes.optional().describe("Customer, supplier or account codes (see description)"),
    sales_agents: codes.optional().describe("Sales agents (sales_invoice, credit_note, quotation)"),
    payment_kind: z.enum(["payment_voucher", "receipt"]).optional().describe("payment only: PV (money out) or OR (money in)"),
    from_locations: codes.optional().describe("stock_transfer only"),
    to_locations: codes.optional().describe("stock_transfer only"),
    ...docFilters,
  },
  annotations: RO,
}, run((a) => listDocs(a.type, a)));

server.registerTool("list_sales_invoices", {
  title: "List sales invoices",
  description: "Sales invoices by date, customer, sales agent or invoice number. Each row includes the outstanding amount. Shortcut for list_documents with type sales_invoice.",
  inputSchema: {
    customer_codes: codes.optional().describe("Customer account codes"),
    sales_agents: codes.optional(),
    ...docFilters,
  },
  annotations: RO,
}, run((a) => listDocs("sales_invoice", { ...a, party_codes: a.customer_codes })));

server.registerTool("get_document", {
  title: "Get a document",
  description: "One document with all header fields and its lines (products, quantities, prices, tax, GL accounts). Types: " + DOC_TYPES.join(", ") + ".",
  inputSchema: { type: z.enum(DOC_TYPES), doc_no: z.string().min(1).describe("Document number, e.g. I-000123") },
  annotations: RO,
}, run((a) => getOne(DOCS[a.type].route, { docNo: a.doc_no }, `${a.type} ${a.doc_no}`)));

server.registerTool("get_knockoff_details", {
  title: "Knock-off details",
  description: "Which documents a document was knocked off against: for example the receipts that paid an invoice, or the invoices a payment settled. Types: " + KNOCKOFF_TYPES.join(", ") + ".",
  inputSchema: { type: z.enum(KNOCKOFF_TYPES), doc_no: z.string().min(1) },
  annotations: RO,
}, run(async (a) => {
  const r = await client.request("GET", `${DOCS[a.type].route}/knockoffdetails`, { query: { docNo: a.doc_no } });
  const k = Array.isArray(r.data) ? r.data : [];
  return { type: a.type, doc_no: a.doc_no, count: k.length, knockoffs: k };
}));

server.registerTool("get_outstanding_items", {
  title: "Outstanding items of an account",
  description: "Open (not fully knocked-off) transactions of one customer or supplier account up to a date. " +
    "Invoices and other debits are positive; receipts, payments and credit notes not yet applied are negative. " +
    "open_amount is what is still open on each item; net_balance is their sum in home currency " +
    "(customer account: positive = they owe you; supplier account: negative = you owe them).",
  inputSchema: {
    account_code: z.string().min(1).describe("Customer or supplier account code"),
    as_of: date.optional().describe("Up to this date (YYYY-MM-DD). Default today."),
  },
  annotations: RO,
}, run(async (a) => {
  const asOf = a.as_of || new Date().toISOString().slice(0, 10);
  const r = await client.request("GET", "knockoffentry/outstandingtransactions", { query: { accNo: a.account_code, docDate: asOf } });
  const rows = Array.isArray(r.data) ? r.data : [];
  // amount is signed (debits positive, credits negative); knockOffAmount is the part already knocked off, same sign
  const round = (n) => Math.round(n * 100) / 100;
  const open = rows.map((x) => ({
    docNo: x.docNo, type: x.sourceType, docDate: x.docDate, currencyCode: x.currencyCode,
    amount: x.amount, knocked_off: x.knockOffAmount, open_amount: round((Number(x.amount) || 0) - (Number(x.knockOffAmount) || 0)),
    local_open_amount: round((Number(x.localAmount) || 0) - (Number(x.localKnockOffAmount) || 0)),
  })).filter((x) => x.open_amount !== 0);
  return { account_code: a.account_code, as_of: asOf, items: open.length, net_balance: round(open.reduce((s, x) => s + x.local_open_amount, 0)), transactions: open };
}));

server.registerTool("list_reference", {
  title: "List reference data",
  description: "Lists for codes used on documents: " + Object.entries(LOOKUPS).map(([k, v]) => `${k} (${v.label})`).join(", ") + ".",
  inputSchema: {
    kind: z.enum(Object.keys(LOOKUPS)),
    search: z.string().optional().describe("accounts only: search text"),
    fields: z.array(z.string().regex(/^[A-Za-z0-9]+$/)).max(20).optional().describe("accounts only: extra columns, e.g. accType, specialAccType, parentAccNo"),
    active_only: z.boolean().optional().describe("departments, locations, payment_methods, sales_agents"),
    page,
  },
  annotations: RO,
}, run(async (a) => {
  const l = LOOKUPS[a.kind];
  const p = a.page || 1;
  const query = { page: p };
  if (a.kind === "accounts" && a.search) query.searchText = a.search;
  if (a.kind === "accounts" && a.fields) query.field = a.fields;
  if (a.active_only !== undefined && ["departments", "locations", "payment_methods", "sales_agents"].includes(a.kind)) query.activeOnly = a.active_only;
  const r = await client.request(l.method || "GET", l.route, { query, body: l.method === "POST" ? {} : undefined });
  return { kind: a.kind, ...listing(p, r.data) };
}));

await server.connect(new StdioServerTransport());
