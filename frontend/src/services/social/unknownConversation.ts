/**
 * 「收到不認得的對話」→ 重抓對話清單,節流:第一次立刻抓;之後 intervalMs 內再來的合併成視窗結束時再抓一次。
 * (別人新開 DM 時一次可能連來好幾則訊息,不要每則都打一次 GET /api/chat/conversations)
 * 純函式 + 可注入計時器,方便單元測試(frontend/scripts/unknown-conversation.test.ts)。
 */
export interface Timers {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (h: unknown) => void;
}

export function createThrottledRefresh(
  refresh: () => void,
  intervalMs = 2000,
  timers: Timers = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  },
): { trigger: () => void; cancel: () => void } {
  let last = -Infinity;
  let pending: unknown = null;
  const fire = () => {
    pending = null;
    last = timers.now();
    refresh();
  };
  return {
    trigger() {
      const wait = last + intervalMs - timers.now();
      if (wait <= 0 && pending === null) return fire();
      if (pending === null) pending = timers.setTimeout(fire, Math.max(wait, 0));
    },
    cancel() {
      if (pending !== null) timers.clearTimeout(pending);
      pending = null;
    },
  };
}
