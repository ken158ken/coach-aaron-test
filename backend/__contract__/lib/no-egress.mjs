// 對照測試時以 `node --import` 預先載入:擋掉所有對外連線(Resend、LINE、Google、Loom、IndexNow…)。
// 只允許 127.0.0.1 / localhost。被擋的呼叫一律像「網路不通」一樣失敗,OLD / NEW 兩邊行為相同。
import http from "node:http";
import https from "node:https";

const LOCAL = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const blocked = (host) => { if (process.env.CONTRACT_EGRESS_LOG) console.error(`[no-egress] 擋下對外連線 ${host}`); };

// 主機別名(只給 OLD):CONTRACT_HOST_ALIAS="contractref.supabase.co=127.0.0.1:55651"
// → 該主機的請求改送 http://127.0.0.1:55651(OLD 的 SUPABASE_URL 用「像雲端的」https://<ref>.supabase.co,
//   公開網址的形狀與正式環境相同,實際連線仍只到本機假閘道)
const ALIASES = new Map(
  (process.env.CONTRACT_HOST_ALIAS || "").split(",").map((s) => s.trim()).filter(Boolean).map((s) => s.split("=")),
);

const origFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  const alias = ALIASES.get(url.hostname);
  if (alias) {
    const target = new URL(url.href);
    target.protocol = "http:";
    target.host = alias;
    return origFetch(typeof input === "string" || input instanceof URL ? target.href : new Request(target.href, input), init);
  }
  if (!LOCAL.has(url.hostname)) {
    blocked(url.hostname);
    throw new TypeError("fetch failed", { cause: new Error(`no-egress: ${url.hostname}`) });
  }
  return origFetch(input, init);
};

for (const mod of [http, https]) {
  const orig = mod.request;
  mod.request = function patched(...args) {
    const a = args[0];
    const host = typeof a === "string" ? new URL(a).hostname : a instanceof URL ? a.hostname : (a?.hostname ?? a?.host ?? "localhost");
    if (!LOCAL.has(String(host).replace(/:\d+$/, ""))) {
      blocked(host);
      const req = orig.call(mod, { host: "127.0.0.1", port: 9, method: "GET", path: "/" });
      return req; // 連 127.0.0.1:9(discard)→ ECONNREFUSED,與對外不通同類錯誤
    }
    return orig.apply(mod, args);
  };
}
