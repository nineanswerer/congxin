# 交接：正式域名复测抓到两个真 bug（D81）+ 新交付包

- **时间**：2026-11-30 11:4x—13:0x
- **使用的 AI 平台**：MCode
- **分支 / commit**：`main`（本轮改动待提交）
- **本次目标**：用户 11-29 手动上传了新包并说「上传完成了，现在你检查一下」→ 在正式域名复测。

## 1. 一句话现状

**3D 在正式域名上全部正常**（D80 的 302 修复生效）；但 `/api/advice` 仍失败 —— **复测抓出两个真 bug**（都是「看着能跑、实际一直失效」的那类），已修、已验、已重新出包。

## 2. 正式域名复测结果（`https://pekropd3uupx.aiworks.site`）

### ✅ 3D 全绿

| 检查 | 结果 |
| --- | --- |
| `GET /web/` | 200 |
| `GET /web/3d/` | **200**，364,288 字节 |
| `GET /web/3d` | **302 → `/web/3d/`**（**无 302 自循环** → D80 修复线上生效） |
| `/web/vendor/three/three.module.min.js` | 200，670,681 字节 |
| `/web/vendor/three/addons/controls/OrbitControls.js` | 200，29,868 字节 |
| `/web/js/3d-bridge.js` | 200，28,026 字节 |
| `GET /api/tone` | 200，**12 句**，`mirror`/`fracture` 已删 |
| `GET /api/health` | 200，`upstream_mode: access_secret` |
| 工作台正文含「断层」/「认知版图」/`btn-tension`/`btn-terrain` | 全部 **false** |
| 3D 页含 `unpkg` / 含 `vendor/three` / 含死链 `cGo` | false / **true** / false |

### ❌ `/api/advice` 失败，且暴露了两个 bug

```
POST /api/advice → HTTP 433
{"ret_code":200401,"ret_msg":"SW52b2tpbmcgdGFzayB0aW1lZCBvdXQgYWZ0ZXIgMyBzZWNvbmRz","duration_in_ms":3000,"mem_usage_in_bytes":49102848}
```

**Bug 1：上游「HTTP 200 + 错误体」被当成功结果透传。**
证据：body 里有 `mem_usage_in_bytes`（我们的错误信封不会有这字段）、`ret_msg` 还是 base64 没解开（解码逻辑只对 `!res.ok` 生效）。
根因：`client.js` 的 `if (raw) return payload;` —— 上游这次用 **HTTP 200** 表示失败，`res.ok` 为 true → 走不到读 body 的那段 → 错误体直接漏给前端，**三档降档根本没机会触发**。
修法：新增 `detectUpstreamErrorBody()`，在 raw 分支**返回之前**先认出「没有 `choices` 但有 `ret_code`/`ret_msg`」的错误体 → 抛 `ApiError` 并带上解好 base64 的 `ret_msg` → 冒泡到 advice 层 → 降档触发。

**Bug 2：第 3 档的「精简材料」从来没生效。**
根因：`buildMaterial(candidates, tier)` 把 tier 整个当 options 传，但 tier 字段叫 `excerpt`、`buildMaterial` 读的是 `excerptLen` → **永远用默认 700 字**。
实测三档 prompt 长度完全一样（4948 / 4948 / 4948）→ 修完变成 4948 / 4948 / **1546**。
修法：显式映射 `buildMaterial(candidates, { limit: tier.limit, excerptLen: tier.excerpt })`。

## 3. 三档降档到底有没有用（各档真实耗时）

| 档位 | 模型 + 材料 | 耗时 |
| --- | --- | --- |
| ① | `zhida-thinking-1p5` + 6 条 × 700 字 | **6.9 秒** |
| ② | `zhida-fast-1p5` + 6 条 × 700 字 | **4.2 秒** |
| ③ | `zhida-fast-1p5` + 3 条 × 320 字 | **2.8 秒** |

上游等待窗口是 **3 秒** → 第 1、2 档在腾讯云出口上必然超时，**第 3 档（2.8 秒）有机会过**。
→ 三档降档**不是摆设**（前提是 Bug 1 修好让它能触发）。

## 4. 验证脚本（都是本轮新写的）

| 脚本 | 验什么 | 结果 |
| --- | --- | --- |
| `.ctx/verify-200-error-body.mjs` | 用**线上真实抓到的 body** 复刻判定逻辑 | ✓ 错误体被认出（ret_code 200401 + 解出 "Invoking task timed out after 3 seconds"）；✓ 正常 OpenAI 响应不误判；✓ 其他形状不误判 |
| `.ctx/verify-degrade-tiers.mjs` | 伪造上游响应，验降档链路 | ✓ ① 认成错误 ② 三档都调了（thinking 4948 → fast 4948 → fast 精简 **1546**）③ 三档全失败如实抛错 |
| `.ctx/verify-pkg-d81.mjs` | **直接测交付副本里的代码**（不是仓库） | ✓ 交付副本里两个修复都生效 |

⚠️ **本地网络正常时上游不触发排队超时** → 不能靠「加延迟」复现（那是上游**服务器内部**的队列等待）。
→ 验证方式只能是**伪造上游响应**，这也是 `.ctx/verify-degrade-tiers.mjs` 的做法。

## 5. 新交付包

```
C:\Users\steam\Desktop\congxin.zip
3,462,090 字节 / 92 条目
SHA-256 7bfb5fb74073a5255506299be80faedd5dc330323c5ac55113fa39a32173a0d6
```

**旧包 `fa1028c1…` 作废**（含 Bug 1 与 Bug 2）。

**交付副本真机冒烟**（9433 端口，真起进程、真调上游）：

| 检查 | 结果 |
| --- | --- |
| `GET /api/health` | 200 |
| `GET /api/tone` | 200，12 句 |
| `GET /web/3d` | 302 → `/web/3d/` |
| `GET /web/3d/` | 200 |
| **`POST /api/advice`** | **200 / 11.4 秒** → `partially_applicable` + **5 步方案**（每步带依据编号）+ **4 条真实出处**（含 `zhihu.com/question/…/answer/…` 与 `zhuanlan.zhihu.com/p/…`） |
| 浏览器：3D 入口 → 场景就绪 → three 本地加载 | ✅ console errors 0 |
| 浏览器：哑按钮 / 空容器 / 页面字样 | 全部 `false` / `[]` |
| 官方 helper 七步 | 全绿（`validate_deploy_output` passed、92 条目、执行位 0755 复检通过） |
| 契约自检 | PASS 14 / WARN 0 / FAIL 0 |
| build-check（交付副本） | PASS 11 / WARN 1 / FAIL 0 |

## 6. 本轮改动清单

| 文件 | 改了什么 |
| --- | --- |
| `server/src/zhihu/client.js` | 新增 `decodeRetMsg()` / `detectUpstreamErrorBody()`；raw 分支返回前先判错误体；433 分支改用共用解码函数 |
| `server/src/services/advice.js` | `buildUserText()` 显式映射 `{limit, excerptLen}`（修精简档失效） |
| `web/index.html` | 注释里「功能都在『照镜子』面板里」→「现在统一在『问它』面板里」 |
| `docs/decisions.md` | **D81** |
| `docs/handoffs/2026-11-30-1150-d81-200-error-body-and-compact-tier.md` | 本文件 |

## 7. 风险（不藏）

- **这个包还没上传** —— 正式域名现在跑的还是**有 Bug 1 的版本**，`/api/advice` 依旧是 433 + 垃圾 body。**必须重新上传才生效。**
- **降档不是万能的**：三档全失败时仍会失败（前端显示「知乎那边暂时不稳定，稍后重试」——**这是真话**）。
- **三档全失败最多烧 3 次直答额度**（100 次/天那组）。演示时**同一个问题 5 分钟内重复问走缓存**，不烧额度。
- `thinkingTimedOut` 是**进程级变量**：AI Works 多实例时该优化会失效（少一个优化，不致错）。
- **正式域名配额归属仍未取证**：对所有访问者开放 → 访问者可能烧我们的知乎额度。

## 8. 下一步（按优先级）

1. **用户手动上传新包** `C:\Users\steam\Desktop\congxin.zip`（SHA `7bfb5fb7…`）→ 传完复测 `POST /api/advice`（期望 200 + 步骤带依据编号 + 真实出处）与 `/web/3d/`。
2. **AI Works 项目简介**：草稿在计划书 §附，**等用户拍板后才改平台**。
3. **12-05 通道开闸**（窗口到 12-07 02:00）：创建项目 → 选赛道 8 → 填信息 → 填体验链接 → 挂计划书 → 挂 GitHub 链接 → 提交。
4. 12-05 后取 OAuth 凭证 + 官方要求的有效测试账号。
5. 补发队友额度纠正（未实名搜索 10 次/天、**直答 2 次/天**）。
6. 赛后删除并轮换部署专用密钥 `C:\Users\steam\.zhihu-cli\access_secret.deploy`。
