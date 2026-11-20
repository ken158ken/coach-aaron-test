/**
 * 既有問題修正(KD-16 ~ KD-19、KD-23)中「對照測試的假資料規模 / 平手順序測不到」的部分:對 NEW 後端(cand)直接驗。
 * OLD 在這些情況下的行為是錯的或未定義,所以不做新舊對照,而是驗新行為本身。每個測試後 _dev.reset() 還原。
 *
 *   cd backend && npm run test:fixes
 */
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { devEnv } from "../../__contract__/lib/devenv.js";
import { startBackend, stopBackend, superCand, api, token, C1, C2, type Backend } from "../../realtime/__tests__/helpers.js";

const PORT = Number(devEnv().CONTRACT_PORT_BASE || 55432) + 57;
let b: Backend;
const pool = superCand();

before(async () => { b = await startBackend("fixes", PORT); });
after(async () => { await stopBackend(b); await pool.query("SELECT _dev.reset()"); await pool.end(); });
afterEach(async () => { await pool.query("SELECT _dev.reset()"); });

test("KD-16(P-14):其他對話有 1,100 則較新的訊息時,舊對話的 last_message 仍正確(舊:全域取 1000 → null)", async () => {
  const { rows: [want] } = await pool.query(
    `SELECT id FROM chat_messages WHERE conversation_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`, [C1]);
  assert.ok(want, "fixture:C1 要有訊息");
  await pool.query(
    `INSERT INTO chat_messages (conversation_id, sender_id, content, message_type, created_at)
     SELECT $1, 1, 'bulk ' || g, 'user', now() + g * interval '1 ms' FROM generate_series(1, 1100) g`, [C2]);
  const r = await api(b.base, "GET", "/api/chat/conversations", token("coach"));
  assert.equal(r.status, 200);
  const list = r.json as Array<{ id: string; last_message: { id: number } | null }>;
  assert.equal(list.find((c) => c.id === C1)?.last_message?.id, want.id);
  assert.match(String((list.find((c) => c.id === C2)?.last_message as { content?: string } | null)?.content), /^bulk 1100$/);
});

test("KD-23(P-20):公開文章列表平手時分頁順序固定(published_at DESC, article_id DESC),頁與頁不重複、不漏", async () => {
  const pages: number[][] = [];
  for (let round = 0; round < 3; round++) {
    const ids: number[] = [];
    for (const page of [1, 2]) {
      const r = await api(b.base, "GET", `/api/articles?page=${page}&limit=3`, token("member"));
      assert.equal(r.status, 200);
      ids.push(...(r.json as { articles: Array<{ article_id: number }> }).articles.map((a) => a.article_id));
    }
    pages.push(ids);
  }
  assert.deepEqual(pages[1], pages[0]);
  assert.deepEqual(pages[2], pages[0]);
  assert.equal(new Set(pages[0]).size, pages[0].length, "頁與頁之間不重複");
  const { rows } = await pool.query(
    `SELECT article_id FROM articles WHERE status = 'published' AND deleted_at IS NULL ORDER BY published_at DESC, article_id DESC`);
  assert.deepEqual(pages[0], rows.map((x) => x.article_id).slice(0, pages[0].length));
});

test("KD-19(P-17):把群組管理員自己再加一次,role 不變(舊:被降成 member)", async () => {
  const r = await api(b.base, "POST", `/api/chat/conversations/${C2}/members`, token("coach"), { userIds: [1, "3", 3] });
  assert.equal(r.status, 200);
  const { rows } = await pool.query(`SELECT user_id, role FROM chat_participants WHERE conversation_id = $1 AND user_id IN (1, 3) ORDER BY user_id`, [C2]);
  assert.deepEqual(rows, [{ user_id: 1, role: "admin" }, { user_id: 3, role: "member" }]);
});

test("KD-18(P-16):同一對人已有兩個 DM → 回最早的那個,不再建新的", async () => {
  // member(3) ↔ coach(1) 已有 C1;再補一個較新的 DM
  await pool.query(`INSERT INTO chat_conversations (id, type, created_by, created_at) VALUES ('00000000-0000-4000-8000-0000000000dd', 'dm', 3, now())`);
  await pool.query(`INSERT INTO chat_participants (conversation_id, user_id, role) VALUES ('00000000-0000-4000-8000-0000000000dd', 3, 'member'), ('00000000-0000-4000-8000-0000000000dd', 1, 'member')`);
  const before = (await pool.query(`SELECT count(*)::int n FROM chat_conversations`)).rows[0].n;
  const r = await api(b.base, "POST", "/api/chat/conversations", token("member"), { partnerId: 1 });
  assert.equal(r.status, 200);
  const { rows: [earliest] } = await pool.query(
    `SELECT c.id FROM chat_conversations c WHERE c.type = 'dm' AND c.id IN (
       SELECT a.conversation_id FROM chat_participants a JOIN chat_participants b2 ON b2.conversation_id = a.conversation_id
        WHERE a.user_id = 3 AND b2.user_id = 1) ORDER BY c.created_at, c.id LIMIT 1`);
  assert.equal((r.json as { id: string; _existing?: boolean }).id, earliest.id);
  assert.equal((r.json as { _existing?: boolean })._existing, true);
  assert.equal((await pool.query(`SELECT count(*)::int n FROM chat_conversations`)).rows[0].n, before);
});

test("KD-17(P-15):DM 對象不存在 / 非數字、群組成員不存在 → 400,且不留下空對話", async () => {
  const count = async () => (await pool.query(`SELECT count(*)::int n FROM chat_conversations`)).rows[0].n;
  const n0 = await count();
  for (const partnerId of [99999, "abc", 1.5, -2]) {
    const r = await api(b.base, "POST", "/api/chat/conversations", token("member"), { partnerId });
    assert.equal(r.status, 400, String(partnerId));
  }
  const g = await api(b.base, "POST", "/api/chat/conversations/group", token("coach"), { title: "x", memberIds: [3, 99999] });
  assert.equal(g.status, 400);
  assert.equal(await count(), n0);
});
