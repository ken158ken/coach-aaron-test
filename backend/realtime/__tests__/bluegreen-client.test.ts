/**
 * 端到端:**前端真正的用戶端**(frontend/src/services/social/realtime.client.ts)經一個「藍綠切換用的反向代理」
 * 連到兩個後端行程(模擬 autodeploy 以同名 alias 分流):
 *   1. 連在 blue,寫入打 green → 收得到(跨行程 NOTIFY)
 *   2. 代理改指 green、對 blue 送 SIGTERM(= docker stop 舊容器)→ 用戶端收到 reconnect,1 秒內經代理重連到 green,
 *      收到 hello → resync(前端據此重抓),之後的事件照常
 *   3. 兩個後端都停 → 用戶端退避重試;再起一個 → 自動連回
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { devEnv } from "../../__contract__/lib/devenv.js";
import { RealtimeClient, type RealtimeEventName } from "../../../frontend/src/services/social/realtime.client.ts";
import { api, C1, sleep, startBackend, stopBackend, superCand, token, type Backend } from "./helpers.js";

const PORT_BASE = Number(devEnv().CONTRACT_PORT_BASE || 55432) + 42;
const PROXY_PORT = PORT_BASE + 5;
let blue: Backend;
let green: Backend;
let upstream = 0;
let proxy: http.Server;
const sup = superCand();

before(async () => {
  await sup.query("SELECT _dev.reset()");
  [blue, green] = await Promise.all([startBackend("blue", PORT_BASE), startBackend("green", PORT_BASE + 1)]);
  upstream = blue.port;
  proxy = http.createServer((req, res) => {
    const up = http.request(
      { host: "127.0.0.1", port: upstream, path: req.url, method: req.method, headers: req.headers },
      (r) => {
        res.writeHead(r.statusCode || 502, r.headers);
        r.pipe(res);
      },
    );
    up.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" });
      res.end('{"error":"upstream down"}');
    });
    res.on("close", () => up.destroy());
    req.pipe(up);
  });
  await new Promise<void>((ok) => proxy.listen(PROXY_PORT, "127.0.0.1", ok));
});

after(async () => {
  await Promise.all([blue, green].filter(Boolean).map((b) => stopBackend(b)));
  proxy?.close();
  proxy?.closeAllConnections?.();
  await sup.query("SELECT _dev.reset()");
  await sup.end();
});

test("前端用戶端經藍綠切換:跨行程收訊息、換版自動重連 + resync、全停後退避再連回", async () => {
  const got: Array<{ event: RealtimeEventName; data: unknown; at: number }> = [];
  const client = new RealtimeClient(
    {
      fetch: (url, init) => fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), "X-Forwarded-For": "10.99.0.1" } }),
      url: () => `http://127.0.0.1:${PROXY_PORT}/api/realtime/stream`,
      getToken: () => token("member"),
    },
    { baseDelayMs: 200, maxDelayMs: 1000, lingerMs: 50 },
  );
  const waitFor = async (pred: (e: (typeof got)[number]) => boolean, from: number, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const hit = got.slice(from).find(pred);
      if (hit) return hit;
      await sleep(25);
    }
    throw new Error(`等不到事件;目前 ${JSON.stringify(got.map((g) => g.event))}`);
  };
  client.setIdentity(3);
  const un = client.subscribe((event, data) => got.push({ event, data, at: Date.now() }));
  try {
    await waitFor((e) => e.event === "resync", 0);

    // 1. 連在 blue,寫在 green
    let r = await api(green.base, "POST", `/api/chat/conversations/${C1}/messages`, token("coach"), { content: "藍綠 1" });
    let ev = await waitFor((e) => e.event === "new_message", 0);
    assert.equal(JSON.stringify(ev.data), JSON.stringify(r.json));

    // 2. 換版:代理先切到 green,再停 blue
    upstream = green.port;
    const mark = got.length;
    const t0 = Date.now();
    await stopBackend(blue, "SIGTERM");
    const rs = await waitFor((e) => e.event === "resync", mark);
    assert.ok(rs.at - t0 < 2500, `重連花了 ${rs.at - t0} ms`);
    assert.equal(client.stats.failures, 0, "server 要求的重連不算失敗");
    r = await api(green.base, "POST", `/api/chat/conversations/${C1}/messages`, token("coach"), { content: "藍綠 2" });
    ev = await waitFor((e) => e.event === "new_message" && (e.data as { content: string }).content === "藍綠 2", mark);
    assert.equal(JSON.stringify(ev.data), JSON.stringify(r.json));

    // 3. 全停(green 也停)→ 用戶端退避重試(代理回 502)→ 起新的 blue → 自動連回
    const mark2 = got.length;
    await stopBackend(green, "SIGTERM");
    await sleep(1500);
    assert.ok(client.stats.failures >= 1, "應該有失敗後的退避重試");
    blue = await startBackend("blue2", PORT_BASE + 2);
    upstream = blue.port;
    await waitFor((e) => e.event === "resync", mark2, 10_000);
    r = await api(blue.base, "POST", `/api/chat/conversations/${C1}/messages`, token("coach"), { content: "藍綠 3" });
    ev = await waitFor((e) => e.event === "new_message" && (e.data as { content: string }).content === "藍綠 3", mark2);
    assert.equal(JSON.stringify(ev.data), JSON.stringify(r.json));
  } finally {
    un();
    client.setIdentity(null);
  }
});
