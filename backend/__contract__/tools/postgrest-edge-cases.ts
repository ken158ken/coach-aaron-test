/**
 * 實測 PostgREST 14 + postgrest-js 2.91 在邊界情況的行為(規範 §2「實測紀錄」的來源)。
 *   cd backend && node --import tsx __contract__/tools/postgrest-edge-cases.ts
 * 會寫 oracle(marquee_items / user_course_price_visibility / whispers);跑完執行 dev/scripts/reset.sh 還原。
 */
import { devEnv } from "../lib/devenv.js";
const env = devEnv();
import { importLegacy } from "../lib/apps.js";
// 舊套件只在基準版 node_modules(W7 起 backend 沒有 @supabase 相依)
const { PostgrestClient } = await importLegacy<{ PostgrestClient: any }>("@supabase/postgrest-js");
const pg = new PostgrestClient(env.PGRST_URL, { headers: { Authorization: `Bearer ${env.SERVICE_KEY}`, apikey: env.SERVICE_KEY } });
const show = (l: string, r: any) => console.log(l, JSON.stringify({ status: r.status, data: r.data, error: r.error, count: r.count }).slice(0, 400));
show("empty patch single", await pg.from("marquee_items").update({}).eq("id", 1).select().single());
show("empty patch no select", await pg.from("marquee_items").update({}).eq("id", 1));
show("patch 0 rows single", await pg.from("marquee_items").update({ icon: "x" }).eq("id", 999).select().single());
show("patch 0 rows no select", await pg.from("marquee_items").update({ icon: "x" }).eq("id", 999));
show("range beyond count", await pg.from("orders").select("order_id", { count: "exact" }).order("order_id").range(100, 119));
show("range beyond no count", await pg.from("orders").select("order_id").order("order_id").range(100, 119));
show("head count", await pg.from("orders").select("*", { count: "exact", head: true }));
show("in empty", await pg.from("users").select("user_id").in("user_id", []));
show("eq null", await pg.from("users").select("user_id").eq("display_name", null as any));
show("single 2 rows", await pg.from("users").select("user_id").lt("user_id", 3).single());
show("maybeSingle 2 rows", await pg.from("users").select("user_id").lt("user_id", 3).maybeSingle());
show("bad uuid", await pg.from("chat_conversations").select("id").eq("id", "nope").maybeSingle());
show("undefined eq", await pg.from("users").select("user_id").eq("user_id", undefined as any));
show("delete no filter", await pg.from("whispers").delete());
show("insert array mixed keys", await pg.from("marquee_items").insert([{ type: "cert", label: "a", icon: "i" }, { type: "stat", label: "b" }]).select("label, icon, sub"));
show("upsert", await pg.from("user_course_price_visibility").upsert({ user_id: 3, course_id: 1, show_price: true }, { onConflict: "user_id,course_id" }).select("id, show_price"));
show("limit default rows", { status: 0, data: ((await pg.from("traffic_events").select("id")).data ?? []).length, error: null, count: null });
show("int text eq", await pg.from("users").select("user_id").eq("user_id", "3"));
show("ilike star", await pg.from("users").select("user_id").ilike("email", "%amy*member%"));
