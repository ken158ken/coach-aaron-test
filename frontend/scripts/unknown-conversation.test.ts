// 「不認得的對話 → 重抓清單」節流(src/services/social/unknownConversation.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import { createThrottledRefresh } from "../src/services/social/unknownConversation.ts";

function fakeTimers() {
  let t = 0;
  const q: Array<{ at: number; fn: () => void; id: number }> = [];
  let id = 0;
  return {
    now: () => t,
    setTimeout: (fn: () => void, ms: number) => { q.push({ at: t + ms, fn, id: ++id }); return id; },
    clearTimeout: (h: unknown) => { const i = q.findIndex((x) => x.id === h); if (i >= 0) q.splice(i, 1); },
    advance(ms: number) {
      t += ms;
      for (;;) {
        q.sort((a, b) => a.at - b.at);
        if (!q.length || q[0].at > t) break;
        q.shift()!.fn();
      }
    },
  };
}

test("第一次立刻重抓;2 秒內連續收到只在視窗結束再抓一次", () => {
  const tm = fakeTimers();
  let n = 0;
  const r = createThrottledRefresh(() => n++, 2000, tm);
  r.trigger();
  assert.equal(n, 1);
  r.trigger(); r.trigger(); r.trigger();
  assert.equal(n, 1);
  tm.advance(1999);
  assert.equal(n, 1);
  tm.advance(1);
  assert.equal(n, 2, "視窗結束補抓一次(合併 3 次)");
  tm.advance(5000);
  assert.equal(n, 2, "沒有新事件就不再抓");
  r.trigger();
  assert.equal(n, 3, "超過視窗後再來 → 立刻抓");
});

test("cancel 取消待抓", () => {
  const tm = fakeTimers();
  let n = 0;
  const r = createThrottledRefresh(() => n++, 2000, tm);
  r.trigger(); r.trigger();
  r.cancel();
  tm.advance(3000);
  assert.equal(n, 1);
});
