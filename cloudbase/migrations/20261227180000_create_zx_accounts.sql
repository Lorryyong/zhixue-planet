-- 2026-12-27 uni-app 迁移 P2：账号密码登录表（安卓端登录 → 映射现有 openid，数据零迁移）
-- 绑定路径：用户先在小程序内设账号密码（apiGateway auth.bind，openid 来自微信上下文写入本表），
-- 安卓端 auth.login 验密后签发 token，载荷 studentId = 本表 openid，业务数据与小程序同一份。
-- 口令存储格式与 zx_admin_accounts 一致：scrypt$<saltHex>$<hashHex>（加盐慢哈希），明文不入库。
-- username 由应用层统一转小写后写入（账号不区分大小写），故唯一索引可直接建在 username 上。
-- openid 可空：为将来「纯安卓注册、后绑定小程序」预留（首版只走先小程序设账号一条路，
-- 未绑定 openid 的账号登录时网关拒绝签发业务 token）；非空时唯一，一个 openid 只绑一个账号，
-- 一个账号只绑一个 openid，防抢绑的最后一道闸在唯一索引（应用层另有显式校验与明确报错）。
-- fail_count / locked_until：登录防爆破，口径与 adminAuth 一致（连续失败 5 次锁 15 分钟）。
-- 回滚：DROP TABLE IF EXISTS zx_accounts;（仅删账号映射，不影响 zx_users 等业务数据）

CREATE TABLE IF NOT EXISTS zx_accounts (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  openid        TEXT,
  fail_count    INT NOT NULL DEFAULT 0,
  locked_until  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_zx_accounts_username ON zx_accounts (username);
CREATE UNIQUE INDEX IF NOT EXISTS uq_zx_accounts_openid   ON zx_accounts (openid) WHERE openid IS NOT NULL;
