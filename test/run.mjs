// End-to-end test: starts the mock AutoCount API, runs the MCP server over stdio, calls every tool.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { startMock, KEYS, seen } from "./mock-api.mjs";
import { isReadRoute } from "../src/client.js";

const here = path.dirname(fileURLToPath(import.meta.url));
let failures = 0;
const check = (name, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`); if (!cond) failures++; };

async function connect(env) {
  const clean = { ...process.env };
  for (const k of Object.keys(clean)) if (k.startsWith("AUTOCOUNT_")) delete clean[k];
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(here, "..", "src", "index.js")], env: { ...clean, ...env } });
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(transport);
  return client;
}
const body = (r) => { try { return JSON.parse(r.content[0].text); } catch { return r.content[0].text; } };
const call = async (c, name, args = {}) => body(await c.callTool({ name, arguments: args }));

const srv = await startMock();
const base = `http://127.0.0.1:${srv.address().port}`;
const env = { AUTOCOUNT_BASE_URL: base, AUTOCOUNT_ACCOUNT_BOOK_ID: KEYS.book, AUTOCOUNT_KEY_ID: KEYS.keyId, AUTOCOUNT_API_KEY: KEYS.apiKey };
const c = await connect(env);

const tools = (await c.listTools()).tools;
check("14 tools listed", tools.length === 14, tools.map((t) => t.name).join(", "));
check("every tool is marked read-only", tools.every((t) => t.annotations && t.annotations.readOnlyHint === true && t.annotations.destructiveHint === false));

let r = await call(c, "get_company_profile");
check("company profile, logo dropped", r.companyName === "Demo Trading" && !("logo" in r));
r = await call(c, "list_customers", { fields: ["creditTerm"] });
check("list_customers with extra field", r.returned === 2 && r.rows[0].CreditTerm === "30 Days" && r.more_pages === false);
r = await call(c, "list_customers", { page: 2 });
check("list_customers page 2 is empty", r.returned === 0);
r = await call(c, "get_customer", { code: "300-A001" });
check("get_customer", r.found === true && r.record.creditLimit === 5000);
r = await call(c, "get_customer", { code: "NOPE" });
check("get_customer not found", r.found === false);
r = await call(c, "list_suppliers");
check("list_suppliers", r.returned === 1);
r = await call(c, "get_supplier", { code: "400-X" });
check("get_supplier not found", r.found === false);
r = await call(c, "list_products", { types: ["service"] });
check("list_products filtered by type, flattened", r.returned === 1 && r.rows[0].productCode === "SV-INST");
r = await call(c, "list_products");
check("list_products drops images", r.returned === 2 && !("image" in r.rows[0]));
r = await call(c, "get_product", { code: "WB-5G" });
check("get_product", r.found && r.record.product.productName === "Water bottle 5G" && !r.record.product.image);
const t0 = Date.now();
r = await call(c, "get_stock_balance", { code: "WB-5G" });
check("get_stock_balance retries after 429 and totals locations", r.total_balance === 1300 && r.by_location.length === 2, `${Date.now() - t0} ms`);
r = await call(c, "list_sales_invoices", { customer_codes: ["300-T001"] });
check("list_sales_invoices by customer, summarized", r.returned === 1 && r.rows[0].docNo === "I-000002" && r.rows[0].outstandingAmount === 1345 && r.rows[0].lines === 1 && !("createdUserID" in r.rows[0]));
r = await call(c, "list_sales_invoices", { date_from: "2026-11-01", date_to: "2026-11-10" });
check("list_sales_invoices by date range", r.returned === 1 && r.rows[0].docNo === "I-000001");
r = await call(c, "list_documents", { type: "sales_invoice", doc_nos: ["I-000001"], full: true });
check("list_documents full returns lines", r.returned === 1 && r.rows[0].details.length === 2);
r = await call(c, "list_documents", { type: "payment", payment_kind: "receipt" });
check("list_documents payment receipts (OR)", r.returned === 1 && r.rows[0].docNo === "OR-000001");
r = await c.callTool({ name: "list_documents", arguments: { type: "journal_entry", party_codes: ["300-A001"] } });
check("party filter refused where the API has none", r.isError === true);
r = await call(c, "get_document", { type: "sales_invoice", doc_no: "I-000002" });
check("get_document with lines", r.found && r.record.details.length === 1 && r.record.master.netTotal === 1345);
r = await call(c, "get_document", { type: "sales_invoice", doc_no: "I-999" });
check("get_document not found", r.found === false);
r = await call(c, "get_knockoff_details", { type: "sales_invoice", doc_no: "I-000001" });
check("get_knockoff_details", r.count === 1 && r.knockoffs[0].knockOffDocNo === "OR-000001");
r = await call(c, "get_knockoff_details", { type: "sales_invoice", doc_no: "I-000002" });
check("get_knockoff_details with none says 0", r.count === 0);
r = await call(c, "get_outstanding_items", { account_code: "300-T001", as_of: "2026-11-27" });
check("get_outstanding_items: signed open amounts, fully knocked-off items dropped", r.items === 2 && r.net_balance === 800 && r.transactions[0].open_amount === 1000 && r.transactions[1].open_amount === -200);
r = await call(c, "list_reference", { kind: "accounts", search: "cash", fields: ["accType"] });
check("list_reference accounts with search and extra field (POST listing)", r.returned === 1 && r.rows[0].AccNo === "320-0000" && r.rows[0].AccType === "CA");
r = await call(c, "list_reference", { kind: "sales_agents" });
check("list_reference sales agents", r.returned === 1);
r = await c.callTool({ name: "list_sales_invoices", arguments: { date_from: "27/11/2026" } });
check("bad date format refused", r.isError === true);

const writes = seen.filter((s) => s.method !== "GET" && !(s.method === "POST" && s.route.endsWith("/listing")));
check("only GET and listing searches reached the API", seen.length > 0 && writes.length === 0, `${seen.length} requests`);
check("every request used the account book", seen.every((s) => s.book === KEYS.book));
await c.close();

check("client refuses write routes", !isReadRoute("POST", "invoice") && !isReadRoute("DELETE", "debtor") && !isReadRoute("PUT", "product") && !isReadRoute("POST", "invoice/void"));

const bad = await connect({ ...env, AUTOCOUNT_API_KEY: "wrong" });
r = await bad.callTool({ name: "get_company_profile", arguments: {} });
check("wrong key gives a clear 401 message", r.isError && /401/.test(r.content[0].text) && /Settings > API Keys/.test(r.content[0].text));
await bad.close();

const none = await connect({ AUTOCOUNT_BASE_URL: base });
r = await none.callTool({ name: "get_company_profile", arguments: {} });
check("missing settings are named", r.isError && /AUTOCOUNT_ACCOUNT_BOOK_ID/.test(r.content[0].text) && /AUTOCOUNT_KEY_ID/.test(r.content[0].text));
await none.close();

srv.close();
console.log(failures ? `\n${failures} FAILED` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
