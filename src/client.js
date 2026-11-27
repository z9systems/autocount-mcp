// Read-only client for the AutoCount Cloud Accounting Integration API.
// Docs: https://accounting-api.autocountcloud.com/documentation/
// Only the read methods below can be called. Every other method or path is refused
// before any request is made, so this client cannot create, change, void or delete anything.

export const PAGE_SIZE = 100; // the API returns at most 100 records per page

// Read routes, relative to /{accountBookId}. POST is used only by the API's own
// "listing" search methods, which take their filters in a JSON body and change nothing.
const READ_ROUTES = {
  GET: new Set([
    "companyprofile",
    "debtor", "debtor/listing", "creditor", "creditor/listing",
    "product", "product/balancequantity",
    "invoice", "invoice/knockoffdetails",
    "creditnote", "creditnote/knockoffdetails",
    "quotation",
    "purchaseinvoice", "purchaseinvoice/knockoffdetails",
    "purchaseorder",
    "purchasereturn", "purchasereturn/knockoffdetails",
    "payment", "payment/knockoffdetails",
    "journalentry", "journalentry/knockoffdetails",
    "knockoffentry", "knockoffentry/outstandingtransactions",
    "stockadjustment", "stocktransfer",
    "area/listing", "department/listing", "docnoformat/listing", "location/listing",
    "paymentmethod/listing", "salesagent/listing", "taxentity/listing", "taxentity",
  ]),
  POST: new Set([
    "account/listing", "product/listing",
    "invoice/listing", "creditnote/listing", "quotation/listing",
    "purchaseinvoice/listing", "purchaseorder/listing", "purchasereturn/listing",
    "payment/listing", "journalentry/listing", "knockoffentry/listing",
    "stockadjustment/listing", "stocktransfer/listing",
  ]),
};

export function isReadRoute(method, route) {
  return Boolean(READ_ROUTES[method] && READ_ROUTES[method].has(route));
}

export class AutoCountError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

export function configFromEnv(env = process.env) {
  return {
    accountBookId: (env.AUTOCOUNT_ACCOUNT_BOOK_ID || "").trim(),
    keyId: (env.AUTOCOUNT_KEY_ID || "").trim(),
    apiKey: (env.AUTOCOUNT_API_KEY || "").trim(),
    baseUrl: (env.AUTOCOUNT_BASE_URL || "https://accounting-api.autocountcloud.com").replace(/\/+$/, ""),
    timeoutMs: Number(env.AUTOCOUNT_TIMEOUT_MS) || 20000,
    maxRetries: env.AUTOCOUNT_MAX_RETRIES === undefined ? 3 : Number(env.AUTOCOUNT_MAX_RETRIES),
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class AutoCountClient {
  constructor(cfg) { this.cfg = cfg; }

  check() {
    const missing = [];
    if (!this.cfg.accountBookId) missing.push("AUTOCOUNT_ACCOUNT_BOOK_ID");
    if (!this.cfg.keyId) missing.push("AUTOCOUNT_KEY_ID");
    if (!this.cfg.apiKey) missing.push("AUTOCOUNT_API_KEY");
    if (missing.length) {
      throw new AutoCountError(
        `Missing setting: ${missing.join(", ")}. In AutoCount Cloud Accounting, open Settings > API Keys to create a key; ` +
        "the account book ID is the number after the domain in the address bar.");
    }
    if (!/^\d+$/.test(this.cfg.accountBookId)) throw new AutoCountError("AUTOCOUNT_ACCOUNT_BOOK_ID must be a number.");
  }

  // route: e.g. "invoice/listing"; query: object of scalars or arrays; body: JSON for listing searches
  async request(method, route, { query, body } = {}) {
    this.check();
    if (!isReadRoute(method, route)) throw new AutoCountError(`Refused: ${method} ${route} is not a read method.`);
    const url = new URL(`${this.cfg.baseUrl}/${this.cfg.accountBookId}/${route}`);
    for (const [k, v] of Object.entries(query || {})) {
      if (v === undefined || v === null || v === "") continue;
      if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, String(x)));
      else url.searchParams.set(k, String(v));
    }
    const headers = { "Key-ID": this.cfg.keyId, "API-Key": this.cfg.apiKey, Accept: "application/json" };
    let payload;
    if (method === "POST") { headers["Content-Type"] = "application/json"; payload = JSON.stringify(body || {}); }

    for (let attempt = 0; ; attempt++) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), this.cfg.timeoutMs);
      let res;
      try {
        res = await fetch(url, { method, headers, body: payload, signal: ctl.signal });
      } catch (e) {
        throw new AutoCountError(e.name === "AbortError" ? `AutoCount did not answer within ${this.cfg.timeoutMs} ms.` : `Could not reach AutoCount: ${e.message}`);
      } finally { clearTimeout(timer); }

      if (res.status === 429 && attempt < this.cfg.maxRetries) {
        // The API allows about 100 requests per minute per account book and sends
        // X-Rate-Limit-Reset (an ISO time); fall back to Retry-After, then to a short back-off.
        const reset = Date.parse(res.headers.get("x-rate-limit-reset") || "");
        const ra = Number(res.headers.get("retry-after"));
        let wait = !Number.isNaN(reset) ? reset - Date.now() + 250 : ra > 0 ? ra * 1000 : 2000 * (attempt + 1);
        wait = Math.min(Math.max(wait, 500), 60000);
        await sleep(wait);
        continue;
      }
      const text = await res.text();
      let data;
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      if (res.ok) return { status: res.status, data };

      const detail = data && typeof data === "object" ? (data.message || data.title || JSON.stringify(data)) : String(data || "").slice(0, 300);
      const hint = {
        401: "The Key ID or API Key was not accepted. Check both values in Settings > API Keys.",
        403: "This API key has no permission for this method. Edit the key's permissions in Settings > API Keys.",
        404: "Not found.",
        429: "AutoCount's rate limit for this account book was reached. Wait a minute and try again.",
      }[res.status];
      throw new AutoCountError(`AutoCount returned ${res.status}${hint ? ": " + hint : ""}${detail ? " (" + detail + ")" : ""}`, res.status);
    }
  }
}
