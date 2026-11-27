-- =====================================================================
-- drill-bootstrap.sql — **只給拋棄式演練庫**:建立與正式 aaron-db 相同的角色模型 + 目標庫
--
-- 內容照抄 ~/aaron-coach/db/bin/aaron-db.sh 的 do_bootstrap(2026-11-21 版),改動只有:
--   - 沒有 replicator / 複寫槽 / aaron_drill 庫(演練不需要)
--   - 密碼從演練容器內的 /run/drill-secrets/*.pw 讀(drill.sh 產生的隨機值,只在 ~/aaron-coach-migration/drill/)
-- 切換日**不用這支**:正式庫用 `bash ~/aaron-coach/db/bin/aaron-db.sh bootstrap`(cutover.sh 呼叫)。
-- 兩邊若有出入,以 aaron-db.sh 為準並同步改這裡(docs/資料搬移.md §3)。
--
-- 分兩段:
--   :phase = 'cluster'  —— 連 postgres 庫:角色、目標庫(drill.sh 起容器後跑一次)
--   :phase = 'grants'   —— 連目標庫:schema / 物件權限與 default privileges(匯入後跑 = 切換日的「aaron-db.sh bootstrap」)
-- =====================================================================
\set ON_ERROR_STOP on
\if :{?phase}
\else
  \echo '用法:psql -v phase=cluster|grants -v db=aaron -f drill-bootstrap.sql'
  \quit
\endif

SELECT :'phase' = 'cluster' AS is_cluster \gset
\if :is_cluster
SELECT format('CREATE ROLE %I NOLOGIN', r) FROM unnest(ARRAY['aaron_owner']) r
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) \gexec
SELECT format('CREATE ROLE %I LOGIN', r) FROM unnest(ARRAY['aaron_app','aaron_migrate','aaron_backup']) r
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) \gexec
ALTER ROLE aaron_owner   NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE aaron_app     LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT 40;
ALTER ROLE aaron_migrate LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 3;
ALTER ROLE aaron_backup  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 5;
\set pw `cat /run/drill-secrets/aaron_app.pw`
ALTER ROLE aaron_app PASSWORD :'pw';
\set pw `cat /run/drill-secrets/aaron_migrate.pw`
ALTER ROLE aaron_migrate PASSWORD :'pw';
\set pw `cat /run/drill-secrets/aaron_backup.pw`
ALTER ROLE aaron_backup PASSWORD :'pw';
\unset pw
GRANT aaron_owner TO aaron_migrate WITH INHERIT TRUE, SET TRUE;
ALTER ROLE aaron_migrate SET role = 'aaron_owner';
ALTER ROLE aaron_migrate SET lock_timeout = '10s';
ALTER ROLE aaron_app SET statement_timeout = '15s';
ALTER ROLE aaron_app SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE aaron_app SET lock_timeout = '10s';
GRANT pg_read_all_data TO aaron_backup;
ALTER ROLE aaron_backup SET default_transaction_read_only = on;
-- 切換日的網址改寫(storage/rewrite.sh → media-url-rewrite.ts)以 aaron_migrate(= SET ROLE aaron_owner)跑,
-- 要 SET LOCAL session_replication_role = replica(不觸發 updated_at trigger);PG 15+ 可把這個參數的 SET 權授給非超級使用者。
-- 檢查的是 current_user(SET ROLE 之後 = aaron_owner)。正式 aaron-db.sh bootstrap 也要有同一行。
GRANT SET ON PARAMETER session_replication_role TO aaron_owner;
-- icu:ICU_LOCALE 定排序(雲端 = ICU en-US),LOCALE 仍給 libc en_US.UTF-8(= aaron-db.sh bootstrap 的寫法)
SELECT format('CREATE DATABASE %I OWNER aaron_owner TEMPLATE template0 ENCODING %L LOCALE_PROVIDER %s LOCALE %L', :'db', 'UTF8', :'prov', :'loc')
       || CASE WHEN :'prov' = 'icu' THEN format(' ICU_LOCALE %L', :'icu') ELSE '' END
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'db') \gexec
REVOKE ALL ON DATABASE postgres FROM PUBLIC;
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', :'db') \gexec
SELECT format('GRANT CONNECT, TEMPORARY ON DATABASE %I TO aaron_app, aaron_migrate, aaron_backup', :'db') \gexec
\else
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO aaron_app, aaron_backup;
GRANT USAGE, CREATE ON SCHEMA public TO aaron_owner;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO aaron_app;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO aaron_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO aaron_app;
ALTER DEFAULT PRIVILEGES FOR ROLE aaron_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO aaron_app;
ALTER DEFAULT PRIVILEGES FOR ROLE aaron_owner IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO aaron_app;
ALTER DEFAULT PRIVILEGES FOR ROLE aaron_owner IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO aaron_app;
\endif
