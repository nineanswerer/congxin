/**
 * 「从心」后端入口。
 *
 * 技术底座（D22）：前端 + Node 单进程，**零数据库、零中间件**，
 * 会话放进程内 Map。部署走知乎 AI Works 源码发布。
 *
 * 当前实现的接口（对应 contracts/api.json v0.7 的 **11 个路径**，**全部已实现**）：
 *   GET  /api/quota
 *   GET  /api/behavior/favorites
 *   GET  /api/behavior/followees
 *   GET  /api/behavior/contents
 *   GET  /api/tone
 *   GET  /api/auth/profile
 *   GET  /api/auth/login
 *   GET  /api/auth/callback
 *   POST /api/auth/logout
 *   POST /api/cards
 *   POST /api/advice          ← 「问它」：新主线（2026-11-24 / D66）
 *
 * ⚠️ 认知闭环那四个路径（`/api/behavior/tension`、`/api/situation/question`、
 *    `/api/terrain`、`/api/terrain/answer`）**已随闭环下线删除** —— 别再往回加。
 */

import express from 'express';
import { config, assertConfig } from './config.js';
import { toApiError } from './lib/errors.js';
import { cacheStats } from './lib/cache.js';
import { quotaRouter } from './routes/quota.js';
import { behaviorRouter } from './routes/behavior.js';
import { adviceRouter } from './routes/advice.js';
import { toneRouter } from './routes/tone.js';
import { authRouter } from './routes/auth.js';
import { accountRouter } from './routes/account.js';
import { cardsRouter } from './routes/cards.js';
import { loadTaxonomy } from './taxonomy.js';
import { loadTone } from './tone.js';
import { sessionStats } from './session.js';
import { authContextMiddleware, authSessionStats } from './lib/auth-session.js';
import { accountCount } from './lib/local-accounts.js';
import { mountWeb } from './lib/web-static.js';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

// 前端与接口**同源**（开发期由 web/serve.js 代理，部署期同一个进程挂载），
// 所以这里不需要 CORS —— 加了反而会让任何站点都能调我们的接口。

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    service: 'congxin-server',
    cache: cacheStats(),
    sessions: sessionStats(),
    auth: authSessionStats(),
    local_accounts: accountCount(),
    oauth_configured: Boolean(config.oauthAppId && config.oauthAppKey && config.oauthRedirectUri),
    taxonomy_version: (() => {
      try {
        return loadTaxonomy().version;
      } catch {
        return null;
      }
    })(),
    tone_version: (() => {
      try {
        return loadTone().version;
      } catch {
        return null;
      }
    })(),
    tone_default: (() => {
      try {
        return loadTone().default;
      } catch {
        return null;
      }
    })(),
    upstream_mode: config.oauthToken ? 'oauth' : 'access_secret',
    time: new Date().toISOString(),
  });
});

// 登录上下文：把**当前请求的 OAuth token**带给上游调用层（没有会话时走 Access Secret 自读）
app.use(authContextMiddleware);

app.use(quotaRouter);
app.use(behaviorRouter);
app.use(adviceRouter);
app.use(toneRouter);
app.use(authRouter);
app.use(accountRouter);
app.use(cardsRouter);

// 前端页面与素材挂到**同一个进程**（D22 部署形态：前端 + Node 单进程）。
// ⚠️ 顺序有讲究：必须在上面所有接口路由**之后**（不然 /api/* 会被静态吃掉）、
//    在下面的 404 兜底**之前**（不然静态永远轮不到）。
const web = mountWeb(app);

app.use((req, res) => {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: `没有这个接口：${req.method} ${req.path}`,
      user_hint: '这个地址好像写错了',
      retryable: false,
      retry_after_ms: null,
      upstream: null,
      detail: null,
    },
  });
});

// 统一错误出口：**只暴露契约里的字段，不透栈、不透服务器路径**
//
// ⚠️ `toApiError` 已经把内部异常连同**排查 id** 打进服务端日志了，
//    这里只负责把契约里的错误信封发出去（2026-11-19 修：
//    之前未处理异常的栈会顺着 `detail` 原样吐给浏览器）。
app.use((err, req, res, next) => {
  const apiError = toApiError(err);
  res.status(apiError.httpStatus).json(apiError.toBody());
});

// 启动自检：**警告，不退出**（11-19 改）。
// 缺凭据时崩成 CrashLoop → 评委打开链接是空白页；照常起 → 接口回真实错误提示，
// 前端把 user_hint 显示出来（官方提交前检查第 7 条：失败要有真实提示，不许给假数据）。
const configProblems = assertConfig();
if (configProblems.length > 0) {
  console.warn('[server] ⚠️ 配置不完整 —— 服务照常启动：');
  for (const problem of configProblems) console.warn(`[server]    - ${problem}`);
  console.warn('[server]    缺凭据的接口会回真实错误提示（不会返回假数据）。');
}

// 监听**全地址**（0.0.0.0）：容器里只听 127.0.0.1 的话，公网链接打不开。
// 端口来自 PORT（平台注入，CloudBase HTTP 函数固定 9000），本地默认 9000。
app.listen(config.port, config.host, () => {
  console.log(`[server] 「从心」后端已启动：http://${config.host}:${config.port}`);
  console.log(`[server] 前端页面：${web.mounted ? 'http://' + config.host + ':' + config.port + '/web/' : '未挂载（只发 API）'}`);
  console.log(`[server] 上游鉴权模式：${config.oauthToken ? 'OAuth（登录用户）' : 'Access Secret（开发期自读）'}`);
  console.log(`[server] 知乎登录入口：${config.oauthAppId && config.oauthAppKey && config.oauthRedirectUri ? '已就绪' : '未就绪（App ID / App Key 由赛事页面在项目创建后分配）'}`);
  console.log(`[server] 缓存 TTL：${config.cacheTtlMs}ms`);
});

export default app;
