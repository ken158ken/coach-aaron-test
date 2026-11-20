// 實測 postgrest-js .range() 遇到 NaN / 負數 / 小數 / 超出範圍時 PostgREST 14 的回應(db/helpers.ts rangeToLimit 依此對齊)
//   cd backend && node --import tsx __contract__/tools/postgrest-range-edge-cases.mts
import { importLegacy } from "../lib/apps.js";
// 舊套件只在基準版 node_modules(W7 起 backend 沒有 @supabase 相依)
const { PostgrestClient } = await importLegacy<{ PostgrestClient: any }>("@supabase/postgrest-js");
import { devEnv } from "../lib/devenv.js";
const env = devEnv();
const pg = new PostgrestClient(env.PGRST_URL, { headers: { Authorization: `Bearer ${env.SERVICE_KEY}` } });
for (const [f, t] of [[NaN, NaN], [-20, -1], [0, NaN], [NaN, 19], [5, 4], [0, -1], [1.5, 3.5], [10, 9]]) {
  const r = await pg.from("users").select("user_id", { count: "exact" }).order("user_id").range(f as number, t as number);
  console.log(f, t, r.status, JSON.stringify(r.data)?.slice(0, 80), r.count, r.error?.code, r.error?.message);
}
