/**
 * 登录与会话路由（知乎 OAuth）。
 *
 * 契约：GET /api/auth/profile、GET /api/auth/login、GET /api/auth/callback、POST /api/auth/logout
 * （见 contracts/api.json v0.4）
 *
 * ## 两种模式
 *
 * `GET /api/auth/profile` **永远返回 200**，但有两种模式（看 `data.mode`）：
 *
 * - `oauth` —— 用户授权过知乎 → 返回真实昵称 / 头像 / 一句话介绍。
 * - `developer_account` —— 开发期没有 OAuth 会话 → 昵称等字段为 null。
 *   **不许在这个模式下编昵称**（官方提交前检查第 6、7 条查的就是假数据与假身份）。
 *
 * ## 凭证没到位时怎么办
 *
 * App ID / App Key **由赛事页面在项目创建后分配**（不走通用邮件申请流程）。
 * 拿不到时 login / callback **诚实返回 401 OAUTH_REQUIRED**，
 * **绝不伪造一个跳转**——那属于「假成功」，官方明令禁止。
 */

import { Router } from 'express';
import {
  config, setAccessSecret, hasAccessSecret, setOAuthConfig, oauthConfigFlags,
} from '../config.js';
import { ApiError } from '../lib/errors.js';
import {
  authContext,
  createAuthSession,
  destroyAuthSession,
  readCookie,
  setAuthCookie,
  clearAuthCookie,
  updateAuthSessionProfile,
} from '../lib/auth-session.js';
import {
  oauthConfigured,
  buildAuthorizeUrl,
  exchangeCodeForToken,
  fetchUserProfile,
} from '../zhihu/oauth.js';

export const authRouter = Router();

/** 用户资料缓存 5 分钟：省上游调用，也让昵称在一次演示里保持稳定。 */
const PROFILE_TTL_MS = 5 * 60 * 1000;

function meta(source, extra = {}) {
  return {
    source,
    fetched_at: Math.floor(Date.now() / 1000),
    cached: false,
    cache_age_s: 0,
    pet_state: 'idle',
    quota: null,
    warnings: [],
    ...extra,
  };
}

function oauthNotReady() {
  return new ApiError('OAUTH_REQUIRED', 'OAuth 凭证还没发放，登录入口暂不可用', {
    userHint: '登录功能还没开启，先用现在的版本体验',
    detail:
      '需要 ZHIHU_OAUTH_APP_ID / ZHIHU_OAUTH_APP_KEY / ZHIHU_OAUTH_REDIRECT_URI；' +
      'App ID 与 App Key 由赛事页面在项目创建后分配',
  });
}

/**
 * GET /api/auth/profile —— 当前登录用户资料。
 * **永远 200**（取不到资料也是 200 + empty + empty_notice）。
 */
authRouter.get('/api/auth/profile', async (req, res, next) => {
  try {
    const ctx = authContext.getStore();

    // 没有 OAuth 会话 → 开发期自读模式。**上游没有「读自己昵称」的接口，所以字段为 null。**
    if (!ctx || !ctx.accessToken) {
      res.json({
        data: {
          mode: 'developer_account',
          uid: null,
          hash_id: null,
          fullname: null,
          gender: null,
          headline: null,
          description: null,
          avatar_url: null,
          url: null,
          empty: true,
          empty_notice: '还没接知乎登录，先用通用称呼叫你。',
        },
        meta: meta('none'),
      });
      return;
    }

    const age = Date.now() - (ctx.profileFetchedAt || 0);
    let profile = ctx.profile;
    let cached = false;

    if (!profile || age > PROFILE_TTL_MS) {
      profile = await fetchUserProfile(ctx.accessToken);
      updateAuthSessionProfile(ctx.sid, profile);
      cached = false;
    } else {
      cached = true;
    }

    res.json({
      data: {
        mode: 'oauth',
        uid: profile.uid ?? null,
        hash_id: profile.hash_id ?? null,
        fullname: profile.fullname ?? null,
        gender: profile.gender ?? null,
        headline: profile.headline ?? null,
        description: profile.description ?? null,
        avatar_url: profile.avatar_url ?? null,
        url: profile.url ?? null,
        empty: false,
        empty_notice: null,
      },
      meta: meta('zhihu:openapi_user', {
        cached,
        cache_age_s: cached ? Math.floor(age / 1000) : 0,
      }),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/auth/login —— 发起授权（302 跳转到知乎授权页）。
 * 凭证没到位就诚实 401，**不伪造跳转**。
 */
authRouter.get('/api/auth/login', (req, res, next) => {
  try {
    if (!oauthConfigured()) throw oauthNotReady();
    res.redirect(302, buildAuthorizeUrl());
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/auth/callback —— 授权回调：换 token → 取用户身份 → 建会话 → 302 回前端。
 */
authRouter.get('/api/auth/callback', async (req, res, next) => {
  try {
    if (!oauthConfigured()) throw oauthNotReady();

    // 官方实测：回调参数是 `authorization_code`（不是旧文档里的 `code`）；
    // 但换 token 的表单字段又叫 `code`。接收端两个都收，以 authorization_code 优先。
    const code = req.query?.authorization_code || req.query?.code;
    if (!code) {
      throw new ApiError('VALIDATION_ERROR', '回调里没有授权码', {
        userHint: '授权没有完成，重新点一次登录试试',
      });
    }

    const { accessToken, expiresIn } = await exchangeCodeForToken(code);

    // 官方要求：建立会话前要确认响应里有**有效用户标识**，不能拿空对象建会话。
    const profile = await fetchUserProfile(accessToken);

    const sid = createAuthSession({ accessToken, expiresIn, profile });
    setAuthCookie(res, sid, expiresIn);

    // 回前端。Token 只在服务端，浏览器拿到的只有这一个 HttpOnly Cookie。
    res.redirect(302, config.frontOrigin || '/');
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/auth/logout —— 退出登录、清会话。
 * **幂等**：没有会话也返回 200。
 */
authRouter.post('/api/auth/logout', (req, res) => {
  const sid = readCookie(req, config.sessionCookieName);
  destroyAuthSession(sid);
  clearAuthCookie(res);
  res.json({
    data: {
      logged_in: false,
      mode: 'developer_account',
      notice: '已退出登录。',
    },
    meta: meta('none'),
  });
});

/**
 * GET /api/auth/secret —— 密钥是否已配置（**只回布尔，绝不回显密钥**）。
 * 供浮窗打开时显示「已配置 / 未配置」。
 */
authRouter.get('/api/auth/secret', (req, res) => {
  res.json({
    data: { configured: hasAccessSecret() },
    meta: meta('none'),
  });
});

/**
 * GET /api/auth/status —— 浮窗入口状态：OAuth 能否登录、密钥是否已配置、是否已登录。
 * **只回布尔/枚举，绝不回显任何密钥或 token**，前端据此决定登录按钮是否可点。
 */
authRouter.get('/api/auth/status', (req, res) => {
  const ctx = authContext.getStore();
  const loggedIn = Boolean(ctx && ctx.accessToken);
  res.json({
    data: {
      oauth_configured: oauthConfigured(),
      oauth: oauthConfigFlags(),   // 逐项布尔（app_id_set / app_key_set / redirect_uri_set），不回显值
      secret_configured: hasAccessSecret(),
      logged_in: loggedIn,
      mode: loggedIn ? 'oauth' : 'developer_account',
    },
    meta: meta('none'),
  });
});

/**
 * POST /api/auth/oauth-config —— 运行期填入 OAuth 登录凭证（浮窗「配置登录」）。
 *
 * 赛事发放的 App ID / App Key 可能晚于构建到位，所以允许在浮窗里填一次立即生效：
 * 只写进程内存，不落盘、不写日志、不进任何响应体。
 * redirect_uri 留空时用当前请求的 origin 自动补全为本站 /api/auth/callback；
 * 若赛事登记的是别的回调地址，可显式传入覆盖（必须与登记值逐字符一致）。
 * 响应只回逐项布尔，绝不回显任何凭证。
 */
authRouter.post('/api/auth/oauth-config', (req, res, next) => {
  try {
    // ⚠️ D88：这个接口没有任何鉴权 —— 公网上任何访客都能改掉服务器内存里的
    //    OAuth App ID / App Key。交付版整块关闭（见 config.js 的说明）。
    if (!config.allowRuntimeCredentialConfig) {
      throw new ApiError('VALIDATION_ERROR', '本期不开放运行期改 OAuth 凭证', {
        userHint: '这个演示版不开放知乎账号登录，凭证由部署时配置',
        httpStatus: 403,
      });
    }
    const appId = typeof req.body?.app_id === 'string' ? req.body.app_id.trim() : '';
    const appKey = typeof req.body?.app_key === 'string' ? req.body.app_key.trim() : '';
    let redirectUri = typeof req.body?.redirect_uri === 'string' ? req.body.redirect_uri.trim() : '';

    if (!appId || !appKey) {
      throw new ApiError('VALIDATION_ERROR', 'App ID 和 App Key 都要填', {
        userHint: '请填入赛事发放的 App ID 与 App Key 再保存',
      });
    }

    // 回调地址留空 → 用当前请求的 origin 自动补全本站回调
    if (!redirectUri) {
      const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
      const host = req.headers['x-forwarded-host'] || req.headers.host || '';
      if (host) redirectUri = `${proto}://${host}/api/auth/callback`;
    }

    const flags = setOAuthConfig({ appId, appKey, redirectUri });
    res.json({
      data: {
        ...flags,
        redirect_uri: redirectUri,   // 回调地址不是密钥，回显出来让用户核对是否与登记值一致
        notice: flags.configured
          ? '登录已开放，现在可以走知乎授权登录了。'
          : '还差回调地址配置。',
      },
      meta: meta('none'),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/auth/secret —— 运行期填入 Access Secret（浮窗「接入密钥」）。
 *
 * 硬规矩（见官方规则文档「知乎S3」）：
 *   - 密钥只走 POST body，**不落盘、不写日志、不进响应**；
 *   - 响应只回 `configured` 布尔，绝不回传明文或掩码；
 *   - 空密钥 → VALIDATION_ERROR；
 *   - 写入进程内存后立即生效（client.js 每次请求读 config.accessSecret）。
 *
 * ⚠️ **D88：交付版整个接口关闭**（`config.allowRuntimeCredentialConfig === false`）。
 *    这个接口**没有任何鉴权** —— 公网上任何访客都能把服务器内存里的知乎密钥换掉
 *    （换掉 = 全站读知乎数据立刻 401；换成他自己的 = 你的 Access Secret 被顶掉，
 *    而且只写内存不落盘，**没有痕迹可查**）。交付版不开放这个口子。
 */
authRouter.post('/api/auth/secret', (req, res, next) => {
  try {
    if (!config.allowRuntimeCredentialConfig) {
      throw new ApiError('VALIDATION_ERROR', '本期不开放运行期改密钥', {
        userHint: '这个演示版的密钥在部署时就已经接好了，不用在这里填',
        httpStatus: 403,
      });
    }
    const raw = req.body?.access_secret;
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!value) {
      throw new ApiError('VALIDATION_ERROR', '密钥不能为空', {
        userHint: '请先填入 Access Secret 再提交',
      });
    }
    const configured = setAccessSecret(value);
    res.json({
      data: {
        configured,
        notice: '知乎密钥已接入，现在可以读真实数据了。',
      },
      meta: meta('none'),
    });
  } catch (err) {
    next(err);
  }
});
