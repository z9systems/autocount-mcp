// Live check against a real AutoCount Cloud Accounting account book (read-only calls only).
// Needs AUTOCOUNT_ACCOUNT_BOOK_ID, AUTOCOUNT_KEY_ID and AUTOCOUNT_API_KEY, e.g. node --env-file=.env test/live.mjs
// Prints a short result per tool so you can see the server works with your book.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
for (const k of ["AUTOCOUNT_ACCOUNT_BOOK_ID", "AUTOCOUNT_KEY_ID", "AUTOCOUNT_API_KEY"]) {
  if (!process.env[k]) { console.log(`Set ${k} first.`); process.exit(2); }
}
const c = new Client({ name: "live-check", version: "1.0.0" });
await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(here, "..", "src", "index.js")], env: process.env }));

let errors = 0;
async function show(name, args = {}) {
  const r = await c.callTool({ name, arguments: args });
  const text = r.content[0].text;
  if (r.isError) errors++;
  let brief = text;
  try {
    const o = JSON.parse(text);
    if (Array.isArray(o.rows)) brief = `${o.returned} rows (total ${o.total_count}, more ${o.more_pages}) first: ${JSON.stringify(o.rows[0] || null)}`;
    else brief = JSON.stringify(o);
  } catch { /* plain text */ }
  console.log(`${r.isError ? "ERROR" : "ok   "} ${name} ${JSON.stringify(args)}\n      ${brief.slice(0, 400)}`);
  return r.isError ? null : JSON.parse(text);
}

const tools = (await c.listTools()).tools;
console.log(`${tools.length} tools\n`);
await show("get_company_profile");
const cust = await show("list_customers", { fields: ["creditTerm", "isActive"] });
const custCode = cust && cust.rows[0] && cust.rows[0].AccNo;
if (custCode) {
  await show("get_customer", { code: custCode });
  await show("get_outstanding_items", { account_code: custCode });
}
const sup = await show("list_suppliers");
if (sup && sup.rows[0]) await show("get_supplier", { code: sup.rows[0].AccNo });
const prod = await show("list_products");
const prodCode = prod && prod.rows[0] && prod.rows[0].productCode;
if (prodCode) { await show("get_product", { code: prodCode }); await show("get_stock_balance", { code: prodCode }); }
await show("list_products", { types: ["service"], statuses: ["active"] });
const inv = await show("list_sales_invoices", {});
const invNo = inv && inv.rows[0] && inv.rows[0].docNo;
if (custCode) await show("list_sales_invoices", { customer_codes: [custCode] });
await show("list_sales_invoices", { date_from: "2026-11-01", date_to: "2026-11-15" });
if (invNo) {
  await show("get_document", { type: "sales_invoice", doc_no: invNo });
  await show("get_knockoff_details", { type: "sales_invoice", doc_no: invNo });
}
await show("get_document", { type: "sales_invoice", doc_no: "NO-SUCH-DOC" });
for (const type of ["credit_note", "quotation", "purchase_invoice", "purchase_order", "purchase_return", "payment", "journal_entry", "knockoff_entry", "stock_adjustment", "stock_transfer"]) {
  await show("list_documents", { type });
}
await show("list_documents", { type: "payment", payment_kind: "receipt" });
const pay = await show("list_documents", { type: "payment" });
if (pay && pay.rows[0]) await show("get_knockoff_details", { type: "payment", doc_no: pay.rows[0].docNo });
for (const kind of ["accounts", "areas", "departments", "numbering_formats", "locations", "payment_methods", "sales_agents", "tax_entities"]) {
  await show("list_reference", { kind });
}
await show("list_reference", { kind: "accounts", search: "cash" });
await c.close();
console.log(errors ? `\n${errors} tool call(s) returned an error` : "\nNo errors");
process.exit(errors ? 1 : 0);
