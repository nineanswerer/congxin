/**
 * 3D 对接层：把场景里的实物接到后端的真实接口上。
 *
 * 口径纪律（与 contracts/ 与 D38 一致）：
 *  · 界面上每一个字只有两种来源：接口字段原样，或标注「本机」。
 *  · 没取到数据之前，物件保持「未取数」形态：不预生成、不填示例值、不拿示例顶替。
 *  · 空数据（empty + empty_notice）与失败（error.user_hint）必须分开显示。
 *  · 额度闸门按 /api/quota 的 api_id 分组判：镜子烧直答组（zhida_openai），
 *    书架与日报烧 user_data 组；闸门只在这组确实出现且 remaining 为 0 时才拦。
 *  · 同一个问题重复问不烧额度：后端 5 分钟缓存命中即返回（meta.cached）。
 */

/* 本模块不引 three：贴纸用的 THREE 从场景里拿（window.__congxinScene.THREE），
   这样对接层是一个纯本地文件，加载不依赖 CDN，也不会拖慢场景首屏。 */

/* ------------------------------------------------------------------ 常量 */

const API = {
  quota: '/api/quota',
  favorites: '/api/behavior/favorites',
  profile: '/api/auth/profile',
  advice: '/api/advice',
};

/** 本机存储：待办、红色贴纸、蓝色贴纸、当天提问记录。 */
const LS = {
  todos: 'congxin-3d-todos',
  red: 'congxin-3d-red-stickers',
  blue: 'congxin-3d-blue-stickers',
  asks: 'congxin-3d-asks',
};

/** 额度闸门：各功能烧的是哪一组。 */
const GATE = {
  advice: ['zhida_openai'],
  userdata: ['user_data'],
};

const GATE_TEXT = '今天的调用次数用完了，明天再来';
const NO_CREDENTIAL = '知乎凭据没配好或已失效，这次读不到知乎上的数据。';

/* ------------------------------------------------------------------ 小工具 */

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
};

const lsGet = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
};

const lsSet = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 本机存储不可用时只丢本机数据，不影响接口取数 */
  }
};

const pad2 = (n) => String(n).padStart(2, '0');

/** 本地日期（YYYY-MM-DD）。fav_time 是秒。 */
const dayKey = (ts) => {
  const d = ts ? new Date(ts * 1000) : new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

const todayKey = () => dayKey(0);

/** 依据编号 → 「依据 1、3 条」（与工作台 app.js 同一写法）。 */
const fmtRefs = (refs) => {
  const list = (refs || []).filter((n) => Number.isFinite(Number(n)));
  if (!list.length) return '依据这几条';
  return `依据 ${list.join('、')} 条`;
};

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);

const host = () => (window.__congxinScene || null);

/* ------------------------------------------------------------------ 取数 */

/** 统一读接口：失败把后端的 user_hint 原样带出去，不自己编提示。 */
async function request(path, init) {
  const res = await fetch(path, {
    ...init,
    headers: { accept: 'application/json', ...(init && init.headers ? init.headers : {}) },
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok || (body && body.error)) {
    const err = new Error((body && body.error && body.error.message) || `HTTP ${res.status}`);
    err.code = (body && body.error && body.error.code) || `HTTP_${res.status}`;
    err.userHint = (body && body.error && body.error.user_hint) || '这次没读到知乎上的数据，稍后再试一次。';
    err.status = res.status;
    throw err;
  }
  return body || {};
}

/** 额度闸门：这组额度确实为 0 才拦；组不在返回里就放行（不猜）。 */
async function quotaBlocked(group) {
  const ids = GATE[group];
  if (!ids) return false;
  let body;
  try {
    body = await request(API.quota);
  } catch {
    return false; // 额度读不到时不拦：真拦会误伤
  }
  const apis = (body.data && body.data.apis) || [];
  for (const id of ids) {
    const row = apis.find((a) => a.api_id === id);
    if (row && Number(row.remaining) <= 0) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ 面板 */

let panelNode = null;
let styleNode = null;

function ensureStyle() {
  if (styleNode) return;
  styleNode = el('style');
  styleNode.textContent = `
.x3d-panel{position:fixed;left:0;right:0;bottom:0;z-index:30;margin:0 auto;max-width:560px;
 padding:14px 16px calc(16px + env(safe-area-inset-bottom));background:rgba(30,21,13,.94);
 backdrop-filter:blur(16px);border-top:1px solid rgba(255,214,150,.26);border-radius:18px 18px 0 0;
 color:#f6efe2;transform:translateY(116%);transition:transform .3s cubic-bezier(.2,.85,.2,1);
 max-height:78vh;overflow:auto}
.x3d-panel.show{transform:translateY(0)}
.x3d-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
.x3d-head b{font-size:15.5px;font-weight:650}
.x3d-head button{font:inherit;font-size:12px;color:#f6efe2;cursor:pointer;padding:5px 11px;border-radius:9px;
 border:1px solid rgba(255,214,150,.22);background:rgba(255,214,150,.07)}
.x3d-body{margin-top:10px;font-size:12.5px;line-height:1.6;color:#e6d8c0}
.x3d-body h4{font-size:12.5px;font-weight:650;color:#f0dcb8;margin:12px 0 5px}
.x3d-body p{margin:4px 0;color:#cbb597}
.x3d-body ul{list-style:none;margin:4px 0}
.x3d-body li{padding:4px 0 4px 14px;position:relative}
.x3d-body li:before{content:'';position:absolute;left:2px;top:11px;width:6px;height:6px;border-radius:50%;
 background:#e9a94b}
.x3d-body a{color:#f0c987;text-decoration:none;border-bottom:1px solid rgba(240,201,135,.35)}
.x3d-row{display:flex;gap:8px;align-items:center;margin-top:9px;flex-wrap:wrap}
.x3d-input{flex:1;min-width:180px;font:inherit;font-size:13px;padding:8px 10px;border-radius:10px;
 border:1px solid rgba(255,214,150,.24);background:rgba(20,13,8,.6);color:#f6efe2}
.x3d-go{font:inherit;font-size:13px;font-weight:650;padding:8px 14px;border-radius:10px;cursor:pointer;
 border:1px solid #e8b26a;background:#e8b26a;color:#2b1c0a}
.x3d-tag{display:inline-block;font-size:11px;padding:1px 7px;border-radius:999px;margin-left:6px;
 border:1px solid rgba(255,214,150,.28);color:#e8c99a}
.x3d-local{border-color:rgba(150,200,255,.35);color:#a9cdf0}
.x3d-empty{color:#c0ad92}
.x3d-err{color:#f0b3a3}
.x3d-book{display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px solid rgba(255,214,150,.10)}
.x3d-book b{font-weight:650}
.x3d-blue{background:rgba(120,180,255,.16);border:1px solid rgba(120,180,255,.4);color:#cfe4ff;
 border-radius:8px;padding:6px 9px;margin:4px 0;font-size:12px}
.x3d-red{background:rgba(255,150,140,.14);border:1px solid rgba(255,150,140,.38);color:#ffd4ce;
 border-radius:8px;padding:6px 9px;margin:4px 0;font-size:12px}
.x3d-muted{color:#a08d74;font-size:11.5px}`;
  document.head.appendChild(styleNode);
}

function ensurePanel() {
  if (panelNode) return panelNode;
  ensureStyle();
  panelNode = el('div', 'x3d-panel');
  panelNode.id = 'x3d-panel';
  const head = el('div', 'x3d-head');
  const title = el('b');
  title.id = 'x3d-title';
  const close = el('button', null, '关闭');
  close.id = 'x3d-close';
  close.onclick = () => closePanel();
  head.appendChild(title);
  head.appendChild(close);
  const body = el('div', 'x3d-body');
  body.id = 'x3d-body';
  panelNode.appendChild(head);
  panelNode.appendChild(body);
  document.body.appendChild(panelNode);
  return panelNode;
}

/** 打开面板：builder 往 body 里填内容。 */
function openPanel(title, builder) {
  const p = ensurePanel();
  p.querySelector('#x3d-title').textContent = title;
  const body = p.querySelector('#x3d-body');
  body.textContent = '';
  builder(body);
  p.classList.add('show');
}

export function closePanel() {
  if (panelNode) panelNode.classList.remove('show');
}

function showError(body, err) {
  const p = el('p', 'x3d-err', err && err.userHint ? err.userHint : '这次没读到知乎上的数据，稍后再试一次。');
  body.appendChild(p);
}

function showLoading(body, text) {
  const p = el('p', 'x3d-empty', text || '正在读…');
  body.appendChild(p);
}

/* ------------------------------------------------------------------ 镜子 */

/** 本机提问记录（当天日报的一个来源，也是「我今天问了什么」）。 */
function pushAsk(question, tone) {
  const list = lsGet(LS.asks, []);
  list.push({ question, tone, at: Date.now(), day: todayKey() });
  lsSet(LS.asks, list.slice(-50));
}

/** 蓝色贴纸：只来自带出处的 advice，无 sources 不生成。 */
function pushBlueSticker(text, refs) {
  if (!text) return;
  const list = lsGet(LS.blue, []);
  if (list.some((s) => s.text === text)) return;
  list.push({ text, refs: refs || [], at: Date.now(), day: todayKey() });
  lsSet(LS.blue, list.slice(-30));
}

const VERDICT_TEXT = {
  applicable: '清晰',
  partially_applicable: '起雾',
  not_applicable: '无像',
};

function renderAdvice(body, data, meta) {
  const verdict = data.verdict;
  const tag = el('span', 'x3d-tag', VERDICT_TEXT[verdict] || '—');
  const head = el('p');
  head.appendChild(el('b', null, '镜面'));
  head.appendChild(tag);
  if (meta && meta.cached) head.appendChild(el('span', 'x3d-tag', '缓存'));
  body.appendChild(head);

  if (data.empty) {
    body.appendChild(el('p', 'x3d-empty', data.empty_notice || '这次没有内容。'));
    return;
  }
  if (data.summary) body.appendChild(el('p', null, data.summary));

  if (Array.isArray(data.plan) && data.plan.length) {
    body.appendChild(el('h4', null, '照着做的步骤'));
    const ul = el('ul');
    for (const step of data.plan) {
      const li = el('li');
      li.appendChild(el('span', null, step.text || ''));
      li.appendChild(el('span', 'x3d-tag', fmtRefs(step.source_indexes)));
      ul.appendChild(li);
    }
    body.appendChild(ul);
  }
  if (data.caveat) body.appendChild(el('p', null, data.caveat));

  if (Array.isArray(data.sources) && data.sources.length) {
    body.appendChild(el('h4', null, `本次翻了 ${data.sources.length} 条真实回答`));
    const ul = el('ul');
    for (const s of data.sources) {
      const li = el('li');
      const link = el('a', null, s.question_title || s.answer_url || '原回答');
      link.href = s.answer_url || s.question_url || '#';
      link.target = '_blank';
      link.rel = 'noreferrer';
      li.appendChild(link);
      const bits = [];
      if (s.author_name) bits.push(s.author_name);
      const comments = num(s.comment_count);
      if (comments !== null) bits.push(`评论 ${comments}`);
      const votes = num(s.vote_up_count);
      if (votes !== null) bits.push(`赞同 ${votes}`);
      if (bits.length) li.appendChild(el('span', 'x3d-tag', bits.join(' · ')));
      ul.appendChild(li);
    }
    body.appendChild(ul);
  }

  // 放松办法：知乎栏取自同一份响应（不额外烧一次直答），场景栏是本机动作。
  const zhihuSteps = (Array.isArray(data.plan) ? data.plan : []).filter((s) => (s.source_indexes || []).length);
  if (zhihuSteps.length) {
    body.appendChild(el('h4', null, '放松办法'));
    const ul = el('ul');
    for (const s of zhihuSteps.slice(0, 2)) {
      const li = el('li');
      li.appendChild(el('span', null, s.text || ''));
      li.appendChild(el('span', 'x3d-tag', '来自知乎'));
      ul.appendChild(li);
    }
    body.appendChild(ul);
  }
  body.appendChild(el('h4', null, '场景里的动作'));
  const row = el('div', 'x3d-row');
  const sceneActions = [
    { label: '开一盏灯', run: () => host() && host().actions && host().actions['台灯'] && host().actions['台灯'].run() },
    { label: '放一张唱片', run: () => host() && host().actions && host().actions['唱机'] && host().actions['唱机'].run() },
  ];
  for (const a of sceneActions) {
    const b = el('button', null, a.label);
    b.onclick = () => {
      a.run();
      const tag2 = el('span', 'x3d-tag x3d-local', '本机');
      row.appendChild(tag2);
    };
    row.appendChild(b);
  }
  body.appendChild(row);
}

function renderMirror() {
  openPanel('立镜', (body) => {
    const row = el('div', 'x3d-row');
    const input = el('input', 'x3d-input');
    input.type = 'text';
    input.placeholder = '你正卡着的是什么事';
    const btn = el('button', 'x3d-go', '问它');
    row.appendChild(input);
    row.appendChild(btn);
    body.appendChild(row);
    const out = el('div');
    body.appendChild(out);

    const send = async () => {
      const question = input.value.trim();
      btn.disabled = true;
      out.textContent = '';
      showLoading(out, '正在去知乎找相似处境…');
      try {
        if (await quotaBlocked('advice')) {
          out.textContent = '';
          out.appendChild(el('p', 'x3d-empty', GATE_TEXT));
          return;
        }
        const body2 = await request(API.advice, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ question, tone: 'gentle' }),
        });
        out.textContent = '';
        renderAdvice(out, body2.data || {}, body2.meta || {});
        pushAsk(question, 'gentle');
        const data = body2.data || {};
        if (!data.empty && Array.isArray(data.sources) && data.sources.length) {
          const steps = Array.isArray(data.plan) ? data.plan : [];
          if (steps.length) pushBlueSticker(steps[0].text, steps[0].source_indexes);
          else if (data.summary) pushBlueSticker(data.summary, []);
        }
        paintStickers();
      } catch (err) {
        out.textContent = '';
        showError(out, err);
      } finally {
        btn.disabled = false;
      }
    };
    btn.onclick = send;
    input.onkeydown = (e) => {
      if (e.key === 'Enter') send();
    };
  });
}

/* ------------------------------------------------------------------ 书架 */

/** 把收藏条目归到各个类目：distribution 的 evidence 带 url，每类最多 5 条。 */
function groupFavorites(fav) {
  const items = Array.isArray(fav.items) ? fav.items : [];
  const dist = Array.isArray(fav.category_distribution) ? fav.category_distribution : [];
  const byUrl = new Map();
  for (const b of dist) {
    const urls = new Set((b.evidence || []).map((e) => e.url).filter(Boolean));
    byUrl.set(b.category, new Set());
    for (const it of items) {
      if (urls.has(it.url)) byUrl.get(b.category).add(it.url);
    }
  }
  return { items, dist, byUrl };
}

function renderShelf() {
  openPanel('书架', (body) => {
    showLoading(body, '正在读收藏…');
    request(`${API.favorites}?limit=50`)
      .then((res) => {
        const fav = res.data || {};
        body.textContent = '';
        if (fav.empty) {
          body.appendChild(el('p', 'x3d-empty', fav.empty_notice || '你还没有收藏内容。'));
          return;
        }
        const { items, dist, byUrl } = groupFavorites(fav);
        const books = dist.filter((b) => b.count > 0);
        body.appendChild(el('p', null, `收藏 ${fav.collected_count} 条`));
        if (res.meta && res.meta.cached) body.appendChild(el('span', 'x3d-tag', '缓存'));
        for (const b of books) {
          const row = el('div', 'x3d-book');
          const left = el('b', null, b.category);
          const right = el('span', 'x3d-tag', `${b.count} 条`);
          row.appendChild(left);
          row.appendChild(right);
          row.style.cursor = 'pointer';
          row.onclick = () => renderBook(body, fav, b, byUrl);
          body.appendChild(row);
        }
        const unattributed = fav.collected_count - items.filter((it) => {
          for (const set of byUrl.values()) if (set.has(it.url)) return true;
          return false;
        }).length;
        if (unattributed > 0) {
          body.appendChild(el('p', 'x3d-muted', `还有 ${unattributed} 条没能归到某一本（上游每类最多点名 5 条）`));
        }
      })
      .catch((err) => {
        body.textContent = '';
        showError(body, err);
      });
  });
}

function renderBook(body, fav, bucket, byUrl) {
  const { items } = groupFavorites(fav);
  const urls = byUrl.get(bucket.category) || new Set();
  const list = items.filter((it) => urls.has(it.url));
  body.textContent = '';
  body.appendChild(el('h4', null, `${bucket.category} · 共 ${bucket.count} 条`));
  if (!list.length) {
    body.appendChild(el('p', 'x3d-empty', '这一类暂时列不出条目。'));
  }
  const ul = el('ul');
  for (const it of list) {
    const li = el('li');
    const link = el('a', null, it.title || it.url);
    link.href = it.url;
    link.target = '_blank';
    link.rel = 'noreferrer';
    li.appendChild(link);
    const bits = [];
    if (it.author && it.author.name) bits.push(it.author.name);
    if (it.fav_time) bits.push(dayKey(it.fav_time));
    const comments = it.engagement ? num(it.engagement.comment_count) : null;
    if (comments !== null) bits.push(`评论 ${comments}`);
    if (bits.length) li.appendChild(el('span', 'x3d-tag', bits.join(' · ')));
    ul.appendChild(li);
  }
  body.appendChild(ul);
  if (bucket.count > list.length) {
    body.appendChild(el('p', 'x3d-muted', `这一类共 ${bucket.count} 条，这里列出 ${list.length} 条`));
  }
  if (it_summary_truncated(body, list)) { /* 摘要截断在下面统一标 */ }
}

/** 上游摘要被截断时如实标出来（known_limits 第 1 条）。 */
function it_summary_truncated(body, list) {
  const truncated = list.filter((it) => {
    const s = (it.summary || '').trim();
    return s.endsWith('…') || /\.{3,}$/.test(s);
  });
  if (!truncated.length) return false;
  body.appendChild(el('p', 'x3d-muted', `摘要已被上游截断（${truncated.length}/${list.length} 条）`));
  return true;
}

/* ------------------------------------------------------------------ 信箱（日报） */

function renderMailbox() {
  openPanel('信箱', (body) => {
    showLoading(body, '正在拼今天的报…');
    const day = todayKey();
    Promise.all([
      request(`${API.favorites}?limit=50`).catch((e) => ({ __err: e })),
      request(API.quota).catch((e) => ({ __err: e })),
      request(API.profile).catch((e) => ({ __err: e })),
    ]).then(([favRes, quotaRes, profileRes]) => {
      body.textContent = '';
      body.appendChild(el('h4', null, `第 ${day} 期`));

      const credErr = [favRes, quotaRes, profileRes].find((r) => r && r.__err);
      if (credErr && credErr.__err) {
        body.appendChild(el('p', 'x3d-err', NO_CREDENTIAL));
        return;
      }

      // 当天收藏：fav_time 是秒，按本地日期切天
      const fav = favRes.data || {};
      const todayItems = (fav.items || []).filter((it) => it.fav_time && dayKey(it.fav_time) === day);
      body.appendChild(el('h4', null, '今天收藏的'));
      if (!todayItems.length) {
        body.appendChild(el('p', 'x3d-empty', '今天没有新增收藏'));
      } else {
        const ul = el('ul');
        for (const it of todayItems) {
          const li = el('li');
          const link = el('a', null, it.title || it.url);
          link.href = it.url;
          link.target = '_blank';
          link.rel = 'noreferrer';
          li.appendChild(link);
          const bits = [];
          if (it.author && it.author.name) bits.push(it.author.name);
          if (it.content_type) bits.push(it.content_type);
          const comments = it.engagement ? num(it.engagement.comment_count) : null;
          if (comments !== null) bits.push(`评论 ${comments}`);
          if (bits.length) li.appendChild(el('span', 'x3d-tag', bits.join(' · ')));
          ul.appendChild(li);
        }
        body.appendChild(ul);
      }

      // 当天我在镜前问过的事（本机记录）
      const asks = lsGet(LS.asks, []).filter((a) => a.day === day);
      body.appendChild(el('h4', null, '今天问过的'));
      if (!asks.length) {
        body.appendChild(el('p', 'x3d-empty', '今天还没有问过'));
      } else {
        const ul = el('ul');
        for (const a of asks) {
          const li = el('li');
          li.appendChild(el('span', null, a.question));
          li.appendChild(el('span', 'x3d-tag x3d-local', '本机'));
          ul.appendChild(li);
        }
        body.appendChild(ul);
      }

      // 真实额度：只用 /api/quota
      body.appendChild(el('h4', null, '今天的额度'));
      const apis = (quotaRes.data && quotaRes.data.apis) || [];
      if (!apis.length) {
        body.appendChild(el('p', 'x3d-empty', '这次没读到额度'));
      } else {
        const ul = el('ul');
        for (const a of apis) {
          const li = el('li');
          li.appendChild(el('span', null, a.api_name || a.api_id));
          li.appendChild(el('span', 'x3d-tag', `剩 ${a.remaining}`));
          ul.appendChild(li);
        }
        body.appendChild(ul);
      }

      // 账号
      const profile = profileRes.data || {};
      body.appendChild(el('h4', null, '账号'));
      if (profile.mode === 'developer_account') {
        body.appendChild(el('p', null, '开发期自读，非你的账号'));
      } else if (profile.mode === 'oauth') {
        body.appendChild(el('p', null, profile.fullname || '已登录'));
      } else {
        body.appendChild(el('p', null, '账号状态未知'));
      }
    });
  });
}

/* ------------------------------------------------------------------ 冰箱（待办） */

function renderFridge() {
  openPanel('冰箱', (body) => {
    const list = lsGet(LS.todos, []);
    body.appendChild(el('h4', null, '每日待办'));
    const ul = el('ul');
    if (!list.length) {
      body.appendChild(el('p', 'x3d-empty', '还没有待办'));
    }
    for (const t of list) {
      const li = el('li');
      li.appendChild(el('span', null, `${t.time ? t.time + ' ' : ''}${t.place ? t.place + ' ' : ''}${t.thing || ''}`));
      li.appendChild(el('span', 'x3d-tag x3d-local', '本机'));
      const del = el('button', null, '删掉');
      del.style.marginLeft = '8px';
      del.onclick = () => {
        const rest = lsGet(LS.todos, []).filter((x) => x.id !== t.id);
        lsSet(LS.todos, rest);
        renderFridge();
      };
      li.appendChild(del);
      ul.appendChild(li);
    }
    body.appendChild(ul);

    const row = el('div', 'x3d-row');
    const time = el('input', 'x3d-input');
    time.type = 'text';
    time.placeholder = '时间';
    time.style.maxWidth = '110px';
    const place = el('input', 'x3d-input');
    place.type = 'text';
    place.placeholder = '地点';
    place.style.maxWidth = '130px';
    const thing = el('input', 'x3d-input');
    thing.type = 'text';
    thing.placeholder = '要去做的事';
    const add = el('button', 'x3d-go', '记下');
    row.appendChild(time);
    row.appendChild(place);
    row.appendChild(thing);
    row.appendChild(add);
    body.appendChild(row);

    const save = () => {
      const text = thing.value.trim();
      if (!text) return;
      const all = lsGet(LS.todos, []);
      all.push({ id: `t_${Date.now()}`, time: time.value.trim(), place: place.value.trim(), thing: text, at: Date.now(), day: todayKey() });
      lsSet(LS.todos, all);
      renderFridge();
    };
    add.onclick = save;
    thing.onkeydown = (e) => {
      if (e.key === 'Enter') save();
    };
  });
}

/* ------------------------------------------------------------------ 记忆墙（贴纸） */

function renderWall() {
  openPanel('记忆墙', (body) => {
    const blue = lsGet(LS.blue, []);
    const red = lsGet(LS.red, []);
    body.appendChild(el('h4', null, '蓝贴纸 · 来自知乎'));
    if (!blue.length) {
      body.appendChild(el('p', 'x3d-empty', '还没有蓝贴纸'));
    }
    for (const s of blue) {
      const d = el('div', 'x3d-blue');
      d.appendChild(el('span', null, s.text));
      d.appendChild(el('span', 'x3d-tag', '来自知乎'));
      body.appendChild(d);
    }
    body.appendChild(el('h4', null, '红贴纸 · 你自己写的'));
    if (!red.length) {
      body.appendChild(el('p', 'x3d-empty', '还没有红贴纸'));
    }
    for (const s of red) {
      const d = el('div', 'x3d-red');
      d.appendChild(el('span', null, s.text));
      d.appendChild(el('span', 'x3d-tag x3d-local', '本机'));
      body.appendChild(d);
    }
    const row = el('div', 'x3d-row');
    const input = el('input', 'x3d-input');
    input.type = 'text';
    input.placeholder = '写一句你自己的';
    const add = el('button', 'x3d-go', '贴上');
    row.appendChild(input);
    row.appendChild(add);
    body.appendChild(row);
    const save = () => {
      const text = input.value.trim();
      if (!text) return;
      const all = lsGet(LS.red, []);
      all.push({ text, at: Date.now(), day: todayKey() });
      lsSet(LS.red, all);
      renderWall();
      paintStickers();
    };
    add.onclick = save;
    input.onkeydown = (e) => {
      if (e.key === 'Enter') save();
    };
  });
}

/* ------------------------------------------------------------------ 贴纸上墙 */

let stickerGroup = null;

/** 把蓝/红贴纸画成书房后墙上的小纸片。 */
function paintStickers() {
  const sceneApi = host();
  if (!sceneApi || !sceneApi.scene) return;
  const THREE = sceneApi.THREE;
  if (!THREE) return;
  if (sceneApi.hideMockPapers) sceneApi.hideMockPapers();
  const slots = sceneApi.stickerSlots || [];
  const blue = lsGet(LS.blue, []);
  const red = lsGet(LS.red, []);
  const list = [...blue.map((s) => ({ text: s.text, color: 'rgb(127,182,255)' })), ...red.map((s) => ({ text: s.text, color: 'rgb(255,154,140)' }))];

  if (stickerGroup) {
    sceneApi.scene.remove(stickerGroup);
    stickerGroup.traverse((o) => {
      if (o.isMesh) {
        o.geometry.dispose();
        if (o.material && o.material.map) o.material.map.dispose();
        o.material.dispose();
      }
    });
    stickerGroup = null;
  }
  if (!list.length) return;

  stickerGroup = new THREE.Group();
  stickerGroup.name = 'congxin-stickers';
  list.slice(0, slots.length).forEach((s, i) => {
    const slot = slots[i];
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = s.color;
    ctx.fillRect(0, 0, 256, 256);
    ctx.fillStyle = '#1b1208';
    ctx.font = '600 22px "PingFang SC", "Microsoft YaHei", sans-serif';
    const chars = String(s.text || '').slice(0, 26);
    for (let k = 0; k < chars.length; k += 12) {
      ctx.fillText(chars.slice(k, k + 12), 14, 34 + Math.floor(k / 12) * 30);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.34), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95 }));
    mesh.position.set(slot[0], slot[1], slot[2]);
    stickerGroup.add(mesh);
  });
  sceneApi.scene.add(stickerGroup);
}

/* ------------------------------------------------------------------ 对外接口 */

/** 场景点开物件时调用；返回 true 表示这一件由对接层接管。 */
export function open(name) {
  switch (name) {
    case '立镜':
      renderMirror();
      return true;
    case '书架':
      renderShelf();
      return true;
    case '信箱':
      renderMailbox();
      return true;
    case '冰箱':
      renderFridge();
      return true;
    case '记忆墙':
      renderWall();
      paintStickers();
      return true;
    default:
      return false;
  }
}

/** 场景关闭卡片时，把对接层的面板一起收起。 */
export function close() {
  closePanel();
}

export { paintStickers };
