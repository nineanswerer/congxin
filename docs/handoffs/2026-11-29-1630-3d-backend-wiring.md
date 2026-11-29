# 交接：3D 场景接上后端真实接口（立镜/书架/信箱/冰箱/记忆墙）

- **时间**：2026-11-29 16:3x
- **使用的 AI 平台**：MCode
- **分支 / commit**：`main` @ `4474ad0`（本轮改动待提交）
- **本次目标**：队友的 3D 雏形做出来了，用户指示「把原来后端的功能与这些实物类的东西进行一个对接」。

## 1. 现在处于什么状态

3D 场景已经能读真实知乎数据了：立镜打 `POST /api/advice` 出方案与出处，书架打 `GET /api/behavior/favorites` 出 5 本真书，门外新造的信箱出日报（favorites + quota + profile 三源拼装），冰箱存每日待办，书房后墙是蓝/红贴纸。**五件都实跑验证过，console error 0，契约自检 PASS 14 / WARN 0 / FAIL 0。**
但**正式域名上镜子仍然是坏的** —— D77 的 433 修复只改了本地代码、没部署，部署要用户点名授权。3D 页面本身是队友作品（Three.js 程序化单文件，5763 行），我们只加了信箱实体和四处接线。

## 2. 改了什么

| 文件 | 改了什么 | 为什么 |
| --- | --- | --- |
| `web/3d/index.html`（新） | 队友的 `apartment.html` 原样复制为入库基线；加了：动态 `import()` 加载对接层（含 5 次重试）、`BACKEND_ITEMS` 名单、`openCard()` 接线、门外铁皮信箱实体（书房 x=3.45）、`window.__congxinScene` 场景把手、贴纸位、藏掉墙上那层假便签、回工作台按钮 | 场景里一处 `/api/` 都没有；对接要有入口 |
| `web/js/3d-bridge.js`（新） | 对接层：立镜→advice、书架→favorites、信箱→三源、冰箱→localStorage 待办、记忆墙→蓝/红贴纸；额度闸门按 `api_id` 分组判（直答组 `zhida_openai` / `user_data`）；**不引 three**（贴纸的 THREE 从场景取） | 接口口径只留一份，场景只管长什么样 |
| `contracts/ui-contract.json` | `js_owned_ids` 加 `x3d-panel` / `x3d-title` / `x3d-body` | 契约自检第 14 项会扫 `web/js/*.js` 里未登记的 `#id` |
| `docs/decisions.md` | 加 **D78** | 决策要留依据 |
| `docs/status.md` | 加 D78 条目 | 进度同步 |
| `.ctx/verify-3d.mjs`、`.ctx/shot-3d.mjs`（新，gitignored） | 无头 Chrome 实跑脚本 | 复验用 |

## 3. 试过但没成的（**最重要，别省**）

- **尝试**：把队友的 `apartment.html` 直接当交付包的一部分。
  **结果**：它的 three.js 走 unpkg importmap，D56 白名单与 `checkRuntimeRefs()` 都没过这一关。
  **结论**：**本轮不出包**（用户 2026-11-23 明确要求不要主动产出交付包）。出包前必须决定：three.js 内联进单文件，还是 3D 页不进包。
- **尝试**：让对接层 `import * as THREE from 'three'`。
  **结果**：对接层要等 unpkg 才加载完，**深链 `?focus=mailbox` 在 900ms 时打开的仍是场景自己的卡片**（对接层还没就绪，`CONGXIN.open()` 返回 false）。
  **结论**：对接层不引 three（THREE 从 `window.__congxinScene.THREE` 取），并且接后端的五件物件**等 `CONGXIN_READY` 再开面板**。
- **尝试**：按队友原方案让「放松办法」再发一次 `/api/advice`。
  **结果**：会把缓解建议混进 verdict 语义，还**再烧一次最紧的直答额度**。
  **结论**：知乎栏从**同一份响应**里取（标「来自知乎」），场景栏标「本机」，**镜子全程只烧 1 次直答**。
- **尝试**：前端自带一份 taxonomy 类目表。
  **结果**：正是 `contracts/taxonomy.json` note 里警告的「两份口径会漂」。
  **结论**：书脊名直接用接口 `category_distribution[].category`。
- **尝试**：让前端按 `distribution()` 的 evidence 把收藏分进各本书。
  **结果**：evidence **每类最多 5 条**，超过就分不全。
  **结论**：书页如实写「这一类共 N 条，这里列出 M 条」。要彻底解决得让后端在 items 里补 `category` 字段（**要动契约，等排期**）。
- **尝试**：本机起服务用 9000 端口。
  **结果**：`EACCES: permission denied 0.0.0.0:9000`（端口被占/被系统保留）。
  **结论**：改用 `PORT=9123`（`$env:PORT='9123'`）能起。

## 4. 下一个 AI 接手前必须知道的事

- **必须先跑**：`powershell -ExecutionPolicy Bypass -File scripts/check-contract.ps1`（应 PASS 14 / WARN 0 / FAIL 0）。
- **本地起服务**：`Set-Location server; $env:PORT='9123'; $env:ZHIHU_ACCESS_SECRET_FILE='C:/Users/steam/.zhihu-cli/access_secret'; node src/index.js`。密钥**只传文件路径，绝不打印值**。
- **复验命令**：`node .ctx\verify-3d.mjs http://127.0.0.1:9123`（会真调一次 `/api/advice`，**烧 1 次直答**；同一问题 5 分钟内走缓存不重复烧）。
- **端口 9000 在这台机器上绑不上**，用 9123。
- **目录所有权**：队友 `5zdz5` = `web/index.html`、`web/css/`、`web/assets/`、`assets/`、`docs/adr/`；我们 = `web/js/`、`server/`、`contracts/`、`scripts/`、`docs/decisions.md`、`docs/status.md`。**`web/3d/` 是我们新开的目录**（队友那版的副本）。
- **编码**：`.md`/`.json`/`.js` UTF-8 **无 BOM**、纯 LF；改完跑 `node .ctx\check-encoding.mjs <files...>`。
- **提交**：标题 ≤50 字符 + `Context:`/`Tried:`/`Verify:` 三行 trailer；`.ctx/current.md` 的 `Context:` 只能转录用户原话；禁 `git add -A`；push 用 `git -c http.version=HTTP/1.1 -c http.lowSpeedLimit=0 -c http.lowSpeedTime=600 push origin main`。
- **额度**：本轮实测烧了 1 次直答 + 1 次知乎搜索；直答组剩 99/100。**别为试效果反复调 `/api/advice`**。
- `docs/3D方案评审.md` 里第 8 条「distribution 会连 count=0 的桶一起返回」**是错的** —— 实测 `classify.js:145` 直接跳过 0 桶，本机返回 5 类（不是 7）。

## 5. 下一步（按优先级）

1. **正式域名部署 D77 的 433 修复**（**要用户点名授权**）—— 不部署，3D 的镜子在公网上就是坏的。
2. **决定交付包怎么处理 three.js / 3D 页**（D56 白名单 + `checkRuntimeRefs()`）。
3. **让工作台能进 3D 页**（`web/index.html` 是队友的，走 PR；`web/js/app.js` 是我们的，可加入口）。
4. **后端补 `category` 字段**（让书架归类不再受 5 条上限限制）—— 要动契约，走 ADR。
5. 让队友把 3D 的假数据（`mockData()` 那套认知闭环）清干净，并把我们的四处接线合并进他的主版本。

## 6. 需要人拍板的事

- **服务端 433 修复的部署授权**（自 2026-11-26 起未答复）。
- **3D 页是否进交付包**，以及 three.js 怎么处理。
- **工作台要不要加 3D 入口**、入口放哪。
- **用量硬上限**：本线程无 goal → `update_goal` 设不了 `token_budget`；需要用户在 MCode 里给本线程建 goal（并给日限额数字），我立刻设成一半。
- 书架归类上限那件事：**改后端契约**还是**接受现状如实标注**。
