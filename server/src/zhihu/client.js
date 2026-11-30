/**
 * 知乎开放平台 HTTP 调用层（D15：后端直连 HTTP，不用官方 MCP）。
 *
 * 实测要点（2026-11-17）：
 *   - 鉴权头：`Authorization: Bearer <Access Secret>` + `X-Request-Timestamp`（Unix 秒）
 *   - 统一信封 `{ Code, Message, Data }`
 *   - `Code=0` 成功 / `10001` 参数缺失 / `30001` **秒级限流**（要退避重试）
 *   - `ContentType` 对 contents 接口是**必填**，不传直接 10001
 *   - `FavlistUrlToken` 对 favlist_contents 接口是**必填**
 *
 * 这一层负责把上面这些脏细节**抹平**，不让它们透到前端。
 */

import { config } from '../config.js';
import { authContext } from '../lib/auth-session.js';
import { ApiError } from '../lib/errors.js';

const MAX_ATTEMPTS = 4;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function buildHeaders() {
  const headers = {
    Authorization: `Bearer ${config.accessSecret}`,
    'X-Request-Timestamp': `${Math.floor(Date.now() / 1000)}`,
    'Content-Type': 'application/json',
  };
  // OAuth 身份：**优先用当前登录会话里的 token**（每个登录用户读自己的数据）；
  // 没有会话时才退回开发期的全局 token（config.oauthToken）。
  // ⚠️ 官方要求：Token 过期或鉴权失败时**停止读取**，不静默切回 Access Secret 所属账号。
  const oauthToken = currentOAuthToken();
  if (oauthToken) headers['X-OAuth-Token'] = oauthToken;
  return headers;
}

/** 当前请求该用的 OAuth token（会话优先，其次全局）。 */
function currentOAuthToken() {
  return authContext.getStore()?.accessToken || config.oauthToken || '';
}

/** 有没有任何可用的知乎凭据。 */
function hasCredential() {
  return Boolean(config.accessSecret || currentOAuthToken());
}

/**
 * 调一次上游，返回 Data。
 * @param {string} path 以 / 开头的路径
 * @param {object} query
 */
/**
 * 把上游错误体里的 `ret_msg`（base64）解开成可读文本。
 *
 * ⚠️ 上游的 `ret_msg` 是 base64：解开是 "Waiting task timed out after 3 seconds"。
 *    解不开就留原文（别把原文丢掉——那也是唯一的信息）。
 */
function decodeRetMsg(retMsg) {
  const raw = String(retMsg);
  try {
    const decoded = Buffer.from(raw, 'base64').toString('utf8');
    if (decoded && /^[\x20-\x7E\u4E00-\u9FA5\s]+$/.test(decoded)) return decoded;
  } catch { /* 解不开就留原文 */ }
  return raw;
}

/**
 * 认出「上游用 HTTP 200 回了错误体」的情况（2026-11-30 正式域名实测）。
 *
 * ⚠️ 直答上游有两种失败表示：
 *   ① HTTP 433 + 错误体  —— 老的一种（`!res.ok` 分支处理）
 *   ② **HTTP 200 + 错误体** —— 出口慢时最常见的一种，body 长这样：
 *      `{"ret_code":200401,"ret_msg":"<base64>","duration_in_ms":3000,"mem_usage_in_bytes":…}`
 *      它**没有 `choices` 字段**，不是 OpenAI 兼容响应 → 绝不能当成成功结果返回。
 *
 * @returns {object|null} 归一化后的 upstream 信息；不是错误体就返回 null
 */
function detectUpstreamErrorBody(payload) {
  if (!payload || typeof payload !== 'object') return null;
  // 正常的 OpenAI 兼容响应：必须有 choices
  if (Array.isArray(payload.choices)) return null;
  // 直答上游的错误体：ret_code / ret_msg
  if (payload.ret_code == null && payload.ret_msg == null) return null;
  return {
    code: 200,
    ret_code: payload.ret_code ?? null,
    ret_msg: payload.ret_msg ? decodeRetMsg(payload.ret_msg) : '',
    duration_in_ms: payload.duration_in_ms ?? null,
  };
}

export async function callUpstream(path, query = {}, options = {}) {
  return callUpstreamJson(path, { method: 'GET', query, ...options });
}

/**
 * POST 版本（直答 `/v1/chat/completions` 用）。
 * ⚠️ 直答的响应**不是** `{Code, Message, Data}` 信封，而是 OpenAI 兼容的
 *    `{ choices: [{ message: { content } }] }`——所以这里**不拆信封**，原样返回 JSON。
 * @param {string} path
 * @param {object} body
 * @param {{timeoutMs?:number, maxAttempts?:number, retryOnTimeout?:boolean}} options
 */
export async function callUpstreamPost(path, body = {}, options = {}) {
  return callUpstreamJson(path, { method: 'POST', body, raw: true, ...options });
}

/**
 * @param {string} path
 * @param {object} opts
 * @param {number} opts.timeoutMs        单次请求超时（默认 10s；直答走 60s）
 * @param {number} opts.maxAttempts      最多试几次（默认 4）
 * @param {boolean} opts.retryOnTimeout  超时后要不要再试（**直答必须 false**，见下）
 */
async function callUpstreamJson(path, {
  method = 'GET',
  query = {},
  body = null,
  raw = false,
  timeoutMs = config.upstreamTimeoutMs,
  maxAttempts = MAX_ATTEMPTS,
  retryOnTimeout = true,
} = {}) {
  // ⚠️ **没有凭据就别白跑上游**（11-19 部署预检时加的）。
  //    部署到 AI Works 后如果密钥没注入对，接口本来会回 401，
  //    但那会显示成「知乎那边暂时不稳定」——**不准确**（真实原因是没凭据）。
  //    这里提前挡住，直接给准确的中文提示（官方检查第 7 条：提示必须是真话）。
  if (!hasCredential()) {
    throw new ApiError('ZHIHU_AUTH_INVALID', '没有可用的知乎凭据', {
      retryable: false,
      userHint: '知乎凭据没配好或已失效，这次读不到知乎上的数据。',
    });
  }

  const url = new URL(path, config.upstreamBase);
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }

  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch(url, {
        method,
        headers: buildHeaders(),
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (res.status === 401 || res.status === 403) {
        throw new ApiError('ZHIHU_AUTH_INVALID', `知乎接口返回 ${res.status}`, {
          upstream: { code: res.status, message: res.statusText },
        });
      }
      if (!res.ok) {
        // ⚠️ **必须读一次响应体**（2026-11-26 实测）：
        //    知乎直答的失败原因**写在 body 里**，不在 status 里 ——
        //      {"ret_code":200401,"ret_msg":"<base64>","duration_in_ms":3000}
        //      ret_msg 解开是 "Waiting task timed out after 3 seconds"
        //    只看 statusText 会把「上游等任务超时」变成一句没信息量的「HTTP 433」，
        //    后面就没法据此换模型重试了。
        const upstream = { code: res.status, message: res.statusText };
        try {
          const parsed = JSON.parse(await res.text());
          if (parsed?.ret_code != null) upstream.ret_code = parsed.ret_code;
          if (parsed?.ret_msg) {
            upstream.ret_msg = decodeRetMsg(parsed.ret_msg);
          }
        } catch { /* 读不到 body 就算了，不影响错误信封 */ }
        throw new ApiError('ZHIHU_UPSTREAM_ERROR', `知乎接口返回 HTTP ${res.status}`, {
          upstream,
          retryable: res.status >= 500,
        });
      }

      const payload = await res.json();

      // ⚠️⚠️ **上游会用「HTTP 200 + 错误体」表示失败**（2026-11-30 正式域名实测）：
      //    出口链路慢 → 上游「等待任务 3 秒」超时 → 它回的是 **HTTP 200**，
      //    body 是 `{"ret_code":200401,"ret_msg":"<base64>","duration_in_ms":3000,"mem_usage_in_bytes":…}`。
      //    ⚠️ **这个 body 不是 OpenAI 兼容响应**（没有 `choices`），只是一坨上游内部字段。
      //    原来这里无脑 `if (raw) return payload` → **错误体被当成成功结果透传给前端**，
      //    前端拿到的就是一堆看不懂的 `ret_code` / `mem_usage_in_bytes`（线上真实表现）。
      //    → 这里必须先认出「上游错误体」，把它变成一个正常的 ApiError，
      //      **冒泡到 services/advice.js**，由那里决定换模型 / 减材料重试。
      if (raw) {
        const upstreamErr = detectUpstreamErrorBody(payload);
        if (upstreamErr) {
          throw new ApiError('ZHIHU_UPSTREAM_ERROR', `知乎接口返回 HTTP ${res.status}（上游任务失败）`, {
            upstream: upstreamErr,
            // ⚠️ **不标记为不可重试**：这个错要能冒泡到 advice 层去降档重试。
            //    但 client 层**自己不再重试**（下面 catch 里对同一档位的重复调用不额外烧额度）——
            //    「换模型 / 减材料」是 advice 层按档位做的决定，每档只烧一次。
            retryable: false,
          });
        }
        return payload;
      }

      if (payload.Code === 0) return payload.Data;

      // 鉴权失败（实测 Code=20001 / "Authorization failed"）：
      // **不是**「知乎不稳定」，重试也没用 —— 直接给出准确提示，别让用户干等。
      if (payload.Code === 20001 || /authorization failed/i.test(payload.Message ?? '')) {
        throw new ApiError('ZHIHU_AUTH_INVALID', `知乎接口鉴权失败：${payload.Message}`, {
          upstream: { code: payload.Code, message: payload.Message },
          retryable: false,
          userHint: '知乎凭据没配好或已失效，这次读不到知乎上的数据。',
        });
      }

      // 秒级限流：退避后重试
      if (payload.Code === 30001) {
        lastError = new ApiError('ZHIHU_RATE_LIMITED', `知乎接口触发秒级限流：${payload.Message}`, {
          upstream: { code: payload.Code, message: payload.Message },
          retryAfterMs: config.retryBaseMs * attempt,
        });
        if (attempt === maxAttempts) break;
        await sleep(config.retryBaseMs * attempt + Math.floor(Math.random() * 300));
        continue;
      }

      // 额度耗尽（实测 **Code=30002 / "quota exceeded"**）：
      // **不是**「知乎不稳定」——重试到明天也没用，必须给准确提示。
      // ⚠️ 契约里早就定义了 `ZHIHU_QUOTA_EXHAUSTED`（contracts/api.json 的 x-error-codes），
      //    但**代码里从来没抛出过** → 额度耗尽时前端显示的是「知乎那边暂时不稳定，稍后重试」，
      //    那句话是**假的**（重试没用）。11-19 补上，让实现回到契约。
      if (payload.Code === 30002 || /quota exceeded/i.test(payload.Message ?? '')) {
        throw new ApiError('ZHIHU_QUOTA_EXHAUSTED', `知乎接口报额度用尽：${payload.Message}`, {
          upstream: { code: payload.Code, message: payload.Message },
          retryable: false,
        });
      }

      // 参数缺失：重试没有意义
      if (payload.Code === 10001) {
        throw new ApiError('ZHIHU_UPSTREAM_ERROR', `知乎接口报参数缺失：${payload.Message}`, {
          upstream: { code: payload.Code, message: payload.Message },
          retryable: false,
        });
      }

      throw new ApiError('ZHIHU_UPSTREAM_ERROR', `知乎接口返回异常：${payload.Message}`, {
        upstream: { code: payload.Code, message: payload.Message },
        retryable: true,
      });
    } catch (err) {
      if (err instanceof ApiError) {
        // 参数缺失 / 鉴权失败：直接抛，不重试
        if (err.code === 'ZHIHU_UPSTREAM_ERROR' && err.retryable === false) throw err;
        if (err.code === 'ZHIHU_AUTH_INVALID') throw err;
        lastError = err;
      } else if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        lastError = new ApiError('ZHIHU_TIMEOUT', `知乎接口超时（${timeoutMs}ms）`, {
          retryAfterMs: 3000,
        });
        // ⚠️ **超时不重试**（直答路径必须这样）：
        //   超时说明请求**很可能已经到达上游并被计费**了 —— 再试一次就是**白烧额度**。
        //   直答 100 次/天，是全项目最紧的一组，**宁可不重试也不浪费**。
        //   （搜索那种 5000/天 的，走默认的「超时可重试」，代价可以忽略。）
        if (!retryOnTimeout) break;
      } else {
        lastError = new ApiError('ZHIHU_UPSTREAM_ERROR', `调用知乎接口失败：${err?.message || err}`, {
          retryable: true,
        });
      }
      if (attempt === maxAttempts) break;
      await sleep(config.retryBaseMs * attempt);
    }
  }

  throw lastError || new ApiError('ZHIHU_UPSTREAM_ERROR', '调用知乎接口失败');
}
