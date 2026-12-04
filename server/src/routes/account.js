/**
 * 「从心」本站账号路由（软件自带账号，与知乎 OAuth 独立）。
 *
 * 契约：
 *   POST /api/account/register  注册 → 发 cookie
 *   POST /api/account/login     登录 → 发 cookie
 *   POST /api/account/logout    登出 → 清 cookie
 *   GET  /api/account/me        当前用户（未登录返回 user:null，永远 200）
 *
 * 纪律：
 *   - 响应只含安全字段（username/nickname/created_at/logins），绝不回显密码/salt/hash。
 *   - 失败用统一错误信封 + user_hint，错误信息不给英文原始报错、不写「未知错误」。
 *   - 「本站登录」只代表本站身份，绝不因此伪造知乎数据——知乎连接状态仍由
 *     /api/auth/status 如实给出（没凭据就是没凭据）。
 */

import { Router } from 'express';
import { config } from '../config.js';
import { ApiError } from '../lib/errors.js';
import {
  register, login, logout, userByToken, readUserCookie,
  setUserCookie, clearUserCookie, isMemoryOnly,
} from '../lib/local-accounts.js';

export const accountRouter = Router();

function meta(source) {
  return {
    source, fetched_at: Math.floor(Date.now() / 1000), cached: false,
    cache_age_s: 0, pet_state: 'idle', quota: null, warnings: [],
  };
}

/** 降级提示：文件系统只读时如实告知账号只存本次进程。 */
function persistNotice(persisted) {
  return persisted
    ? ''
    : '当前部署不支持持久保存，账号只在本次服务运行期间有效，重启后需要重新注册。';
}

accountRouter.post('/api/account/register', (req, res, next) => {
  try {
    const { username, password, nickname } = req.body || {};
    let result;
    try {
      result = register(username, password, nickname);
    } catch (e) {
      if (e?.code === 'EXISTS') {
        throw new ApiError('VALIDATION_ERROR', '用户名已被占用', {
          userHint: '这个名字有人用了，换一个试试',
        });
      }
      if (e?.code === 'BAD_USERNAME') {
        throw new ApiError('VALIDATION_ERROR', '用户名格式不对', {
          userHint: '用户名要 2—24 字，只能用中文、字母、数字、下划线或横线',
        });
      }
      if (e?.code === 'BAD_PASSWORD') {
        throw new ApiError('VALIDATION_ERROR', '密码长度不对', {
          userHint: '密码要 6—128 字',
        });
      }
      throw e;
    }
    setUserCookie(res, result.token, config.cookieSecure);
    res.json({
      data: {
        user: result.user,
        notice: '账号建好了，你现在是「从心」的登录用户。' + persistNotice(result.persisted),
      },
      meta: meta('none'),
    });
  } catch (err) {
    next(err);
  }
});

accountRouter.post('/api/account/login', (req, res, next) => {
  try {
    const { username, password } = req.body || {};
    let result;
    try {
      result = login(username, password);
    } catch (e) {
      if (e?.code === 'BAD_CREDENTIALS') {
        throw new ApiError('VALIDATION_ERROR', '用户名或密码不对', {
          userHint: '名字或密码不对，再试一次',
        });
      }
      throw e;
    }
    setUserCookie(res, result.token, config.cookieSecure);
    res.json({
      data: {
        user: result.user,
        notice: '欢迎回来。' + persistNotice(result.persisted),
      },
      meta: meta('none'),
    });
  } catch (err) {
    next(err);
  }
});

accountRouter.post('/api/account/logout', (req, res) => {
  logout(readUserCookie(req));
  clearUserCookie(res, config.cookieSecure);
  res.json({
    data: { user: null, notice: '已退出本站账号。知乎连接状态不受影响。' },
    meta: meta('none'),
  });
});

accountRouter.get('/api/account/me', (req, res) => {
  const user = userByToken(readUserCookie(req));
  res.json({
    data: {
      logged_in: Boolean(user),
      user,
      memory_only: isMemoryOnly(),   // 只读降级时前端可提示「重启需重新注册」
    },
    meta: meta('none'),
  });
});
