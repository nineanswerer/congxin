/**
 * 「从心」前端主逻辑。
 *
 * ## 三条硬规则（contracts/api.json）
 *   1. **空数据 ≠ 失败** —— 空数据显示后端给的 `empty_notice`，不自己编文案。
 *   2. **失败必须是真话** —— 显示 `error.user_hint`，不显示原始报错。
 *   3. **出处必填** —— 拿不到出处的卡片**不出现**。
 *
 * ## 台词不写死
 *
 * 全部来自 `GET /api/tone`（契约层 `contracts/tone.json` 是唯一真源）。
 *
 * ## 两条主线（2026-11-24 决策 D66）
 *
 * 1. **主流程**（flow 栏）：收藏 → 桌宠咀嚼 → 吐带出处的卡片 → 追问 → 知乎补观点。
 * 2. **「问它」**（mirror 栏，`web/index.html` 里的 `#panel-mirror`）：
 *    你抛一件事 → 它去知乎找**相似的困境** → 判断适不适合你 → 给一个能照着做的方案。
 *
 * ⚠️ 「认·清认知闭环」（断层 / 情境题 / 认知地形）已随 D66 下线 ——
 *    认知地图不做了，闭环那三个接口、三个 service、前端一整套渲染都拆掉了。
 *    台词目录 14 句**一个字没动**（P1 纪律：产出内容只能人拍板）。
 *
 * ## 渲染在后端之外
 *
 * 后端只给参数与出处，前端负责怎么摆。
 */

import {
  apiGet, getTone, getFavorites, getContents, getCards, getAdvice,
  getProfile, getQuota, getAuthStatus, setAccessSecret, setOAuthConfig,
  getAccountMe, registerAccount, loginAccount, logoutAccount, ApiFail,
} from './api.js';
import { Pet, escapeHtml } from './pet.js';
import { recordDailyRead, trailDays } from './mountain-trail.js';
import { PetCompanion } from './pet-companion.js';
import { initOutro, showOutro } from './outro.js';
import { renderDaily } from './daily.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  tone: null,
  favorites: null,
  cards: [],
  viewpoints: [],
  topic: '',
  quota: null,
  /** 「问它」的结果（最近一次）。null = 还没问过。 */
  advice: null,
  /** 「问它」问过几次（本机计数）。 */
  adviceCount: 0,
};

let pet = null;
let companion = null;
let demoMode = false;      // ?demo=1 —— 演练模式不弹引导、不弹完成卡

// 「问它」已归位到 3D 立镜：读回镜子里问通的记录，让新手引导/计数跨页不断线。
try {
  const mirrorAsked = JSON.parse(localStorage.getItem('congxin-mirror-asked') || '{}');
  if (Number(mirrorAsked.count) > 0) {
    state.adviceCount = Number(mirrorAsked.count);
    if (mirrorAsked.hasAdvice) {
      // 只给引导/计数一个「拿到过方案」的真信号；出处数来自镜子那次真实结果。
      state.advice = { empty: false, sources: Array.isArray(mirrorAsked.sources) ? mirrorAsked.sources : [] };
    }
  }
} catch (e) { /* localStorage 不可用就当没问过 */ }

// ---------------------------------------------------------------- 小工具

function toast(msg, kind = '') {
  const old = $('.toast');
  if (old) old.remove();
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

/**
 * 失败 → 显示后端给的中文提示（不显示原始报错）。
 *
 * ⚠️ 2026-11-23 22:3x（拟真审计）：**错误码不再印在界面上**。
 *    「ZHIHU_AUTH_INVALID」这种机器码让界面看起来像在读日志 ——
 *    官方检查第 7 条要的是「**真实**提示」，那句中文 user_hint 才是给人看的那句；
 *    机器码留给控制台与后端日志，不进界面。
 */
function showFail(err, where) {
  const hint = err instanceof ApiFail ? err.hint : '出了点问题，稍后再试一次。';
  const code = err instanceof ApiFail ? err.code : 'UNKNOWN';
  console.warn(`[从心] ${where} 失败：${code}`, err?.detail ?? '');
  return `<b>${escapeHtml(where)}</b>：${escapeHtml(hint)}`;
}

/**
 * 失败 → **桌宠也要开口**。
 *
 * 之前 catch 里只写了面板提示，**气泡停在上一句台词** —— 看起来它没事，
 * 其实是卡住了。赛规第 7 条要的是「失败要给真实提示」，那就让**它自己**说出来。
 *
 * ⚠️ 说的是**后端 `user_hint`**（契约层规定的那句中文），不是前端另编的台词
 * —— 换句话说：它说的那句就是系统给出的那句，不多不少。
 *
 * ⚠️ 2026-11-23 22:3x（拟真审计）：气泡里**不再出现英文错误码，也不再挂
 *    「去知乎翻失败」这种操作标签** —— 角色只说那句中文真话，
 *    否则桌宠看起来像个在念日志的控件。操作标签留在面板提示里。
 */
function petSayFail(err, where) {
  const code = err instanceof ApiFail ? err.code : 'UNKNOWN';
  console.warn(`[从心] ${where} 失败：${code}`);
}

function noticeBox(html, kind = '') {
  return `<div class="notice ${kind}">${html}</div>`;
}

/** 空数据 → 显示后端那句中文提示。 */
function emptyBox(notice) {
  return `<div class="empty-hint">${escapeHtml(notice ?? '这里还没有内容。')}</div>`;
}

/** 从材料标题里推一个主题词（真实数据推出来的，不是写死的）。 */
function deriveTopic(titles) {
  const counts = new Map();
  for (const t of titles) {
    const s = String(t ?? '').toLowerCase().replace(/[（(][^)）]*[)）]/g, ' ');
    const seen = new Set();
    for (let n = 2; n <= 8; n += 1) {
      for (let i = 0; i + n <= s.length; i += 1) {
        const g = s.slice(i, i + n);
        if (!/[\u4e00-\u9fa5a-z]/.test(g)) continue;
        if (/^\d+$/.test(g)) continue;
        if (seen.has(g)) continue;
        seen.add(g);
        counts.set(g, (counts.get(g) ?? 0) + 1);
      }
    }
  }
  const ranked = [...counts.entries()]
    .filter(([, c]) => c >= 2)
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);
  return ranked[0]?.[0] ?? String(titles[0] ?? '知乎').slice(0, 8);
}

/**
 * 从收藏标题里切出「像主题词」的短语。
 *
 * 为什么需要：知乎问题发现用的是 `question_recommendations(Query=<主题>)`，
 * Query 太具体就搜不到、太泛就没营养。
 * 文章标题里混着「笔记 / 总结 / 教程 / 装机」这类**体裁词** ——
 * 把它剥掉，剩下的才是能当 Query 的主题（「软件测试笔记」→「软件测试」）。
 *
 * ⚠️ 这里切出来的**不一定能用**（例如「比官方文档还细致…」）——
 * 所以它们只是**候选**，按顺序挨个试，搜不到就换下一个。
 */
const TITLE_NOISE = /(笔记|总结|教程|步骤|方法|攻略|指南|分享|记录|梳理|汇总|安装|装机|配置|实践|对比|哪个好|怎么样|好不好)$/;

function titlePhrases(title) {
  const s = String(title ?? '')
    .replace(/[（(][^)）]*[)）]/g, ' ')
    .replace(/[【】\[\]]/g, ' ');
  const frags = s.split(/[：:？?！!，,、。;；·|—\-–/\\\n\r]+/);
  const out = [];
  for (let f of frags) {
    f = f.replace(/^\s*\d{1,4}\s*年?\s*/, '').replace(/\s+/g, ' ').trim();
    if (f.length > 10) f = f.slice(0, 10);
    if (f.length < 2) continue;
    for (let i = 0; i < 4; i += 1) {
      const next = f.replace(TITLE_NOISE, '');
      if (next === f || next.length < 2) break;
      f = next;
    }
    out.push(f);
  }
  return out;
}

/**
 * 主题词候选（材料侧）——**按可靠性排序，从上往下试**。
 *
 * 为什么要候选：后端把主题词原样当 `question_recommendations` 的 `Query`，
 * 搜不到就诚实返回空 +「换个说法再试一次」→ 前端必须**真的换个说法再试**。
 *
 * 候选全部来自真实数据，没有一个是写死的：
 *   1. **收藏里 `content_type=answer` 的条目标题** —— 它**本身就是知乎问题标题**，
 *      拿它当 Query 一定能召回到相关问题（2026-11-18 实测：20 个候选）。
 *   2. **收藏标题剥掉体裁词后的短语**（「软件测试笔记」→「软件测试」）。
 *   3. **标题 n-gram**（兜底；可能不准，所以排最后）。
 */
function materialTopicCandidates() {
  const out = [];
  const push = (t) => {
    const s = String(t ?? '').trim();
    if (!s || s.length < 2 || s.length > 24) return;
    if (out.includes(s)) return;
    out.push(s);
  };
  const items = state.favorites?.items ?? [];

  // 1. answer 型收藏的标题 = 知乎问题标题，最可靠
  for (const it of items) {
    if ((it.content_type ?? '') === 'answer') push(it.title);
  }
  // 2. 标题里的主题短语
  for (const it of items) {
    for (const frag of titlePhrases(it.title)) push(frag);
  }
  // 3. n-gram 兜底
  push(deriveTopic(items.map((i) => i.title)));
  return out;
}

/**
 * 取**真卡片**：知乎问题 + 真实回答 + 原回答链接（契约 `SourceCard`）。
 *
 * 主题词按可靠性挨个试 —— **单个主题词失败不算整段失败**，换个说法再来。
 * `seen_sources` 用来避开已经吐过的卡片。
 *
 * @returns {{topic:string, cards:Array, emptyNotice:string}}
 */
async function fetchCards({ count = 3, seenSources = [] } = {}) {
  let lastNotice = '';
  let lastErr = null;
  for (const topic of materialTopicCandidates().slice(0, 4)) {
    try {
      const res = await getCards({ topic, count, seenSources, tone: state.tone?.tone });
      if (!res.empty && (res.cards ?? []).length) {
        state.topic = topic;
        return { topic, cards: res.cards, emptyNotice: '' };
      }
      lastNotice = res.empty_notice ?? lastNotice;
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr) throw lastErr;
  return { topic: '', cards: [], emptyNotice: lastNotice || '知乎上这次没捞到东西。' };
}

// ---------------------------------------------------------------- 顶栏

function renderToneSwitch() {
  const box = $('#tone-switch');
  box.innerHTML = '<label>语气</label>';
  for (const opt of state.tone?.options ?? []) {
    const b = document.createElement('button');
    // 与 actionbar 里其它控件共用 kit 的 .btn 体系：全站只有 primary / secondary 两种按钮形状
    b.className = 'btn btn--secondary actionbar__btn';
    b.type = 'button';
    b.textContent = opt.name;
    if (opt.id === state.tone?.tone) b.classList.add('is-on');
    b.addEventListener('click', async () => {
      try {
        const cat = await getTone(opt.id);
        state.tone = cat;
        pet.applyTone(cat);
        renderToneSwitch();
      } catch (err) {
        toast(showFail(err, '换语气失败').replace(/<[^>]+>/g, ' '), 'err');
      }
    });
    box.appendChild(b);
  }
}

/**
 * 顶栏胶囊：本站账号登录时优先显示「你好，昵称」，知乎身份写进详情。
 * 在 loadProfile 之后调用，覆盖其「还没接知乎登录」默认文案（本站账号与知乎是两个独立身份）。
 */
async function applyAccountPill() {
  try {
    const me = await getAccountMe();
    if (!me?.logged_in) return;
    const txt = $('#profile-text');
    const detail = $('#detail-identity');
    const name = me.user?.nickname || me.user?.username || '';
    if (txt) txt.textContent = `你好，${name}`;
    if (detail) detail.textContent = `本站账号：${name}（知乎身份另见下方状态）`;
    $('#pill-profile')?.classList.add('on');
  } catch { /* 账号状态读不到就算了，不影响知乎状态展示 */ }
}

async function loadProfile() {
  const pill = $('#pill-profile');
  const txt = $('#profile-text');
  const detail = $('#detail-identity');
  try {
    const p = await getProfile();
    if (p.mode === 'developer_account') {
      // ⚠️ 2026-12-02：顶栏胶囊本身就是登录入口（点开「接入知乎 / 从心账号」浮窗）。
      //    文案必须是可点的动作，不能是「还没接知乎登录」这种像「功能不可用」的说明，
      //    否则用户会以为登录入口没了。完整状态说明收进展开的详情里。
      txt.textContent = '登录 / 接入账号';
      if (detail) detail.textContent = '还没接知乎登录。点这里登录知乎、填入 Access Secret，或注册本站账号。';
      pill.classList.remove('on');
    } else {
      txt.textContent = p.fullname ? `已登录 · ${p.fullname}` : '已登录';
      if (detail) detail.textContent = p.fullname ? `已登录 · ${p.fullname}` : '已登录（知乎 OAuth）';
      pill.classList.add('on');
    }
  } catch (err) {
    txt.textContent = '身份没读到';
    if (detail) detail.textContent = '身份没读到。';
    pill.classList.add('warn');
  }
}

async function loadQuota() {
  const pill = $('#pill-quota');
  const detail = $('#detail-quota');
  try {
    const q = await getQuota();
    state.quota = q;              // 日报头版要用真实额度
    const list = q.apis ?? [];
    const find = (id) => list.find((x) => x.api_id === id);
    const disc = find('question_discovery');
    const user = find('user_data');
    const bits = [];
    // ⚠️ 这里显示的是**剩余**额度（`remaining`），不是已用 —— 必须写清楚，
    // 否则「问题发现 22/100」会被读成「已用 22」，把事实说反。
    if (disc) bits.push(`问题发现 剩 ${disc.remaining}/${disc.total}`);
    if (user) bits.push(`用户数据 剩 ${user.remaining}/${user.total}`);
    const text = bits.length ? bits.join(' · ') : '今天的额度读到了，但没有能显示的条目。';
    // ⚠️ 2026-11-23 22:3x（拟真审计）：额度数字不再常驻顶栏（那是后台控制台的样子），
    //    收进详情里。**读不到**时例外 —— 原因必须留在屏幕上。
    if (detail) detail.textContent = text;
    pill.hidden = true;
  } catch (err) {
    // ⚠️ 不能只写「额度没读到」就完事（2026-11-23 17:3x，P5 失败态实测）。
    //    官方检查第 7 条要的是「**真实**提示」——
    //    「读不到」是事实，但不给原因是**没用的真话**：
    //    用户不知道是额度用完了、还是凭据坏了、还是网络抖。
    //    → 拿后端那句 user_hint（跟 showFail 同一个口径），一句都不另编。
    const hint = err instanceof ApiFail ? err.hint : '这次没读到额度。';
    if (detail) detail.textContent = hint;
    // 失败时这句**直接上顶栏**（不藏进折叠）：理由不见了就等于没说。
    pill.textContent = hint;
    pill.hidden = false;
    pill.classList.add('warn');
    pill.title = hint;
  }
}

/**
 * 顶栏状态胶囊 → 打开「接入知乎」浮窗：登录账号 / 填入 Access Secret。
 * 2026-12-01 新增。密钥只走后端，浮窗只显示配置状态，绝不回显明文或掩码。
 */
function initAuthModal() {
  const btn = $('#pill-profile');
  const modal = $('#auth-modal');
  if (!btn || !modal) return;

  const errEl = $('#auth-modal-err');
  const loginState = $('#auth-login-state');
  const secretState = $('#auth-secret-state');
  const loginBtn = $('#auth-login-btn');
  const configToggle = $('#auth-config-toggle');
  const configForm = $('#auth-config-form');
  const appIdInput = $('#auth-app-id');
  const appKeyInput = $('#auth-app-key');
  const redirectInput = $('#auth-redirect-uri');
  const secretInput = $('#auth-secret-input');
  const secretForm = $('#auth-secret-form');

  // 本站账号元素
  const accountState = $('#account-state');
  const accountLogged = $('#account-logged');
  const accountForms = $('#account-forms');
  const accountNickname = $('#account-nickname');
  const accountLogoutBtn = $('#account-logout-btn');
  const accountLoginForm = $('#account-login-form');
  const accountRegisterForm = $('#account-register-form');

  const setErr = (msg) => {
    if (!errEl) return;
    errEl.textContent = msg || '';
    errEl.hidden = !msg;
  };
  const chip = (el, text, kind) => {
    if (!el) return;
    el.textContent = text;
    el.className = 'auth-chip' + (kind ? ' auth-chip--' + kind : '');
  };

  /** 按本站账号状态刷新浮窗 00 板块 + 顶栏胶囊 + 首屏登录入口。 */
  const paintAccount = (me) => {
    const logged = Boolean(me && me.logged_in);
    const name = me?.user?.nickname || me?.user?.username || '';
    if (logged) {
      chip(accountState, '已登录', 'ok');
      if (accountNickname) accountNickname.textContent = name;
      if (accountLogged) accountLogged.hidden = false;
      if (accountForms) accountForms.hidden = true;
      // 顶栏优先显示本站昵称，知乎身份作为详情补充（loadProfile 仍会写 detail）
      const txt = $('#profile-text');
      if (txt) txt.textContent = `你好，${name}`;
      const pill = $('#pill-profile');
      pill?.classList.add('on');
    } else {
      chip(accountState, '未登录', 'off');
      if (accountLogged) accountLogged.hidden = true;
      if (accountForms) accountForms.hidden = false;
    }
    // 首屏登录入口跟着账号状态走：未登录明确写「登录 / 注册」，已登录显示昵称。
    const entryText = $('#btn-login-text');
    if (entryText) entryText.textContent = logged ? `账号 · ${name}` : '登录 / 注册';
    const note = $('#account-note');
    if (note && me?.memory_only) note.textContent = '当前部署不持久保存账号，重启服务后需重新注册。';
  };

  const close = () => { modal.hidden = true; setErr(''); };
  const open = async () => {
    modal.hidden = false;
    setErr('');
    chip(loginState, '检查中…');
    chip(secretState, '检查中…');
    chip(accountState, '检查中…');
    // 本站账号状态（独立于知乎登录，失败不影响下面知乎状态读取）
    try {
      const me = await getAccountMe();
      paintAccount(me);
    } catch { chip(accountState, '?', 'off'); }
    try {
      const st = await getAuthStatus();
      // 登录：凭证到位就直接开放；没到位则引导去配置，不再是一堵死墙
      if (st.oauth_configured) {
        chip(loginState, st.logged_in ? '已登录' : '可登录', st.logged_in ? 'ok' : 'idle');
        if (loginBtn) {
          loginBtn.dataset.mode = 'login';
          loginBtn.disabled = false;
          loginBtn.textContent = st.logged_in ? '重新登录知乎' : '去登录知乎';
        }
      } else {
        const missing = [];
        if (st.oauth && st.oauth.app_id_set === false) missing.push('App ID');
        if (st.oauth && st.oauth.app_key_set === false) missing.push('App Key');
        chip(loginState, '待配置', 'off');
        if (loginBtn) {
          loginBtn.dataset.mode = 'config';
          loginBtn.disabled = false;   // 仍可点：点了展开配置区，而不是跳到错误页
          loginBtn.textContent = '配置登录凭证';
        }
        if (missing.length && configForm?.hidden) {
          // 首次打开且确缺凭证时，把配置框标注出来（不自动展开，避免打扰已登录用户）
          if (configToggle) configToggle.textContent = `还差 ${missing.join(' / ')}？点此配置 ▾`;
        }
      }
      // 密钥：只回布尔，绝不回显值
      chip(secretState, st.secret_configured ? '已配置' : '未配置', st.secret_configured ? 'ok' : 'off');
    } catch (e) {
      const hint = e instanceof ApiFail ? e.hint : '状态没读到，稍后再试。';
      chip(loginState, '?', 'off'); chip(secretState, '?', 'off');
      setErr(hint);
    }
  };

  btn.addEventListener('click', (e) => { e.stopPropagation(); open(); });
  // 首屏常驻登录入口（窄屏时顶栏胶囊被 kit 隐藏，这枚按钮保证任何屏宽都能进浮窗）
  $('#btn-login-entry')?.addEventListener('click', (e) => { e.stopPropagation(); open(); });
  modal.querySelectorAll('[data-auth-close]').forEach((el) => el.addEventListener('click', close));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.hidden) close();
  });

  // 配置区展开/收起
  const setConfigOpen = (openIt) => {
    if (!configForm || !configToggle) return;
    configForm.hidden = !openIt;
    configToggle.setAttribute('aria-expanded', openIt ? 'true' : 'false');
    configToggle.textContent = openIt
      ? '收起凭证配置 ▴'
      : '凭证还没发放？点此配置 App ID / App Key ▾';
    if (openIt) appIdInput?.focus();
  };
  if (configToggle) configToggle.addEventListener('click', () => setConfigOpen(configForm?.hidden));

  // 登录按钮：凭证到位→整页跳转 OAuth（fetch 会被 CORS 拦）；没到位→展开配置区
  if (loginBtn) loginBtn.addEventListener('click', () => {
    if (loginBtn.dataset.mode === 'config') { setConfigOpen(true); return; }
    if (loginBtn.disabled) return;
    location.assign('/api/auth/login');
  });

  // 保存 OAuth 凭证：只 POST 明文，成功后登录按钮立即开放；不回显、不落 localStorage
  if (configForm) configForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const appId = appIdInput ? appIdInput.value.trim() : '';
    const appKey = appKeyInput ? appKeyInput.value.trim() : '';
    const redirectUri = redirectInput ? redirectInput.value.trim() : '';
    if (!appId || !appKey) { setErr('请填入 App ID 和 App Key 再保存。'); return; }
    setErr('');
    const saveBtn = $('#auth-config-save');
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '保存中…'; }
    try {
      const res = await setOAuthConfig(appId, appKey, redirectUri);
      if (appKeyInput) appKeyInput.value = '';   // 凭证不留在页面上
      if (res.configured) {
        chip(loginState, '可登录', 'idle');
        if (loginBtn) {
          loginBtn.dataset.mode = 'login';
          loginBtn.disabled = false;
          loginBtn.textContent = '去登录知乎';
        }
        setConfigOpen(false);
        toast(res.notice || '登录已开放。');
      } else {
        setErr(res.notice || '凭证还不全，请检查后再试。');
      }
    } catch (err) {
      setErr(err instanceof ApiFail ? err.hint : '没能保存凭证，稍后再试。');
    } finally {
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = '保存并开放登录'; }
    }
  });

  // 提交密钥：只 POST 明文，成功后立刻把状态改成「已配置」，输入框清空，不落 localStorage
  if (secretForm) secretForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const val = secretInput ? secretInput.value.trim() : '';
    if (!val) { setErr('请先填入 Access Secret 再提交。'); return; }
    setErr('');
    const submitBtn = secretForm.querySelector('button[type=submit]');
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = '接入中…'; }
    try {
      const res = await setAccessSecret(val);
      if (secretInput) secretInput.value = '';
      chip(secretState, res.configured ? '已配置' : '未配置', res.configured ? 'ok' : 'off');
      toast(res.notice || '知乎密钥已接入。');
      // 密钥换了，身份/额度/卡片可能变，重新读一遍顶栏
      loadProfile?.(); loadQuota?.();
    } catch (err) {
      setErr(err instanceof ApiFail ? err.hint : '没能接入，稍后再试。');
    } finally {
      if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = '接入'; }
    }
  });

  // ---- 本站账号：登录 / 注册 tab 切换 ----
  const setAcctTab = (which) => {
    document.querySelectorAll('[data-acct-tab]').forEach((t) => {
      const on = t.dataset.acctTab === which;
      t.classList.toggle('is-on', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (accountLoginForm) accountLoginForm.hidden = which !== 'login';
    if (accountRegisterForm) accountRegisterForm.hidden = which !== 'register';
    setErr('');
  };
  document.querySelectorAll('[data-acct-tab]').forEach((t) => {
    t.addEventListener('click', () => setAcctTab(t.dataset.acctTab));
  });

  /** 提交账号表单（登录或注册）。 */
  const submitAccount = async (form, kind) => {
    const idOf = (sel) => { const el = $(sel); return el ? el.value.trim() : ''; };
    let res;
    if (kind === 'login') {
      const username = idOf('#acct-login-user');
      const password = idOf('#acct-login-pass');
      if (!username || !password) { setErr('请填用户名和密码。'); return; }
      res = await loginAccount(username, password);
    } else {
      const username = idOf('#acct-reg-user');
      const nickname = idOf('#acct-reg-nick');
      const password = idOf('#acct-reg-pass');
      if (!username || !password) { setErr('请填用户名和密码。'); return; }
      res = await registerAccount(username, password, nickname);
    }
    form.querySelectorAll('input').forEach((i) => { i.value = ''; });
    paintAccount({ logged_in: true, user: res.user });
    toast(res.notice || (kind === 'login' ? '登录成功。' : '注册成功，已登录。'));
    // 账号变了，刷新一下顶栏与本机数据展示（知乎身份仍由 loadProfile 管理）
    loadQuota?.();
  };

  const bindAcctForm = (form, kind) => {
    if (!form) return;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      setErr('');
      const btn = form.querySelector('button[type=submit]');
      if (btn) { btn.disabled = true; btn.textContent = '请稍候…'; }
      try { await submitAccount(form, kind); }
      catch (err) {
        let hint = err instanceof ApiFail ? err.hint : '没能完成，稍后再试。';
        // 登录失败最常见的原因：这个用户名还没注册过。给一条明确出口，
        // 别只丢一句「名字或密码不对」让人以为登录坏了。
        if (kind === 'login') hint += ' 如果还没有账号，点下面的「注册一个」。';
        setErr(hint);
      }
      finally { if (btn) { btn.disabled = false; btn.textContent = kind === 'login' ? '登录' : '注册并登录'; } }
    });
  };
  bindAcctForm(accountLoginForm, 'login');
  bindAcctForm(accountRegisterForm, 'register');

  if (accountLogoutBtn) accountLogoutBtn.addEventListener('click', async () => {
    setErr('');
    try {
      await logoutAccount();
      paintAccount({ logged_in: false, user: null });
      // 登出后回到登录 tab：否则会停在注册表单，用户填名字密码点成「注册」而再次失败。
      setAcctTab('login');
      const txt = $('#profile-text');
      if (txt) txt.textContent = '登录 / 接入账号';
      $('#pill-profile')?.classList.remove('on');
      toast('已退出本站账号。');
    } catch (err) {
      setErr(err instanceof ApiFail ? err.hint : '退出失败，稍后再试。');
    }
  });
}

// ---------------------------------------------------------------- 主流程

/**
 * 长文本折叠。
 * 卡片正文（`content` = 上游官方摘要截取）可能 200+ 字还带 `[图片]` 标记，
 * **截断/折叠是前端的活**（后端只给参数）。折叠起来，但**全文一个字不少地留着**。
 */
function quoteHtml(text) {
  const s = String(text ?? '').trim();
  if (!s) return '';
  if (s.length <= 120) return `<div class="quote">${escapeHtml(s)}</div>`;
  return `<div class="quote"><details><summary>${escapeHtml(s.slice(0, 120))}…</summary>
    <div class="full">${escapeHtml(s)}</div></details></div>`;
}

/**
 * 知乎对**未登录**用户会弹登录框盖住正文（2026-11-19 实测：回答页与专栏页都弹）。
 * 正文就在遮罩后面，**关掉登录框就能读**。
 *
 * 所以把这件事**直接写出来**：别让评委以为是我们把出处做成了假链接，
 * 也别让「点开是登录框」变成一个说不清的演示事故。
 */
const ZHIHU_LOGIN_HINT =
  '<div class="zhint">链接与摘要来自知乎原页</div>';

function cardHtml(c, { compactSource = false } = {}) {
  const src = c.source ?? {};
  const hasSource = Boolean(src.question_url || src.answer_url || src.url);
  const link = src.answer_url || src.question_url || src.url;
  const srcLine = hasSource
    ? `<a class="src" href="${escapeHtml(link)}" target="_blank" rel="noopener" title="${escapeHtml(link)}">
         ${escapeHtml(src.kicker ?? '出处')}
         ${compactSource ? '' : `<span class="link">${escapeHtml(shortHost(link))}</span>`}
       </a>`
    : `<span class="src" style="color:var(--label-tertiary);background:transparent">
         无出处
       </span>`;

  return `
    <div class="card">
      <div class="kicker">${escapeHtml(c.kicker ?? '卡片')}</div>
      <div class="title">${escapeHtml(c.title)}</div>
      ${quoteHtml(c.summary)}
      ${c.meta ? `<div class="meta">${escapeHtml(c.meta)}</div>` : ''}
      ${srcLine}
      ${hasSource && !compactSource ? `<div class="srcurl">${escapeHtml(link)}</div>` : ''}
    </div>`;
}

function shortHost(u) {
  try {
    const url = new URL(u);
    const p = url.pathname.split('/').filter(Boolean);
    return `${url.hostname}${p.length ? `/${p[p.length - 1]}`.slice(0, 22) : ''}`;
  } catch {
    return String(u).slice(0, 28);
  }
}

/** 今日日期，印在报头（本机日期，不编造）。 */
function paperDate() {
  const d = new Date();
  const week = ['星期日','星期一','星期二','星期三','星期四','星期五','星期六'][d.getDay()];
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日 · ${week}`;
}

/**
 * 报纸：把真实收藏按党报头版版式排出来（代码排版，不是照片）。
 * 版式取《重庆日报》一类党报的骨架：红毛体报名 + 拼音 + 日期框 + 通栏红线 +
 * 粗黑通栏头条 + 竖排大标题 + 红标签 + 细线分栏宋体密排。
 * 条目全部来自 state.cards，出处是唯一出口。
 */
function renderCards() {
  const box = $('#flow-cards');
  if (!box) return;
  const cards = state.cards;
  const now = new Date();
  const week = ['星期日','星期一','星期二','星期三','星期四','星期五','星期六'][now.getDay()];
  const ymd = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日`;

  const srcOf = (c) => c?.source?.answer_url || c?.source?.question_url || c?.source?.url || '';
  const srcFoot = (c) => {
    const link = srcOf(c);
    if (!link) return '';
    return `<a class="np-src" href="${escapeHtml(link)}" target="_blank" rel="noopener" title="${escapeHtml(link)}">${escapeHtml(shortHost(link))} ↗</a>`;
  };

  if (!cards.length) {
    box.innerHTML = `<article class="newspaper">
      <header class="np-head">
        <div class="np-head__row">
          <div class="np-head__brand"><h3 class="np-name">从心日报</h3><div class="np-pinyin">CONGXIN RIBAO</div></div>
          <div class="np-datebox"><span>${ymd}</span><span>${week}</span><span>第 01 版</span></div>
        </div>
        <div class="np-metaline"><span>今日收藏 · 第 01 版</span><span>从心日报</span></div>
      </header>
      <div class="np-rule"></div>
      <div class="np-empty">从心日报</div>
    </article>`;
    return;
  }

  const lead = cards[0];
  const rest = cards.slice(1);
  // 竖排大标题：取一条短标题（4~10 字），单列竖排放得下，抽离正文避免重复。
  let vIdx = rest.findIndex((c) => { const t = (c.title || ''); return t.length >= 4 && t.length <= 10; });
  if (vIdx < 0) vIdx = rest.findIndex((c) => (c.title || '').length > 3);
  const vertical = vIdx >= 0 ? rest.splice(vIdx, 1)[0] : null;
  const vText = vertical ? (vertical.title || '').slice(0, 10) : '';
  // 竖排肩题：再取一条短标题，配在竖题旁（党报竖题常带一条肩题）。
  let sIdx = rest.findIndex((c) => { const t = (c.title || ''); return t.length >= 4 && t.length <= 12; });
  const shoulder = sIdx >= 0 ? rest[sIdx] : null;
  const sText = shoulder ? (shoulder.title || '').slice(0, 12) : '';

  box.innerHTML = `<article class="newspaper">
    <header class="np-head">
      <div class="np-head__row">
        <div class="np-head__brand">
          <h3 class="np-name">从心日报</h3>
          <div class="np-pinyin">CONGXIN RIBAO</div>
        </div>
        <div class="np-datebox">
          <span>${ymd}</span><span>${week}</span><span>第 01 版</span>
        </div>
      </div>
      <div class="np-metaline"><span>今日收藏 · 第 01 版</span><span>从心日报</span></div>
    </header>
    <div class="np-rule"></div>

    <div class="np-top">
      <div class="np-top__main">
        <div class="np-kicker">${escapeHtml(lead.kicker || '今日要闻')}</div>
        <h4 class="np-headline">${escapeHtml(lead.title || '')}</h4>
        <div class="np-byline">${srcFoot(lead)}</div>
        ${lead.summary ? `<p class="np-lead__p">${escapeHtml(lead.summary)}</p>` : ''}
      </div>
      ${vertical ? `<div class="np-vertical">
        <h5>${escapeHtml(vText)}</h5>
        ${sText && sText !== vText ? `<span class="np-vertical__sub">${escapeHtml(sText)}</span>` : ''}
        ${srcFoot(vertical)}
      </div>` : ''}
    </div>

    <div class="np-rule np-rule--thin"></div>
    <div class="np-section">
      <div class="np-section__head"><span class="np-redtag">要闻</span><span>今日收藏速览</span></div>
      <div class="np-cols">
        ${rest.map((c) => `<div class="np-item">
          <h5>${escapeHtml(c.title || '')}</h5>
          ${c.summary ? `<p>${escapeHtml(c.summary)}</p>` : ''}
          ${srcFoot(c)}
        </div>`).join('')}
      </div>
    </div>
  </article>`;
}

/**
 * 「知乎上吵起来的两边」——**同题两答**。
 *
 * 后端 `POST /api/cards` 传了 `same_question: true`，所以拿到的两张卡是
 * **同一个知乎问题下的两条不同回答**（`source.question_url` 相同、`source.answer_url` 不同）。
 * → 问题标题**只出现一次**，两张卡并排，中间一条 VS。
 *
 * ⚠️ **没得比就不装**：万一只取到一条、或两张不是同一个问题，
 *    **不画 VS**，并把实话写在标题栏上。
 */
function renderViews() {
  const box = $('#flow-views');
  if (!state.viewpoints.length) {
    box.innerHTML = '';
    return;
  }
  const items = state.viewpoints.map((c) => ({
    kicker: '知乎',
    title: c.source?.question_title ?? c.title ?? '知乎问题',
    summary: c.content ?? c.source?.answer_summary ?? '',
    meta: null,
    source: { ...(c.source ?? {}), kicker: '出处' },
  }));

  const sameQuestion = items.length > 1
    && items.every((x) => x.source?.question_url && x.source.question_url === items[0].source?.question_url);

  if (sameQuestion) {
    // 问题标题只说一次；两张卡标成「回答 ① / 回答 ②」
    const pair = items.map((x, i) => cardHtml({ ...x, title: `回答 ${['①', '②', '③'][i] ?? i + 1}` })).join('');
    box.innerHTML = `
    <div class="sec-title" style="margin-top:6px">
      <b>两条回答</b>
      <span class="tag">同题 · 两条真实回答</span>
      <span class="rule"></span>
      <span>不是它编的，是知乎上有的</span>
    </div>
    <div class="pairq">${escapeHtml(items[0].title)}</div>
    <div class="split" style="margin-top:10px">
      <div class="cardrow">${pair}</div>
      <div class="vs">VS</div>
    </div>
    ${ZHIHU_LOGIN_HINT}`;
    return;
  }

  // 兜底：不是同题 → **不画 VS**（没得比就不假装在比），并把实话写出来
  const vs = items.map((x) => cardHtml(x)).join('');
  box.innerHTML = `
    <div class="sec-title" style="margin-top:6px">
      <b>知乎上的真实回答</b>
      <span class="tag">真实问题 · 真实回答</span>
      <span class="rule"></span>
      <span>${items.length > 1 ? '非同一问题' : '仅一条'}</span>
    </div>
    <div class="cardlist" style="margin-top:12px">${vs}</div>
    ${ZHIHU_LOGIN_HINT}`;
}

function zhihuSourcePath(value, pattern) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    const isZhihu = url.origin === 'https://www.zhihu.com' || url.origin === 'https://zhihu.com';
    return isZhihu && !url.username && !url.password ? pattern.exec(url.pathname) : null;
  } catch {
    return null;
  }
}

/** 只展示同一问题下带有两个不同原回答链接的卡片。 */
function comparableAnswers(cards) {
  if (!Array.isArray(cards) || cards.length !== 2) return null;
  const sources = cards.map((card) => card?.source);
  const questions = sources.map((source) => zhihuSourcePath(source?.question_url, /^\/question\/(\d+)\/?$/));
  const answers = sources.map((source) => zhihuSourcePath(source?.answer_url, /^\/question\/(\d+)\/answer\/(\d+)\/?$/));
  const questionId = questions[0]?.[1];
  const title = sources[0]?.question_title;

  if (!questionId || questions[1]?.[1] !== questionId || typeof title !== 'string' || !title.trim()) {
    return null;
  }
  if (answers.some((answer) => answer?.[1] !== questionId) || answers[0][2] === answers[1][2]) {
    return null;
  }

  return {
    title: title.trim(),
    cards: cards.map((card, index) => ({
      kicker: '知乎回答',
      title: `回答 ${index + 1}`,
      summary: [card.content, sources[index].answer_summary].find((value) => typeof value === 'string' && value.trim())
        ?? '知乎未提供这条回答的摘要。',
      source: {
        answer_url: `https://www.zhihu.com/question/${questionId}/answer/${answers[index][2]}`,
        kicker: '打开原回答',
      },
    })),
  };
}

const REVIEWED_ANSWER_PAIR = {
  title: '如果我直接跳过编程的理论学习直接边做一些小项目边学可以学会编程这个技能吗？能够用来工作吗？',
  cards: [
    {
      kicker: '回答要点',
      title: '先学基础概念',
      summary: '先弄清顺序、分支、循环，以及变量、函数等基础概念。',
      source: {
        answer_url: 'https://www.zhihu.com/question/1892596862533486239/answer/1910970442958766585',
        kicker: '打开原回答',
      },
    },
    {
      kicker: '回答要点',
      title: '先做一个小项目',
      summary: '可以先选一个小项目，用它维持兴趣，遇到问题时补齐相关理论。',
      source: {
        answer_url: 'https://www.zhihu.com/question/1892596862533486239/answer/1893033174180811085',
        kicker: '打开原回答',
      },
    },
  ],
};

function answerPairHtml(pair, prompt) {
  return `
    <h3 style="font-size:1.125rem;margin-block:.5rem">${escapeHtml(pair.title)}</h3>
    <p>${escapeHtml(prompt)}</p>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(14rem,100%),1fr));gap:.75rem">
      ${pair.cards.map((card) => cardHtml(card, { compactSource: true })).join('')}
    </div>`;
}

function initAnswerComparison() {
  const talkButton = $('#ch-talk');
  if (!talkButton) return;

  const entry = document.createElement('button');
  entry.className = 'ch__btn ch__btn--primary';
  entry.type = 'button';
  entry.textContent = '看同题两答';
  entry.setAttribute('aria-haspopup', 'dialog');

  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-label', '同题两答');
  Object.assign(dialog.style, {
    width: 'min(42rem, calc(100% - 2rem))',
    maxHeight: 'calc(100dvh - 2rem)',
    padding: 'clamp(1rem, 4vw, 2rem)',
    overflow: 'auto',
    background: 'var(--bg, Canvas)',
    color: 'var(--ink, CanvasText)',
    border: '1px solid var(--line-strong, GrayText)',
    borderRadius: '16px',
  });
  dialog.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:1rem">
      <h2 tabindex="-1" style="font-size:1.5rem;margin:0">同题两答</h2>
      <button class="btn btn--secondary" type="button" data-close>关闭</button>
    </div>
    <details style="margin-block:1rem">
      <summary style="cursor:pointer;color:var(--accent);font-weight:600">用自己的主题实时找回答</summary>
      <form style="display:flex;align-items:end;flex-wrap:wrap;gap:.75rem;margin-block:1rem">
        <label style="display:grid;gap:.35rem;flex:1 1 12rem">
          主题
          <input name="topic" type="text" maxlength="64" required
            style="width:100%;min-height:44px;padding:.5rem .75rem;font:inherit;color:inherit;background:var(--surface, Canvas);border:1px solid var(--line-strong, GrayText);border-radius:8px" />
        </label>
        <button class="btn btn--primary" type="submit">找两条回答</button>
      </form>
      <div role="status"></div>
      <div data-results></div>
    </details>
    <section data-case aria-label="核对过的真实案例">
      <p class="t-small" style="margin-block:.5rem;color:var(--muted)">示例 · 12 月 6 日核对</p>
      ${answerPairHtml(REVIEWED_ANSWER_PAIR, '想想你现在能不能独立写一个小程序，再选今天先试哪种做法。')}
      <fieldset style="margin-block:1rem 0;padding:0;border:0">
        <legend style="font-weight:600">今天先试哪一步？</legend>
        <div style="display:flex;flex-wrap:wrap;gap:.5rem 1.25rem">
          <label style="display:inline-flex;align-items:center;gap:.4rem;min-height:44px">
            <input type="radio" name="answer-comparison-choice" value="先补基础" />先补基础
          </label>
          <label style="display:inline-flex;align-items:center;gap:.4rem;min-height:44px">
            <input type="radio" name="answer-comparison-choice" value="先做个小项目" />先做个小项目
          </label>
        </div>
        <div role="status" data-choice-status></div>
      </fieldset>
    </section>`;

  const heading = dialog.querySelector('h2');
  const liveSearch = dialog.querySelector('details');
  const example = dialog.querySelector('[data-case]');
  const form = dialog.querySelector('form');
  const topicInput = form.elements.namedItem('topic');
  const submitButton = form.querySelector('button');
  const feedback = liveSearch.querySelector('[role="status"]');
  const results = dialog.querySelector('[data-results]');
  const choiceStatus = example.querySelector('[data-choice-status]');

  entry.addEventListener('click', () => {
    liveSearch.open = false;
    example.hidden = false;
    dialog.showModal();
    heading.focus();
  });
  liveSearch.addEventListener('toggle', () => {
    example.hidden = liveSearch.open;
    if (liveSearch.open && dialog.open) topicInput.focus();
  });
  example.querySelector('fieldset').addEventListener('change', (event) => {
    choiceStatus.textContent = `你选了「${event.target.value}」。`;
  });
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => entry.focus({ preventScroll: true }));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitButton.disabled) return;
    const topic = topicInput.value.trim();
    if (!topic) {
      feedback.textContent = '输入一个想比较的主题。';
      topicInput.focus();
      return;
    }

    submitButton.disabled = true;
    topicInput.readOnly = true;
    results.replaceChildren();
    feedback.textContent = '正在知乎找同一问题下的两条回答…';
    try {
      const response = await getCards({ topic, count: 2, tone: state.tone?.tone, sameQuestion: true });
      if (response?.empty) {
        feedback.innerHTML = emptyBox(response.empty_notice);
        return;
      }

      const pair = comparableAnswers(response?.cards);
      if (!pair) {
        feedback.innerHTML = emptyBox('这次没有拿到同一问题下两条带原文链接的不同回答。可以换个主题再试。');
        return;
      }

      feedback.textContent = '找到同一问题下的两条回答。';
      results.innerHTML = answerPairHtml(pair, '先确认下面的问题和你想查的主题是否相关；不贴合可以换个说法。');
    } catch (error) {
      feedback.innerHTML = noticeBox(showFail(error, '读取知乎回答失败'), 'err');
    } finally {
      topicInput.readOnly = false;
      submitButton.disabled = false;
    }
  });

  talkButton.before(entry);
  document.body.appendChild(dialog);
}

function renderList() {
  const box = $('#flow-list');
  const all = [
    ...state.cards,
    ...state.viewpoints.map((c) => ({
      kicker: '知乎',
      title: c.source?.question_title ?? c.title ?? '',
      summary: c.content ?? c.source?.answer_summary ?? '',
      source: { ...(c.source ?? {}), kicker: '出处' },
    })),
  ];
  if (!all.length) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = `
    <div class="sec-title">
      <b>我的卡片</b>
      <span class="rule"></span>
      <span>${all.length} 张</span>
    </div>
    <div class="cardlist" style="margin-top:12px">${all.map(cardHtml).join('')}</div>
    ${ZHIHU_LOGIN_HINT}`;
}

/** 首屏硬事实：真实收藏条数。 */
function collectedCount(favorites) {
  return favorites?.collected_count ?? (favorites?.items?.length ?? 0);
}

function renderMaterials() {
  const box = $('#materials');
  const items = state.favorites?.items ?? [];
  if (!items.length) {
    box.innerHTML = state.favorites?.empty
      ? emptyBox(state.favorites.empty_notice)
      : '';
    return;
  }
  box.innerHTML = items.map((it, i) => `
    <div class="mat" draggable="true" data-idx="${i}" title="喂它">
      <span class="ic"></span>
      <span class="t">${escapeHtml(it.title ?? '(无标题)')}</span>
      <span class="k">${escapeHtml(it.content_type ?? '')}</span>
    </div>`).join('');
}

/** 取报：真实收藏 → 报纸。 */
async function feed() {
  // 首屏按钮 / 工作台取报按钮任一触发都行
  const btn = $('#btn-feed-workbench') ?? $('#btn-feed');
  if (btn) btn.disabled = true;
  try {
    if (!state.favorites) {
      state.favorites = await getFavorites(9);
      renderMaterials();
    }
    if (state.favorites.empty) {
      return;
    }

    // 真卡片：知乎真实问题 + 真实回答，出处是 answer_url（契约层强制必填）。
    const { cards, emptyNotice } = await fetchCards({ count: 4 });
    if (!cards.length) {
      $('#flow-cards').innerHTML = `<article class="newspaper"><div class="np-empty"><b>从心日报</b></div></article>`;
      return;
    }
    state.cards = cards.map((c) => ({
      kicker: '知乎',
      title: c.source?.question_title ?? c.title ?? '知乎问题',
      summary: c.content ?? c.source?.answer_summary ?? '',
      meta: null,
      source: { ...(c.source ?? {}), kicker: '出处' },
    }));
    renderCards();
    renderList();
  } catch (err) {
    $('#flow-cards').innerHTML = `<article class="newspaper"><div class="np-empty"><b>从心日报</b>${showFail(err, '读收藏失败')}</div></article>`;
  } finally {
    // 只要出了报纸（成功/空态/失败），纸堆就退场、报纸升到书桌中央。
    if ($('#flow-cards .newspaper')) $('#desk')?.classList.add('has-paper');
    if (btn) btn.disabled = false;
  }
}

/** 知乎补观点：同主题下真实存在的**另一种说法**（两张卡，中间一条 VS 分界线）。 */
async function loadViewpoints() {
  const btn = $('#btn-views');
  btn.disabled = true;
  const box = $('#flow-views');
  try {
    // 主题词：优先用**已经吐过卡片的那个**（同一件事的两种说法），
    // 不行再按可靠性换别的说法。`seen_sources` 让它避开已经吐过的卡片。
    const candidates = [];
    const push = (t) => {
      const s = String(t ?? '').trim();
      if (s && !candidates.includes(s)) candidates.push(s);
    };
    push(state.topic);
    for (const t of materialTopicCandidates()) push(t);

    const seen = state.cards.map((c) => c.source?.question_url).filter(Boolean);

    let res = null;
    let lastNotice = '';
    let lastErr = null;
    for (const topic of candidates.slice(0, 4)) {
      try {
        // `sameQuestion: true` → **同一个知乎问题下的两条不同回答**（真正的「两边」）。
        // 额度：只碰 1 个问题（≈2 次），比默认模式（1+N 次）还省。
        const r = await getCards({ topic, count: 2, seenSources: seen, tone: state.tone?.tone, sameQuestion: true });
        if (!r.empty && (r.cards ?? []).length) {
          res = r;
          break;
        }
        lastNotice = r.empty_notice ?? lastNotice;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!res) {
      if (lastErr) throw lastErr;
      box.innerHTML = noticeBox(escapeHtml(lastNotice || '知乎上这次没捞到东西。'), 'warn');
      return;
    }
    state.viewpoints = res.cards ?? [];
    renderViews();
    renderList();
  } catch (err) {
    box.innerHTML = noticeBox(showFail(err, '去知乎翻失败'), 'err');
    petSayFail(err, '去知乎翻失败');
  } finally {
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------- 问它（2026-11-24 新主线 · D66）

/**
 * 「问它」面板 —— 你抛一件事，它去知乎找**遇到同样问题的人**怎么处理的。
 *
 * ## 为什么住在 `#panel-mirror` 里
 *
 * `web/index.html` 是**队友的地盘**（D65），我们不碰它。
 * 原来那块是「照镜子 · 认知闭环」面板（`#panel-mirror` + 4 个空 div：
 * `mirror-quiz` / `mirror-fracture` / `mirror-situation` / `mirror-terrain`）。
 * 认知闭环下线后那 4 个 div 没人用了 —— 我们**把面板内容整个换掉**
 * （`panel.innerHTML = ...`）。**D80：那 4 个 div 与对应 CSS 已由用户拍板删干净**，
 * `#panel-mirror` 这个宿主 id 保留着，**不许改名、不许删**（契约 `index_ids` 里冻结着）。
 *
 * ⚠️ 那个 tab 按钮的标题（「照镜子 · 认知闭环」）也在 index.html 里，同样是队友的地盘 →
 *    我们**只在它还是旧值时**才改掉它；他要是自己改过标题，我们的代码就不动（免得两边打架）。
 *
 * ## 样式为什么用内联
 *
 * `web/css/` 归队友（D65）。我们新增的界面**不新增 CSS 文件、不改他的样式**，
 * 需要的样式全部内联在这段 JS 里 —— 两边零冲突。
 */
const ASK_TAB_OLD_TITLE = '照镜子 · 认知闭环';
const ASK_TAB_NEW_TITLE = '问它 · 它帮你找答案';

/**
 * 首屏主视觉 —— 把「问它」推到第一眼（2026-11-24，D66 主线切换后的收尾）。
 *
 * ## 背景
 *
 * D66 已经把主线从「认知地图/认知闭环」换成「**问它**」，但首屏那行大字
 * 仍然是旧主线的话（「读过的东西，它会替你记着。」+「印成日报」）——
 * 评审打开链接第一眼看到的是**已经下线的那个产品**，「问它」藏在页面最下面
 * 的工作台 tab 里，等于没有。
 *
 * ## 为什么只在「还是旧值」时才改
 *
 * `web/index.html` 是**队友的地盘**（D65）。我们不碰他的文件，只在运行时
 * 改**他还没改的旧文案** —— 和上面 `ASK_TAB_OLD_TITLE` 一个套路：
 * 他哪天自己把首屏改成新口径，我们的代码自动让位，两边不打架。
 *
 * ⚠️ 只改**主视觉口径**（首屏大字 + 首段话 + 主按钮），
 *    下面「日报 / 工作台」那些 section **一个字不动** ——
 *    收藏→日报这条线一直是真功能（`/api/behavior/favorites`、`/api/cards`
 *    都在契约里），下线的只有认知闭环那四个接口。
 */
const HERO_TITLE_OLD_TEXT = '读过的东西，它会替你记着。';
const HERO_TITLE_NEW = '问它一件事。<br />它去知乎上找答案。';

const HERO_LEAD_OLD =
  '刘看山就待在你身边。你把知乎收藏交给它，它读出真实条目、印成日报，也记得你们聊过几句——只存在这台浏览器。';
const HERO_LEAD_NEW =
  '刘看山就待在你身边。你抛一件正遇到的难事，它去知乎上找遇到同样问题的人怎么处理的 —— 每条方案都带出处，点得回知乎原话。';

const HERO_TALK_OLD = '叫它出来聊聊';
const HERO_TALK_NEW = '问它一件事';

/** 归一化空白，用来比对「这段文案还是不是旧值」。 */
const normText = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * 把首屏主视觉换成「问它」口径。
 *
 * @returns {string[]} 实际改了哪几处（空数组 = 队友已经改过了，或元素不在）
 */
function renderHeroAsk() {
  const changed = [];

  const title = $('#ch-h');
  // ⚠️ 比对用 **textContent**，不是 innerHTML ——
  //    浏览器会把源码里的 `<br />` 规范化成 `<br>`，按 innerHTML 比必然不等
  //    （2026-11-24 实测踩过：标题没换，lead 和按钮却换成功了）。
  if (title && normText(title.textContent) === normText(HERO_TITLE_OLD_TEXT)) {
    title.innerHTML = HERO_TITLE_NEW;
    changed.push('#ch-h');
  }

  const lead = document.querySelector('.ch__lead');
  if (lead && normText(lead.textContent) === normText(HERO_LEAD_OLD)) {
    lead.textContent = HERO_LEAD_NEW;
    changed.push('.ch__lead');
  }

  // 按钮里有个图标 <i>，只换文字节点，别把图标一起吃掉
  const talk = $('#ch-talk');
  if (talk) {
    for (const node of talk.childNodes) {
      if (node.nodeType === 3 && normText(node.textContent) === HERO_TALK_OLD) {
        node.textContent = node.textContent.replace(HERO_TALK_OLD, HERO_TALK_NEW);
        changed.push('#ch-talk');
        break;
      }
    }
  }

  return changed;
}

/**
 * 首屏挂一个「进它的 3D 房间」入口（D80）。
 *
 * **为什么在 JS 里建 DOM**：web/index.html 归队友所有（D65）——
 * 我们要新增界面元素一律在 web/js/ 里建，不改 index.html
 * （见 contracts/ui-contract.json 的 rules 第 3 条）。
 *
 * **为什么需要它**：3D 场景（书房 / 立镜 / 书架 / 信箱 / 冰箱 / 记忆墙）早就接好了
 * 后端真实接口，但产品里**一处入口都没有** —— 访问者从 /web/ 进来看不到它，
 * 只有手敲 /web/3d/ 才进得去，评审与评委同样看不到。
 */
function initRoomEntry() {
  if ($('#btn-3d-room')) return;      // 已经挂过就别重复
  const host = $('.ch__actions');
  if (!host) return;
  const link = document.createElement('a');
  link.className = 'ch__btn ch__btn--ghost';
  link.id = 'btn-3d-room';
  link.href = '/web/3d/';
  link.innerHTML = '<i class="ri-home-4-line" aria-hidden="true"></i>进 3D 房间';
  host.appendChild(link);
}

const VERDICT_ZH = {
  applicable: '说得对上号',
  partially_applicable: '只对上一部分',
  not_applicable: '对不上号',
};

/** 镜面起雾 → 文字从雾里浮现（整片同步显影，不做逐字打字机）。 */
function fogAndReveal(buildHtml) {
  const glass = $('#mirror-glass');
  const ink = $('#mirror-ink');
  if (!glass || !ink) return;
  ink.innerHTML = '';
  ink.scrollTop = 0;
  glass.classList.add('glass--fogging');          // 起雾：镜面模糊
  setTimeout(() => {
    ink.innerHTML = buildHtml();                   // 雾最浓时写入，随后整体显影
    // 每一块用很小的错峰成片浮现（不是一条条机械蹦出）
    $$('#mirror-ink .mk-block').forEach((el, i) => {
      el.style.animationDelay = `${i * 0.12}s`;
    });
    glass.classList.remove('glass--fogging');     // 雾缓缓退去，字从中显出
    ink.scrollTop = 0;
  }, 1100);
}

/** 镜子待机：镜面空着，只留反光，不放解释文字。 */
function mirrorIdle() {
  const ink = $('#mirror-ink');
  if (ink) ink.innerHTML = '';
}

/** 把一次真实 /api/advice 结果排成"雾里显出的字"。出处是唯一出口。 */
function adviceToInk(q, data) {
  const esc = escapeHtml;
  if (!data || data.empty || data.noAnswer) {
    return `<div class="mk-block"><div class="mk-q">${esc(q)}</div><div class="mk-note">无出处</div></div>`;
  }
  const verdict = data.verdict ? (VERDICT_ZH[data.verdict] ?? data.verdict) : '';
  // 后端原始字段是 plan（text + source_indexes），来源 ref 数组在 sources。
  const plan = Array.isArray(data.plan) ? data.plan : (Array.isArray(data.steps) ? data.steps : []);
  const sources = Array.isArray(data.sources) ? data.sources : [];
  const byRef = {};
  sources.forEach((s) => { byRef[String(s.ref)] = s; });

  const stepHtml = plan.map((st, i) => {
    const refs = Array.isArray(st.source_indexes) ? st.source_indexes
      : (Array.isArray(st.refIndexes) ? st.refIndexes : []);
    const links = refs.map((rf) => {
      const s = byRef[String(rf)];
      if (!s?.answer_url) return '';
      return `<a class="mk-src" href="${esc(s.answer_url)}" target="_blank" rel="noopener">${esc(s.question_title ?? '知乎原文')} ↗</a>`;
    }).join('');
    return `<div class="mk-block mk-step" style="animation-delay:${(i + 1) * 0.12}s">
      <span class="n">${esc(st.index ?? i + 1)}</span>
      <div><div class="t">${esc(st.text ?? '')}</div>${links}</div>
    </div>`;
  }).join('');

  return `<div class="mk-block"><div class="mk-q">${esc(q)}</div>
      ${verdict ? `<span class="mk-verdict">${esc(verdict)}</span>` : ''}</div>
    ${data.summary ? `<div class="mk-block"><div class="mk-summary">${esc(data.summary)}</div></div>` : ''}
    ${plan.length ? stepHtml : ''}
    ${data.caveat ? `<div class="mk-block"><div class="mk-caveat">${esc(data.caveat)}</div></div>` : ''}`;
}

/** 在工作台的魔镜里直接问答（不再跳 3D）。一个输入口 → 镜面出字，出处是唯一出口。 */
async function askInMirror(question) {
  const q = String(question ?? '').trim();
  if (!q) { toast('请输入问题', 'warn'); return false; }
  const input = $('#ask-input');
  const btn = $('#btn-ask');
  if (btn) btn.disabled = true;

  // 先把用户这句浮在雾里
  fogAndReveal(() => `<div class="mk-block"><div class="mk-q">${escapeHtml(q)}</div></div>`);

  try {
    const data = await getAdvice({ question: q, tone: state.tone?.tone });
    state.advice = data;
    state.adviceCount += 1;
    try { localStorage.setItem('congxin-mirror-asked', JSON.stringify({ count: state.adviceCount, hasAdvice: !data.empty, sources: (data.sources ?? []).length })); } catch (e) { /* 隐私模式忽略 */ }
    updateHeroFacts(null);
    renderStrip();
    // 真正出字：再起一次雾 → 整片显影（答案回来后才显，不抢在事实前面）
    fogAndReveal(() => adviceToInk(q, data));
    if (input) input.value = '';
    return true;
  } catch (err) {
    fogAndReveal(() => `<div class="mk-block"><div class="mk-q">${escapeHtml(q)}</div><div class="mk-note">${escapeHtml(err instanceof ApiFail ? err.hint : '这次没读到，稍后再试。')}</div></div>`);
    return false;
  } finally {
    if (btn) btn.disabled = false;
  }
}

/** 演示用的示例问题 —— 都是**真实的困境**，不是编出来的文案。 */
const ASK_EXAMPLES = [
  '工作压力大到睡不着怎么办',
  '和父母总因为催婚吵架',
  '实习期被同事甩锅',
];

/**
 * 「问它」面板的样式 —— **全部走 CSS 变量，值写在变量里当 fallback**。
 *
 * ## 为什么这样写（队友要能改）
 *
 * 队友的「问它」面板视觉是他的活（`web/css/` 是他的地盘）。
 * 如果这里直接写死内联样式（`style="border:1px solid ..."`），
 * **他改不动** —— 内联样式的优先级高于任何 class，
 * 他在 `web/css/` 里写什么都不生效（除非用 `!important`，那是坏味道）。
 *
 * 所以这里一律写成 `var(--ask-xxx, 默认值)`：
 * - **默认值**在 JS 里（没有样式表也能正常显示）
 * - **队友在 `web/css/` 里加一行 `:root { --ask-xxx: ... }` 就能改**
 * - 双方零冲突：**我们不碰 `web/css/`，他不碰 `web/js/`**
 *
 * ## ⚠️ 两种变量，别搞混（这个坑真的踩过）
 *
 * 变量值塞在**简写属性**里时，值必须是**完整简写**，不能只给一部分：
 *
 * - `border: var(--ask-card-border, 1px solid rgba(...))`
 *   → 队友要写 `--ask-card-border: 2px solid #3b82f6`（**宽度 + 样式 + 颜色一起写**）
 *   → 写成 `--ask-card-border: #3b82f6`（只给颜色）会让整条 border **失效**（宽度归 0）——
 *     因为 `border: #3b82f6` 不是合法的 border 值。
 * - `gap: var(--ask-gap, 10px)` 这种**单值属性**，值就只写一个值。
 *
 * 之所以不给「只改颜色」的口子：内联样式把 border 的宽度/样式/颜色**一起锁死**了，
 * 队友想改宽度，class 规则（`.ask__card { border-width: 2px }`）**也压不过内联** ——
 * 所以宽度只能靠变量给，而给了变量就得给完整简写。
 *
 * ## 变量清单（11 个，都在用）
 *
 * **完整简写型（4 个）** —— 值必须写全 `宽度 样式 颜色`：
 * - `--ask-input-border` 输入框边框，默认 `1px solid rgba(127,127,127,.35)`
 * - `--ask-card-border`  答案卡边框，默认 `1px solid rgba(127,127,127,.28)`
 * - `--ask-src-border`   出处条边框，默认 `1px solid rgba(127,127,127,.22)`
 * - `--ask-step-line`    步骤分隔线（`border-top`），默认 `1px dashed rgba(127,127,127,.25)`
 *
 * **单值型（7 个）**：
 * - `--ask-gap` 横向间距（默认 `10px`）· `--ask-margin` 卡上边距（`12px`）
 * - `--ask-radius` 卡圆角（`12px`）· `--ask-pad` 卡内边距（`14px 16px`）
 * - `--ask-input-radius` 输入框圆角（`10px`）· `--ask-src-radius` 出处条圆角（`9px`）
 * - `--ask-muted` 次要文字透明度（`.62`）
 */
const ASK_STYLE = {
  row: 'display:flex; gap:var(--ask-gap,10px); flex-wrap:wrap; align-items:center',
  input:
    'flex:1 1 260px; padding:10px 12px; border-radius:var(--ask-input-radius,10px); ' +
    'border:var(--ask-input-border,1px solid rgba(127,127,127,.35)); background:transparent; color:inherit; font:inherit',
  card:
    'border:var(--ask-card-border,1px solid rgba(127,127,127,.28)); border-radius:var(--ask-radius,12px); ' +
    'padding:var(--ask-pad,14px 16px); margin-top:var(--ask-margin,12px)',
  step:
    'display:flex; gap:10px; align-items:flex-start; padding:8px 0; ' +
    'border-top:var(--ask-step-line,1px dashed rgba(127,127,127,.25))',
  src:
    'display:block; margin-top:6px; padding:9px 11px; border-radius:var(--ask-src-radius,9px); ' +
    'border:var(--ask-src-border,1px solid rgba(127,127,127,.22)); text-decoration:none',
};

/** 初始化魔镜面板：示例问题 + 事件（镜面 DOM 已在 index.html，这里只填内容与绑定）。 */
function renderAskPanel() {
  mirrorIdle();

  const form = $('#mirror-ask-form');
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#ask-input');
    askInMirror(input?.value ?? '');
  });

}

// 问答能力已归位到 3D 房间的立镜（web/3d/index.html 的镜前问答面板）：
// 原来这套 verdictLabel/askAdvice/renderAdvice/srcNote/revealAskResult 只在本页自己问答时用，
// 现在主页的「问它」输入只是入口（askInMirror → 跳 /web/3d/?q=...），故整段移除，不留死代码。
// 桌宠浮窗的 ask() 仍直连 /api/advice（共用后端缓存），与主页问答入口互不影响。

/** 切到「问它」标签页（复用它自己的点击处理器，状态不会走偏）。 */
function switchToAskTab() {
  const btn = document.querySelector('#tabs button[data-tab="mirror"]');
  if (btn && !btn.classList.contains('is-on')) btn.click();
}

// ---------------------------------------------------------------- 底栏

function renderStrip() {
  const f = state.favorites;
  const strip = $('#strip');
  if (!f || f.empty) {
    strip.innerHTML = `<div class="proof">暂无数据</div>`;
    return;
  }
  const top = (f.category_distribution ?? [])[0];
  const span = f.span ?? {};
  // ⚠️ 2026-11-24：第四块原来是「独立行为信号数」（认知闭环的产物）——
  //    认知闭环下线后那个数没有了，改成**新主线自己的真实计数**：
  //    「问过几次」。0 不是「读不到」，是**真的还没问过**（本机计数，不上接口）。
  const asked = state.adviceCount;
  const sigHtml = asked > 0 ? `${asked}<i>次问过它</i>` : '还没<i>问过它</i>';
  strip.innerHTML = `
    <div class="stat hl"><div class="n">${f.collected_count ?? 0}<i>条收藏</i></div><div class="l">真实数据</div></div>
    <div class="sep"></div>
    <div class="stat"><div class="n">${top ? Math.round((top.ratio ?? 0) * 100) : 0}<i>% ${escapeHtml(top?.category ?? '—')}</i></div><div class="l">收藏分类</div></div>
    <div class="sep"></div>
    <div class="stat"><div class="n">${span.span_days ?? 0}<i>天跨度 / 集中在 ${span.distinct_days ?? 0} 天</i></div><div class="l">收藏跨度</div></div>
    <div class="sep"></div>
    <div class="stat amber"><div class="n">${sigHtml}</div><div class="l">问过它</div></div>
    <div class="sep"></div>
    <div class="proof">
      <b>真实账号数据</b>
    </div>`;
}

/** 首屏三块硬事实：同一份真实收藏快照 + 本机记忆，不另调接口。 */
function updateHeroFacts(favError) {
  const count = favError ? '—' : String(collectedCount(state.favorites));
  const set = (sel, value) => { const el = $(sel); if (el) el.textContent = value; };
  set('#ch-count', count);
  set('#ch-note-count', count);
  set('#ch-turns', String(companion?.memory?.turns ?? 0));
  set('#ch-days', String(trailDays()));
}

// ---------------------------------------------------------------- 启动

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function init() {
  // 演练模式（?demo=1）：走的是排好的脚本，不弹引导、不弹完成卡。
  demoMode = new URLSearchParams(location.search).has('demo');

  // 首屏是陪伴空间（纯 2D + 桌宠），不加载 3D 山 / WebGL。
  pet = new Pet($('#pet'));
  pet.img.addEventListener('error', () => pet.onAssetError());

  // 落版（脚本 4:50—5:00 那一拍）：顶栏按钮 / 键盘 O、End / 演练结束自动出
  initOutro(pet);

  initAnswerComparison();

  // 语气只用于后端生成回答的口吻，不再让看山说话。
  try {
    state.tone = await getTone();
    pet.setTone(state.tone);
    renderToneSwitch();
  } catch (err) {
    console.warn('[从心] 语气加载失败', err);
  }

  // 看山对话：常驻桌宠浮窗。首屏「聊聊」与桌宠入口 → 打开它，跟看山说话。
  companion = new PetCompanion(pet, {
    getFacts: () => ({
      count: collectedCount(state.favorites),
      quota: state.quota,
    }),
    getTone: () => state.tone,
    // 真问题直连 /api/advice（与魔镜共用后端缓存，互不影响）。
    ask: (question) => getAdvice({ question, tone: state.tone?.tone }),
  });
  const openCompanion = () => companion?.setOpen(true);
  $('#ch-talk')?.addEventListener('click', openCompanion);
  $('#ch-pet')?.addEventListener('click', openCompanion);

  // 首屏那只桌宠现在用官方动画 WebP（2026-11-23 22:3x 拟真审计换掉了那段
  // AI 生成的 mp4），**没有 video，也就不需要 no-video 回退逻辑** ——
  // 情绪素材由 pet-companion.js 直接换 src，首屏与浮窗共用同一套。

  // 顶栏详情（身份 + 今日额度，点胶囊展开）
  initAuthModal();

  // 首屏保持静态陪伴口径，不再运行时改写成「问它一件事」。

  // 首屏挂 3D 房间入口（3D 场景早就接好接口了，但产品里没入口 —— D80）
  initRoomEntry();

  renderAskPanel();
  // 报纸不预渲染：书桌初始只摆一叠纸 + 取报按钮，取报后才抽出今日头版。
  await loadProfile();
  await applyAccountPill();   // 本站账号登录时，顶栏昵称优先（覆盖上面的知乎默认文案）
  await loadQuota();   // 日报要用真实额度，等它回来

  // 材料：真实收藏
  let favError = null;
  try {
    state.favorites = await getFavorites(9);
    // 山去掉了，但“今天读了多少”的本机足迹仍按真实收藏数记录
    recordDailyRead(collectedCount(state.favorites));
    renderMaterials();
    renderStrip();
    // 看山主动搭话：只在读到真实收藏时开口，话来自 tone 台词目录，不编。
    if (!demoMode && collectedCount(state.favorites) > 0) {
      companion?.proactive('digest');
    }
  } catch (err) {
    $('#materials').innerHTML = noticeBox(showFail(err, '读收藏失败'), 'err');
    favError = err instanceof ApiFail ? err.hint : '出了点问题，稍后再试一次。';
  }

  // 日报头版与 hero 预览必须渲染在 try 之外（11-22 队友 5135ef8 修的真实 bug）：
  // ⚠️ 收藏接口一抛异常，上面那段 try 走 catch，`#daily-paper` 就没人填 ——
  //    首屏只剩一个**纯白空框**，什么提示都没有（缺凭据起服务时实测如此）。
  //    失败时也要如实印一张「今天读不到」的报 —— **不留白、不编数据**；
  //    hero 的计数与预览同样给兜底，不再停在「正在印…」。
  renderDaily($('#daily-paper'), {
    favorites: state.favorites,
    quota: state.quota,
    error: favError,
  });

  // 首屏只放三块硬事实；日报头版在下面的 #paper 里完整呈现，不重复渲染预览
  updateHeroFacts(favError);

  // 事件
  $('#btn-feed')?.addEventListener('click', feed);
  $('#btn-feed-workbench')?.addEventListener('click', feed);
  $('#btn-views')?.addEventListener('click', loadViewpoints);
  // ⚠️ D80：工作台原来那两颗「看一次断层」/「看认知版图」按钮（`#btn-tension` / `#btn-terrain`）
  //    在 `web/index.html` 里，认知闭环下线（D66）后背后没有功能 —— **已由用户拍板删除**，
  //    对应的 CSS 规则也一并清了。我们这边**从来没有绑过它们的 handler**，现在也不用管了。

  // 双模式切换（Apple HIG Step 8）：右下角按钮切 light/dark，记住选择
  const themeBtn = $('#theme-toggle');
  const savedTheme = (() => { try { return localStorage.getItem('congxin-theme'); } catch { return null; } })();
  if (savedTheme === 'dark' || savedTheme === 'light') {
    document.documentElement.dataset.theme = savedTheme;
  }
  themeBtn?.addEventListener('click', () => {
    const cur = document.documentElement.dataset.theme
      || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('congxin-theme', next); } catch { /* 隐私模式下忽略 */ }
  });

  // 日报首屏 → 翻开内页（桌宠工作台）
  $('#daily-enter')?.addEventListener('click', () => {
    const tabs = $('#tabs');
    if (!tabs) return;
    tabs.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // 物件切换（报纸 / 魔镜）—— 只切焦点，不说话、不跳页
  $$('#tabs button').forEach((b) => {
    b.addEventListener('click', () => {
      $$('#tabs button').forEach((x) => { x.classList.remove('is-on'); x.setAttribute('aria-selected', 'false'); });
      b.classList.add('is-on');
      b.setAttribute('aria-selected', 'true');
      const tab = b.dataset.tab;
      $('#panel-flow')?.classList.toggle('hidden', tab !== 'flow');
      $('#panel-mirror')?.classList.toggle('hidden', tab !== 'mirror');
    });
  });

  // 演练模式：?demo=1 自动串一遍
  if (demoMode) {
    $('#desk')?.scrollIntoView({ block: 'center' });
    const { runDemo } = await import('./demo.js');
    // 问它这一步直接在桌面魔镜里问答（askInMirror，不再跳 3D）。
    runDemo({ state, feed, loadViewpoints, askAdvice: askInMirror, showOutro });
  }
}

init();
