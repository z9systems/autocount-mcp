// Stand-in for the AutoCount Cloud Accounting Integration API, shaped after its published
// Swagger spec (https://accounting-api.autocountcloud.com/swagger/v1/swagger.json).
// It checks the Key-ID / API-Key headers, the account book in the path and the listing request bodies.
import http from "node:http";

export const KEYS = { keyId: "kid-123", apiKey: "secret-abc", book: "4711" };
export const seen = [];

const debtors = [
  { AccNo: "300-A001", CompanyName: "Alder Trading", CurrencyCode: "MYR", CreditTerm: "30 Days", IsActive: true },
  { AccNo: "300-T001", CompanyName: "Tanner & Co.", CurrencyCode: "USD", CreditTerm: "C.O.D.", IsActive: true },
];
const debtorFull = { "300-A001": { accNo: "300-A001", companyName: "Alder Trading", creditTerm: "30 Days", creditLimit: 5000, salesAgent: "MAYA", isActive: true, address: "12 Harbour Road" } };
const creditors = [{ AccNo: "400-B001", CompanyName: "Brightway Office Supply", CurrencyCode: "MYR" }];
const products = [
  { product: { productId: 1, productCode: "WB-5G", productName: "Water bottle 5G", productType: "I", unit: "UNIT", price: 12.5, status: "A", image: "data:image/png;base64,AAAA" } },
  { product: { productId: 2, productCode: "SV-INST", productName: "Installation", productType: "S", unit: "JOB", price: 80, status: "A" } },
];
const invMaster = (n, debtor, date, total, outstanding) => ({ docKey: n, docNo: `I-00000${n}`, docDate: `${date}T00:00:00`, dueDate: `${date}T00:00:00`, debtorCode: debtor, debtorName: debtor === "300-A001" ? "Alder Trading" : "Tanner & Co.", currencyCode: "MYR", salesAgent: "MAYA", cancelled: false, netTotal: total, finalTotal: total, localNetTotal: total, outstandingAmount: outstanding, email: null, remark1: null, taxDate: null, createdUserID: "ADMIN" });
const invoices = [
  { master: invMaster(1, "300-A001", "2026-11-03", 472.5, 0), details: [{ productCode: "WB-5G", qty: 30, unitPrice: 12.5, subTotal: 375, accNo: "500-0000" }, { productCode: "SV-INST", qty: 1, unitPrice: 80, subTotal: 97.5, accNo: "500-0000" }] },
  { master: invMaster(2, "300-T001", "2026-11-20", 1345, 1345), details: [{ productCode: "WB-5G", qty: 100, unitPrice: 13.45, subTotal: 1345, accNo: "500-0000" }] },
];
const payments = [{ master: { docKey: 9, docNo: "OR-000001", docType: "OR", docDate: "2026-11-05T00:00:00", dealWith: "Alder Trading", totalPayment: 472.5, cancelled: false }, details: [], paymentDetails: [] }];

function send(res, status, obj, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(obj === undefined ? "" : JSON.stringify(obj));
}
const list = (rows) => ({ data: rows, totalCount: rows.length });
const inMulti = (f, v) => !f || !f.multiSelect || f.multiSelect.includes(v);
const inDate = (f, v) => !f || ((!f.from || v.slice(0, 10) >= f.from.slice(0, 10)) && (!f.to || v.slice(0, 10) <= f.to.slice(0, 10)));

let rateLimitedOnce = false;

export function startMock() {
  const srv = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      const parts = url.pathname.split("/").filter(Boolean);
      const book = parts.shift();
      const route = parts.join("/");
      seen.push({ method: req.method, route, book });
      if (req.headers["key-id"] !== KEYS.keyId || req.headers["api-key"] !== KEYS.apiKey) return send(res, 401, { statusCode: 401, message: "Unauthorized" });
      if (book !== KEYS.book) return send(res, 403, { statusCode: 403, message: "No access to this account book" });
      let body = null;
      if (req.method === "POST") {
        if (req.headers["content-type"] !== "application/json") return send(res, 400, { statusCode: 400, message: "Content-Type must be application/json" });
        try { body = JSON.parse(raw || "null"); } catch { return send(res, 400, { statusCode: 400, message: "Bad JSON" }); }
        if (body === null || typeof body !== "object") return send(res, 400, { statusCode: 400, message: "Body object required" });
      }
      const q = url.searchParams;
      const key = `${req.method} ${route}`;
      switch (key) {
        case "GET companyprofile": return send(res, 200, { companyName: "Demo Trading", homeCurrency: "MYR", logo: "data:image/png;base64,AAAA" });
        case "GET debtor/listing": {
          if (!q.get("page")) return send(res, 400, { statusCode: 400, message: "page is required" });
          const extra = q.getAll("field");
          const rows = debtors.map((d) => { const o = { AccNo: d.AccNo, CompanyName: d.CompanyName, CurrencyCode: d.CurrencyCode }; for (const f of extra) { const k = Object.keys(d).find((x) => x.toLowerCase() === f.toLowerCase()); if (k) o[k] = d[k]; } return o; });
          return send(res, 200, list(q.get("page") === "1" ? rows : []));
        }
        case "GET debtor": return debtorFull[q.get("code")] ? send(res, 200, debtorFull[q.get("code")]) : send(res, 404, { statusCode: 404, message: "Debtor not found." });
        case "GET creditor/listing": return send(res, 200, list(creditors));
        case "GET creditor": return send(res, 404, { statusCode: 404, message: "Creditor not found." });
        case "POST product/listing": {
          if (typeof body.page !== "number") return send(res, 400, { statusCode: 400, message: "page" });
          const t = body.filter && body.filter.productTypes;
          const rows = products.filter((p) => !t || (p.product.productType === "I" ? t.inventoryProduct : t.serviceProduct));
          return send(res, 200, list(rows));
        }
        case "GET product": { const p = products.find((x) => x.product.productCode === q.get("code")); return p ? send(res, 200, p) : send(res, 404, { statusCode: 404, message: "Product not found." }); }
        case "GET product/balancequantity": {
          if (!rateLimitedOnce) { rateLimitedOnce = true; return send(res, 429, { statusCode: 429, message: "Rate limit exceeded" }, { "Retry-After": "1" }); }
          return send(res, 200, [{ location: "HQ", balanceQty: 1240 }, { location: "KL", balanceQty: 60 }]);
        }
        case "POST invoice/listing": {
          const f = body.filter || {};
          if (body.page !== 1) return send(res, 200, list([]));
          const rows = invoices.filter((i) => inMulti(f.debtorCode, i.master.debtorCode) && inMulti(f.docNo, i.master.docNo) && inMulti(f.salesAgent, i.master.salesAgent) && inDate(f.date, i.master.docDate));
          return send(res, 200, list(rows));
        }
        case "GET invoice": { const i = invoices.find((x) => x.master.docNo === q.get("docNo")); return i ? send(res, 200, i) : send(res, 404, { statusCode: 404, message: "Invoice not found." }); }
        case "GET invoice/knockoffdetails": return send(res, 200, q.get("docNo") === "I-000001" ? [{ knockOffDocNo: "OR-000001", knockOffDate: "2026-11-05T00:00:00", knockOffAmount: 472.5 }] : []);
        case "POST payment/listing": {
          if (body.docType && !["PV", "OR"].includes(body.docType)) return send(res, 400, { statusCode: 400, message: "docType" });
          return send(res, 200, list(payments.filter((p) => !body.docType || p.master.docType === body.docType)));
        }
        case "GET knockoffentry/outstandingtransactions": {
          if (!q.get("accNo") || !/^\d{4}-\d{2}-\d{2}/.test(q.get("docDate") || "")) return send(res, 400, { statusCode: 400, message: "accNo and docDate required" });
          return send(res, 200, q.get("accNo") === "300-T001" ? [{ docNo: "I-000002", sourceType: "IV", docDate: "2026-11-20T00:00:00", accNo: "300-T001", currencyCode: "MYR", amount: 1345, localAmount: 1345, knockOffAmount: 345, localKnockOffAmount: 345 }, { docNo: "OR-000002", sourceType: "OR", docDate: "2026-11-22T00:00:00", accNo: "300-T001", currencyCode: "MYR", amount: -200, localAmount: -200, knockOffAmount: 0, localKnockOffAmount: 0 }, { docNo: "I-000009", sourceType: "IV", docDate: "2026-11-01T00:00:00", accNo: "300-T001", currencyCode: "MYR", amount: 50, localAmount: 50, knockOffAmount: 50, localKnockOffAmount: 50 }] : []);
        }
        case "POST account/listing": return send(res, 200, list([{ AccNo: "500-0000", CurrencyCode: "MYR", Description: "SALES", AccType: "SL" }, { AccNo: "320-0000", CurrencyCode: "MYR", Description: "CASH IN HAND", AccType: "CA" }].filter((x) => !q.get("searchText") || x.Description.toLowerCase().includes(q.get("searchText").toLowerCase())).map((x) => { const o = { AccNo: x.AccNo, CurrencyCode: x.CurrencyCode, Description: x.Description }; if (q.getAll("field").some((f) => f.toLowerCase() === "acctype")) o.AccType = x.AccType; return o; })));
        case "GET salesagent/listing": return send(res, 200, list([{ salesAgent: "MAYA", description: "Maya Lin", isActive: true }]));
        default: return send(res, 404, { statusCode: 404, message: `No route ${key}` });
      }
    });
  });
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv)));
}
