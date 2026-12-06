/**
 * 「从心」本站账号系统（软件自带账号，与知乎 OAuth 完全独立）。
 *
 * 底线：
 *   1. **密码绝不存明文**：scrypt + 每账号唯一随机 salt，比较用 timingSafeEqual。
 *   2. **不回显任何敏感字段**：对外只见 nickname / username / created_at。
 *   3. **不污染知乎会话**：本站账号用独立 cookie `congxin_user`，不动 congxin_sid。
 *   4. **登录只代表本站身份**：读不到知乎真实数据——那仍需知乎凭据，绝不伪造。
 *
 * ⚠️ **2026-12-06（D88）：持久化从「写盘」改成「纯进程内存」。**
 *
 * ## 为什么改
 *
 * 队友 12-02 的版本把账号与会话写成 `server/data/*.json`（临时文件 + rename 原子替换 + `.bak` 备份），
 * 动机是**成立**的：发布平台可能多进程 / 多实例共享同一文件系统，各自持有内存副本会导致
 * 「刚注册就登录却报密码错误」「登录后刷新就掉线」——实时读写磁盘确实能消除这种不同步。
 *
 * 但**官方 AI Works 的云函数文件系统是只读的**：
 *   - `scripts/make-delivery.js` 的打包自检（`DISK_WRITE_PATTERNS`）会直接抛错 → **出不了包**；
 *   - 官方探测器会判 `E_DISK_WRITE_FORBIDDEN` + `E_LOCAL_PERSISTENCE` → **不能生成可上传 ZIP**。
 *
 * 也就是说，**写盘这条路在交付链上是走不通的**，不是「能跑但不优雅」。
 *
 * ## 改成什么样
 *
 * 账号与会话**只活在进程内存里**（两个 Map）。由此带来的两件事都**如实回给前端**，不假装能存住：
 *   - 进程重启 → 账号全没了（`/api/account/me` 回 `logged_in: false`）；
 *   - 多实例之间**不共享** → 同一个账号在另一个实例上「不存在」。
 *
 * `persisted` 恒为 `false`，`isMemoryOnly()` 恒为 `true` —— 前端据此显示
 * 「当前部署不持久保存账号，重启服务后需重新注册」。
 *
 * ## 交付版更进一步：整个账号功能默认关闭
 *
 * `config.allowLocalAccount === false` 时（交付版由 `scripts/make-delivery.js` 写入），
 * 注册 / 登录接口直接拒绝，首页的「登录 / 注册」入口由**服务端下发时隐藏**
 * （见 `server/src/lib/web-static.js`），与提报声明「账号登录 = 否」一致。
 * 源码里功能完整保留，本地开发（单机单进程）照常可用。
 */

import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const COOKIE_NAME = 'congxin_user';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 天
const MAX_SESSIONS = 500;
const KEY_LEN = 64;

/** 账号表 / 会话表 —— **只存在进程内存里**（见文件头 D88 说明）。 */
const memAccounts = new Map();
const memSessions = new Map();

function hashPassword(password, salt) {
  return scryptSync(String(password), salt, KEY_LEN).toString('hex');
}

/** 清理过期会话。返回被清掉的条数。 */
function pruneSessions() {
  const now = Date.now();
  let removed = 0;
  for (const [token, session] of memSessions) {
    if (now > session.expiresAt) {
      memSessions.delete(token);
      removed += 1;
    }
  }
  return removed;
}

/** 对外安全的用户视图：绝不携带 salt / hash / 密码。 */
function publicUser(a) {
  return {
    username: a.username,
    nickname: a.nickname || a.username,
    created_at: a.created_at,
    logins: a.logins || 0,
  };
}

/** 校验用户名：2-24 字，中英文数字下划线横线。 */
export function validUsername(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  return /^[\w\u4e00-\u9fa5-]{2,24}$/.test(s) ? s : null;
}

/** 校验密码：6-128 字。 */
export function validPassword(v) {
  const s = typeof v === 'string' ? v : '';
  return s.length >= 6 && s.length <= 128 ? s : null;
}

/** 建会话并发 token（只写内存）。 */
function issueSession(username) {
  pruneSessions();
  const token = randomBytes(32).toString('hex');
  memSessions.set(token, { token, username, createdAt: Date.now(), expiresAt: Date.now() + SESSION_TTL_MS });
  // 容量上限：丢最早的
  if (memSessions.size > MAX_SESSIONS) {
    const oldest = [...memSessions.entries()].sort((x, y) => x[1].createdAt - y[1].createdAt)[0];
    if (oldest) memSessions.delete(oldest[0]);
  }
  return token;
}

/** 注册。返回 { user, token, persisted }。 */
export function register(usernameRaw, passwordRaw, nicknameRaw) {
  const username = validUsername(usernameRaw);
  const password = validPassword(passwordRaw);
  if (!username) throw { code: 'BAD_USERNAME' };
  if (!password) throw { code: 'BAD_PASSWORD' };
  if (memAccounts.has(username)) throw { code: 'EXISTS' };

  const salt = randomBytes(16).toString('hex');
  const record = {
    username,
    nickname: (typeof nicknameRaw === 'string' && nicknameRaw.trim()) ? nicknameRaw.trim().slice(0, 24) : username,
    salt,
    hash: hashPassword(password, salt),
    created_at: Date.now(),
    logins: 0,
  };
  memAccounts.set(username, record);
  const token = issueSession(username);
  // 纯内存 → 永远没有真正持久化。如实回 false，前端会提示「重启需重新注册」。
  return { user: publicUser(record), token, persisted: false };
}

/** 登录。返回 { user, token, persisted }。 */
export function login(usernameRaw, passwordRaw) {
  const username = validUsername(usernameRaw);
  const password = validPassword(passwordRaw);
  if (!username || !password) throw { code: 'BAD_CREDENTIALS' };
  const a = memAccounts.get(username);
  if (!a) throw { code: 'BAD_CREDENTIALS' };

  const calc = Buffer.from(hashPassword(password, a.salt), 'hex');
  const stored = Buffer.from(a.hash, 'hex');
  if (calc.length !== stored.length || !timingSafeEqual(calc, stored)) {
    throw { code: 'BAD_CREDENTIALS' };
  }

  a.logins = (a.logins || 0) + 1;
  const token = issueSession(username);
  return { user: publicUser(a), token, persisted: false };
}

/** 由 token 取当前登录用户；过期 / 无效返回 null。 */
export function userByToken(token) {
  if (!token) return null;
  pruneSessions();
  const s = memSessions.get(String(token));
  if (!s) return null;
  if (Date.now() > s.expiresAt) {
    memSessions.delete(String(token));
    return null;
  }
  const a = memAccounts.get(s.username);
  return a ? publicUser(a) : null;
}

/** 登出：清会话（只清内存）。 */
export function logout(token) {
  if (!token) return false;
  return memSessions.delete(String(token));
}

/** 从请求读本站账号 cookie。 */
export function readUserCookie(req) {
  const raw = req?.headers?.cookie;
  if (!raw) return null;
  for (const part of String(raw).split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === COOKIE_NAME) {
      try { return decodeURIComponent(part.slice(idx + 1).trim()); }
      catch { return part.slice(idx + 1).trim(); }
    }
  }
  return null;
}

/** 写本站账号 cookie（HttpOnly / SameSite=Lax / Secure 由调用方传入）。 */
export function setUserCookie(res, token, secure) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/', 'HttpOnly', 'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', [
    ...(Array.isArray(res.getHeader('Set-Cookie')) ? res.getHeader('Set-Cookie') :
        res.getHeader('Set-Cookie') ? [res.getHeader('Set-Cookie')] : []),
    parts.join('; '),
  ]);
}

/** 清本站账号 cookie。 */
export function clearUserCookie(res, secure) {
  const parts = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', [
    ...(Array.isArray(res.getHeader('Set-Cookie')) ? res.getHeader('Set-Cookie') :
        res.getHeader('Set-Cookie') ? [res.getHeader('Set-Cookie')] : []),
    parts.join('; '),
  ]);
}

/**
 * 当前是不是「只存内存」。
 *
 * ⚠️ D88 起**恒为 true** —— 不再有「文件系统可写」这个分支。
 *    保留这个导出是因为前端要靠它显示「重启需重新注册」的提示。
 */
export function isMemoryOnly() {
  return true;
}

/** 账号数（给 health 看，不含任何用户信息）。 */
export function accountCount() {
  return memAccounts.size;
}
