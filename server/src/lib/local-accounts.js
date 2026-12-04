/**
 * 「从心」本站账号系统（软件自带账号，与知乎 OAuth 完全独立）。
 *
 * 底线：
 *   1. **密码绝不存明文**：scrypt + 每账号唯一随机 salt，比较用 timingSafeEqual。
 *   2. **不回显任何敏感字段**：对外只见 nickname / username / created_at。
 *   3. **不污染知乎会话**：本站账号用独立 cookie `congxin_user`，不动 congxin_sid。
 *   4. **登录只代表本站身份**：读不到知乎真实数据——那仍需知乎凭据，绝不伪造。
 *
 * 持久化（2026-12-02 重构）：
 *   账号 → server/data/accounts.json，会话 → server/data/sessions.json（均在 .gitignore）。
 *   **每次读/写都实时同步磁盘**，不再依赖进程内存缓存。
 *   原因：发布平台可能多进程/多实例共享同一文件系统，各自持有内存副本会导致
 *   「刚注册就登录却报密码错误」「登录后刷新就掉线」——实时读写磁盘彻底消除这种不同步。
 *   写盘用临时文件 + rename 原子替换，并留 .bak 滚动备份；文件系统只读时降级为内存兜底。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(HERE, '../..', '..');
const DATA_DIR = path.join(PROJECT_ROOT, 'server', 'data');
const DATA_FILE = path.join(DATA_DIR, 'accounts.json');
const SESSION_FILE = path.join(DATA_DIR, 'sessions.json');

const COOKIE_NAME = 'congxin_user';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 天
const MAX_SESSIONS = 500;
const KEY_LEN = 64;

/** 内存兜底：文件系统只读时用。正常情况永远以磁盘为准。 */
let memAccounts = new Map();
let memSessions = new Map();
let fileWritable = true;

function hashPassword(password, salt) {
  return scryptSync(String(password), salt, KEY_LEN).toString('hex');
}

/** 原子写一个 JSON 文件，成功后立即生效；失败抛错由调用方降级。 */
function atomicWrite(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // 覆盖前留一份 .bak（旧内容有效才留），防误删/写坏。
  try {
    if (fs.existsSync(file)) {
      const cur = fs.readFileSync(file, 'utf8');
      if (cur.trim()) fs.writeFileSync(file + '.bak', cur, { mode: 0o600 });
    }
  } catch { /* 备份失败不阻断主写入 */ }
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** 读一个 JSON 数组文件；主文件空/坏时回退 .bak；都读不到返回 null。 */
function readArray(file) {
  const read = (f) => {
    try {
      const arr = JSON.parse(fs.readFileSync(f, 'utf8'));
      return Array.isArray(arr) ? arr : null;
    } catch { return null; }
  };
  const main = read(file);
  return (main && main.length) ? main : read(file + '.bak');
}

/** 实时从磁盘读账号 Map；失败用内存兜底。 */
function loadAccounts() {
  const arr = readArray(DATA_FILE);
  if (arr) { memAccounts = new Map(arr.map((a) => [a.username, a])); fileWritable = true; }
  return memAccounts;
}

/** 实时从磁盘读会话 Map；失败用内存兜底。 */
function loadSessions() {
  const arr = readArray(SESSION_FILE);
  if (arr) { memSessions = new Map(arr.map((s) => [s.token, s])); fileWritable = true; }
  // 清理过期会话
  const now = Date.now();
  let changed = false;
  for (const [t, s] of memSessions) {
    if (now > s.expiresAt) { memSessions.delete(t); changed = true; }
  }
  if (changed) saveSessions();
  return memSessions;
}

function saveAccounts() {
  try { atomicWrite(DATA_FILE, [...memAccounts.values()]); return true; }
  catch { fileWritable = false; return false; }
}
function saveSessions() {
  try { atomicWrite(SESSION_FILE, [...memSessions.values()]); return true; }
  catch { fileWritable = false; return false; }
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

/** 建会话并发 token（写磁盘）。 */
function issueSession(username) {
  loadSessions();
  const token = randomBytes(32).toString('hex');
  memSessions.set(token, { token, username, createdAt: Date.now(), expiresAt: Date.now() + SESSION_TTL_MS });
  // 容量上限：丢最早的
  if (memSessions.size > MAX_SESSIONS) {
    const oldest = [...memSessions.entries()].sort((x, y) => x[1].createdAt - y[1].createdAt)[0];
    if (oldest) memSessions.delete(oldest[0]);
  }
  saveSessions();
  return token;
}

/** 注册。返回 { user, persisted }，失败抛 { code }。 */
export function register(usernameRaw, passwordRaw, nicknameRaw) {
  const accounts = loadAccounts();
  const username = validUsername(usernameRaw);
  const password = validPassword(passwordRaw);
  if (!username) throw { code: 'BAD_USERNAME' };
  if (!password) throw { code: 'BAD_PASSWORD' };
  if (accounts.has(username)) throw { code: 'EXISTS' };

  const salt = randomBytes(16).toString('hex');
  const record = {
    username,
    nickname: (typeof nicknameRaw === 'string' && nicknameRaw.trim()) ? nicknameRaw.trim().slice(0, 24) : username,
    salt,
    hash: hashPassword(password, salt),
    created_at: Date.now(),
    logins: 0,
  };
  accounts.set(username, record);
  const persisted = saveAccounts();
  const token = issueSession(username);
  return { user: publicUser(record), token, persisted };
}

/** 登录。返回 { user, token, persisted }，失败抛 { code }。 */
export function login(usernameRaw, passwordRaw) {
  // 每次登录实时读磁盘账号——多实例共享文件时，绝不因为进程内存过期而误报「密码错误」。
  const accounts = loadAccounts();
  const username = validUsername(usernameRaw);
  const password = validPassword(passwordRaw);
  if (!username || !password) throw { code: 'BAD_CREDENTIALS' };
  const a = accounts.get(username);
  if (!a) throw { code: 'BAD_CREDENTIALS' };

  const calc = Buffer.from(hashPassword(password, a.salt), 'hex');
  const stored = Buffer.from(a.hash, 'hex');
  if (calc.length !== stored.length || !timingSafeEqual(calc, stored)) {
    throw { code: 'BAD_CREDENTIALS' };
  }

  a.logins = (a.logins || 0) + 1;
  const persisted = saveAccounts();
  const token = issueSession(username);
  return { user: publicUser(a), token, persisted };
}

/** 由 token 取当前登录用户；过期/无效返回 null。会话也实时读磁盘。 */
export function userByToken(token) {
  if (!token) return null;
  const sessions = loadSessions();
  const s = sessions.get(String(token));
  if (!s) return null;
  if (Date.now() > s.expiresAt) { sessions.delete(String(token)); saveSessions(); return null; }
  const accounts = loadAccounts();
  const a = accounts.get(s.username);
  return a ? publicUser(a) : null;
}

/** 登出：清会话（写磁盘）。 */
export function logout(token) {
  if (!token) return false;
  const sessions = loadSessions();
  const ok = sessions.delete(String(token));
  saveSessions();
  return ok;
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

/** 当前是否处于只读文件系统降级（只在内存里）。 */
export function isMemoryOnly() {
  return !fileWritable;
}

/** 账号数（给 health 看，不含任何用户信息）。 */
export function accountCount() {
  return loadAccounts().size;
}
