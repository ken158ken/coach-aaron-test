# Android App(`mobile/aaron_app`)在純 PG 切換後的影響與之後改版要做的事

> W5 時讀 App 原始碼整理(2026-11-21)。**這次不改 App**(使用者決定:沒人裝)。App 程式本身沒有任何改動。

## 1. App 對 Supabase 的依賴(全部)

| 位置 | 用途 |
|---|---|
| `pubspec.yaml:40` `supabase_flutter: ^2.8.4` | 唯一的 Supabase 套件 |
| `lib/main.dart:22-36` | 有 `--dart-define=SUPABASE_ANON_KEY` 時 `Supabase.initialize(url, anonKey)`;沒有就跳過 |
| `lib/core/env.dart:11-18` | `SUPABASE_URL`(預設 `https://nalerberllvvbalfmadf.supabase.co`)、`SUPABASE_ANON_KEY`(無預設) |
| `lib/features/chat/realtime.dart` | 訂閱公開 broadcast 頻道 `conv-{uuid}` 的 `new_message`;Supabase 未初始化時回 no-op |
| `lib/features/chat/chat_providers.dart:40` | 對話頁 `MessagesNotifier` 進頁時抓一次訊息,之後**只靠** realtime 增量 |

**沒有**:直接查表(PostgREST)、Storage 上傳 / 下載、Auth、`user-{id}` 通知頻道、`members_changed`。其餘全部走 API(`lib/core/api_client.dart`,`Authorization: Bearer`,base = `Env.apiBaseUrl`);圖片是 API 回的網址直接 `CachedNetworkImage` / `Image.network` 載入(11 處)。

## 2. 切換之後

| 功能 | 狀態 | 說明 |
|---|---|---|
| 聊天對話頁的**即時新訊息** | ❌ 失效 | 後端不再對 Supabase broadcast。對話頁沒有輪詢(`realtime.dart` 註解說 fallback polling,實際只有對話清單有下拉重整)→ 別人傳的訊息要**離開再進入對話頁**(或重開 App)才看得到。自己送的訊息照常(API 回應直接加進畫面) |
| 對話清單 | ✅ 照常 | 進頁抓、下拉重整、`invalidate` |
| 通知鈴鐺 / 未讀數 | ✅ 照常 | `notifications_providers.dart` 本來就是每 30 秒輪詢 API,不用 Supabase |
| FCM 推播(App 在背景) | ✅ 照常 | 後端 `utils/notifications.ts` 的 FCM 分流沒動 |
| 登入、課程、文章、影片、預約、送訊息 / 圖片 | ✅ 照常 | 全走 API;圖片網址改成 `https://aaron-coach.com/media/…` 絕對網址(W6)後照常載入 |
| **前提** | ⚠ | 上面「照常」都假設 App 的 `API_URL` 指向 `https://aaron-coach.com`。程式預設值是 `https://coach-aaron-redesign.vercel.app`;已發佈的 APK 用什麼 `--dart-define` **未查證**。若仍指向 Vercel 舊部署,會讀到凍結的 Supabase 舊資料、寫入失敗 |

### 2.1 安全注意(與 App 改不改無關)

只要舊 Supabase 專案的 Realtime 還開著,用 anon key(在舊前端 bundle 與舊 APK 裡)的任何人仍可**訂閱或送出**公開 broadcast `conv-{uuid}`。切換後後端不再送真資料進去,所以**不會再外洩新內容**;但若有人裝著舊 App 且有 anon key,攻擊者可以對已知對話 uuid **送假訊息**進 App 畫面。→ 切換完成後(W9/W10)在 Supabase 後台關掉 Realtime 或刪除專案,即可消除。

## 3. 之後要改版時(改哪裡)

1. `pubspec.yaml`:拿掉 `supabase_flutter`。
2. `lib/main.dart:22-36`:拿掉 Supabase 初始化。
3. `lib/core/env.dart`:刪 `SUPABASE_URL` / `SUPABASE_ANON_KEY`;`API_URL` 預設改成 `https://aaron-coach.com`。
4. `lib/features/chat/realtime.dart` 改成讀 `GET {API_URL}/api/realtime/stream`(格式見 `docs/即時通訊.md` §3):
   - Dart `http` 的 `Client.send(Request)` 拿 `StreamedResponse`,`stream.transform(utf8.decoder)` 後以空行切事件;帶 `Authorization: Bearer <token>`(`auth_storage.dart` 裡那個),**不要**把 token 放網址。
   - 一個 App 一條連線,在本機依 `conversation_id` 分派(取代每個對話各訂一個頻道);`new_notification` 可直接更新鈴鐺,省掉 30 秒輪詢。
   - 收到 `hello` / `resync` → 重抓目前對話(`MessagesNotifier.refresh()` 改成只補新的 id)與未讀數;收到 `reconnect` → 0.2–1 秒後重連;其他斷線 → 指數退避 1→30 秒 + 抖動;45 秒沒收到任何位元組(伺服器每 20 秒 `: ping`)視為斷線。
   - App 進背景(`AppLifecycleState.paused`)就關連線,回前景重連(背景靠 FCM);401 → 停止,等重新登入。
   - 可以直接照抄網頁版的邏輯:`frontend/src/services/social/realtime.client.ts`(無相依、有完整單元測試 `frontend/scripts/realtime-client.test.ts`)。
5. 每使用者同時 10 條連線的上限是網頁分頁 + App 一起算。
