/**
 * 對照測試的「即時事件」副作用擷取(W5:Supabase Realtime → PG NOTIFY)。
 *
 *   OLD(改寫前):supabase-js 的 channel(topic).send() → 假閘道 POST /realtime/v1/api/broadcast,
 *                 本體 {messages:[{topic, event, payload, private}]}(gateway.ts 記錄)
 *   NEW(改寫後):realtime/publish → `pg_notify('aaron_rt', 信封)`;這裡在 cand 開一條 LISTEN 收下來
 *
 * 兩邊都換算成同一個正規形狀再比:`{ kind: "realtime", topic, event, payload }`
 *   topic:OLD 取 messages[].topic;NEW 由信封範圍推得(conv → `conv-{uuid}`、user → `user-{id}`,
 *          = 舊頻道名,所以「送給誰」照樣逐字比對)
 *   payload:NEW 信封若因過大改送參照(ref),這裡用同一條 SQL 從 cand 讀回(與正式收件端同一路徑)
 * 比不到的只有 NEW 獨有的 `x`(members_changed removed 的額外收件人,= payload.userIds,由 realtime 測試另外驗)。
 * OLD 若出現 private: true 的廣播會保留該欄位 → 與 NEW 不同而失敗(不會悄悄被吃掉)。
 */
import pg from "pg";
import type { SideEffect } from "./gateway.js";
import { decodeEnvelope, legacyTopicOf, NOTIFY_CHANNEL, HYDRATE_CHAT_MESSAGE_SQL, HYDRATE_NOTIFICATION_SQL } from "../../realtime/protocol.js";
import { jsonCompatibleTypes } from "../../db/types.js";

export interface RealtimeEffect {
  kind: "realtime";
  topic: string;
  event: string;
  payload: unknown;
  private?: true;
  /** 無法辨識的原始內容(格式不對時保留,讓比對失敗) */
  raw?: unknown;
}

/** 閘道記錄的副作用 → { storage: 原樣, realtime: 正規形狀 } */
export function splitGatewayEffects(effs: SideEffect[]): { storage: SideEffect[]; realtime: RealtimeEffect[] } {
  const storage: SideEffect[] = [];
  const realtime: RealtimeEffect[] = [];
  for (const e of effs) {
    if (e.kind !== "realtime") {
      storage.push(e);
      continue;
    }
    const msgs = (e.detail as { messages?: unknown } | null)?.messages;
    if (e.method === "POST" && e.path.split("?")[0].endsWith("/api/broadcast") && Array.isArray(msgs)) {
      for (const m of msgs as Array<Record<string, unknown>>) {
        const r: RealtimeEffect = { kind: "realtime", topic: String(m.topic), event: String(m.event), payload: m.payload };
        if (m.private) r.private = true;
        realtime.push(r);
      }
    } else {
      realtime.push({ kind: "realtime", topic: "?", event: "?", payload: null, raw: e });
    }
  }
  return { storage, realtime };
}

/** 在 cand 上 LISTEN aaron_rt,把 NEW 送出的信封換算成正規形狀 */
export class NotifyTap {
  private client: pg.Client;
  private raw: string[] = [];

  constructor(connectionString: string) {
    this.client = new pg.Client({ connectionString, types: jsonCompatibleTypes, options: "-c TimeZone=UTC" });
  }

  async start(): Promise<void> {
    await this.client.connect();
    this.client.on("notification", (m) => {
      if (m.channel === NOTIFY_CHANNEL) this.raw.push(m.payload ?? "");
    });
    await this.client.query(`LISTEN ${NOTIFY_CHANNEL}`);
  }

  /** 取走目前收到的事件(依收到順序 = NEW 行程內的送出順序) */
  async take(): Promise<RealtimeEffect[]> {
    const texts = this.raw;
    this.raw = [];
    const out: RealtimeEffect[] = [];
    for (const t of texts) {
      const env = decodeEnvelope(t);
      if (!env) {
        out.push({ kind: "realtime", topic: "?", event: "?", payload: null, raw: t });
        continue;
      }
      let payload: unknown = env.p;
      if (payload === undefined && env.ref) {
        const sql = env.ref.t === "chat_messages" ? HYDRATE_CHAT_MESSAGE_SQL : HYDRATE_NOTIFICATION_SQL;
        const { rows } = await this.client.query(sql, [env.ref.id]);
        payload = rows[0] ?? null;
      }
      out.push({ kind: "realtime", topic: legacyTopicOf(env), event: env.e, payload });
    }
    return out;
  }

  async stop(): Promise<void> {
    await this.client.end().catch(() => undefined);
  }
}
