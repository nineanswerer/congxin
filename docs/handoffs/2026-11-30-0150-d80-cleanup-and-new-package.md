# 交接：认知地图残留清理完毕 + 3D 与新版打通 + 新交付包（旧的含 302 自循环 bug，作废）

- **时间**：2026-11-29 19:5x（跨到 11-30 凌晨 01:4x）
- **使用的 AI 平台**：MCode
- **分支 / commit**：`main`（本轮改动待提交）
- **本次目标**：用户 11-29 两问 —— ①「新版怎么和 3D 没有任何关系呢？」②「这个 3D 不是认知地图的部分，请将项目中关于『认知地图』有关的字段删除」。

## 1. 一句话现状

**认知地图 / 断层的残留字段已全部清理干净**（台词 14 → 12 句，哑按钮与空容器已删）；**3D 房间已与工作台打通**（首屏入口「进它的 3D 房间」）；**新交付包已出，官方七步全绿、端到端实跑全绿**。

## 2. ⚠️ 最要紧的一条：桌面上的旧包作废

| | 旧包 | 新包 |
| --- | --- | --- |
| 路径 | `C:\Users\steam\Desktop\congxin.zip` | `C:\Users\steam\Desktop\congxin.zip`（**已被覆盖**） |
| SHA-256 | `0f823300…`（**作废**） | **`fa1028c1d496e474f2a8e7cc85d3bda50cc9c85af7ebe8045783f9c625879222`** |
| 大小 | 3,460,633 | **3,460,784** |
| 条目 | 92 | 92 |
| 致命问题 | **`/web/3d/` 302 自循环 → 3D 页根本打不开** | 已修（见 §4） |

**旧包为什么坏**：`app.get('/web/3d', …)` 与 `app.get('/web/3d/', handler)` 并列，而 **Express 默认不是严格路由** → 带斜杠的 `/web/3d/` 也被匹配到重定向规则 → 重定向到自己 → 浏览器最后落在 `/`。

**新包已验证**：`/web/3d` → **302 → `/web/3d/`** → **200**（交付副本真起进程实测，**无自循环**）。

## 3. 清理了什么（用户四项拍板）

| # | 范围 | 拍板 | 结果 |
| --- | --- | --- | --- |
| 1 | 台词目录 | 一起删（覆盖 D68） | **14 → 12 句**，删 `mirror`「照镜子」+ `fracture`「断层断言」 |
| 2 | 队友文件的哑按钮 / 空 div / 旧 tab 标题 | 删，先看清单 | 清单已列 → 用户勾「照清单全删」→ 已执行 |
| 3 | 契约里的「已作废」记录 | **留** | `voided_endpoints` / `revoked_mirror_step` / `revoked_terrain_form` 全保留（对评审是加分） |
| 4 | 演示视频 | 不重录 | 如实说明差异（镜 3 会拍到那两颗已删的哑按钮） |

**队友文件改动明细**（`web/index.html` 归 5zdz5，**用户已过目并点头**）：

- `web/index.html:239` `#btn-tension`「看一次断层」→ 删
- `web/index.html:240` `#btn-terrain`「看认知版图」→ 删
- `web/index.html:247` tab 标题「照镜子 · 认知闭环」→「**问它**」
- `web/index.html:252` `#panel-mirror` 的 `aria-label`「照镜子结果」→「问它结果」
- `web/index.html:253` 四个空容器 `#mirror-quiz` / `#mirror-fracture` / `#mirror-situation` / `#mirror-terrain` → 删
- `web/css/app.css` → 删 `.fracture` / `.fracture .label` / 整段「三层地形」样式（`.iris-panel` `.terrain-wrap` `.terrain` `.terrain.is-zoom` `.layer` 及 4 个 `[data-layer]` 变体 `.layer-overlay` `.layer svg` `.layer .lname` `.layer .lblock` `.layer .lsub` `.terrain-hint` `.fracture-line` `@keyframes pulse`）+ 两处媒体查询里的 `.terrain-wrap`

**已核实**（不是猜）：这些 CSS 类在当前页面**无人引用**（`web/assets-kit/` 不加载 `app.css`，它那套同名 `.layer` 是独立的）；app.css 的 `@keyframes pulse` 只被同段 `.fracture-line` 用，3D 页的 `pulse` 是**自己文件内**的独立定义。

**`#panel-mirror` / `data-tab="mirror"` 保留不改名**（用户明确选「不改 id」）：是「问它」面板的宿主，契约 `index_ids` 继续冻结。**源码里还带「mirror」字样是拍板结果，不是漏删。**

## 4. 3D 与新版怎么打通的

1. **工作台首屏入口**：`web/js/app.js` 的 `initRoomEntry()` 在 `.ch__actions` 注入 `<a id="btn-3d-room" href="/web/3d/">进它的 3D 房间</a>`。**新增界面元素一律在 `web/js/` 建 DOM，不改队友 `index.html`**（D65）；新 id 登记进 `ui-contract.json` 的 `js_owned_ids`。
2. **`/web/3d/` 路由重写**：`server/src/lib/web-static.js` 改成**单条**路由 + `req.originalUrl` 判尾斜杠。**尾斜杠必须留**：3D 页 importmap 用 `../vendor/three/…` 相对解析。
3. **删 3D 页死链按钮**「进去看看 →」（跳 `item-<id>.html`，仓库里**不存在** → 正式环境必 404）。
4. **`scripts/make-delivery.js` 证据行同步**：官方校验要求 `Line + Text` 与源码**逐字一致**，已改成 `app.get('/web/3d', (req, res) => {`（**不同步就出不了包**）。

## 5. 顺手修的两个真 bug（build-check 的）

`node scripts/build-check.js` 一度 **FAIL 2**，两处都是**脚本过时**，不是代码坏：

- **台词下限写死 14** → 改成与 `scripts/check-contract.ps1` 第 13 项同一口径（**≥10 key + 每个语气必须给全部台词**），不再写死具体数字（D80 台词减到 12 后立刻炸）。
- **静态挂载检测用单行 `includes("app.use('/assets'")`** → 实际代码是多行写法 `app.use(\n  '/assets',` → **误报「静态挂载缺 /web/ 或 /assets/」**。改成正则忽略空白。

修完回到 **PASS 11 / WARN 1 / FAIL 0**。

## 6. 实测（全绿，本地真跑，不是查文件）

**契约自检**：`PASS 14 / WARN 0 / FAIL 0`（台词项显示「2 个语气 / 12 句台词」）。
**编码自检**：16 个文件全过（BOM=N / U+FFFD=0 / CRLF=0）。

**仓库版（9123 端口）**：

- `.ctx/verify-room-entry.mjs` → 台词 12 key 无 `mirror`/`fracture`；入口 `{"text":"进它的 3D 房间","href":"/web/3d/","visible":true}`；**点进去落在 `/web/3d/`**；3D 场景就绪；three 从 `/web/vendor/three/` 本地加载；`cGo` 已不在；**console errors 0**。
- `.ctx/verify-ask-panel.mjs`（本轮新写）→ 哑按钮 `false`、空容器 `false`、**页面正文里「断层」「认知版图」「认知闭环」「认知地图」四个词一个都不出现**、tab 标题「问它」、「问它」面板正常渲染、**console errors 0**。

**交付包版（9433 端口，真起进程）**：

| 检查 | 结果 |
| --- | --- |
| `GET /api/health` | 200，`upstream_mode: access_secret` |
| `GET /api/tone` | 200，**12 句**，无 `mirror`/`fracture` |
| `GET /web/` | 200 |
| `GET /web/3d` | **302 → `/web/3d/`**（无自循环） |
| `GET /web/3d/` | **200**，333,197 字节 |
| 浏览器：3D 入口 → 场景就绪 → three 本地加载 | ✅ **console errors 0** |
| 浏览器：哑按钮 / 空容器 / 页面字样 | 全部 `false` / `[]` |
| **`POST /api/advice`** | **200**（433 修复生效）→ `applicable` + **5 步方案** + **4 条真实出处**，首个出处含真实 `zhihu.com/question/…/answer/…` |

**官方 helper 七步**：`npm ci`（68 包）→ `build-check` PASS 11 → `inspect_node_project` exit 0 → `write_backend_runtime` → `write_deploy_descriptors` → **`validate_deploy_output`「deployment input validation passed」exit 0** → `settle_agent` → `create_project_archive`（**92 条目**）→ `fix-zip-exec-bit.py`（`scf_bootstrap` 0644 → 0755，逐项复检通过）。

**最终包**：`C:\Users\steam\Desktop\congxin.zip`（工作区副本 `.ctx\congxin.zip`）
**3,460,784 字节 / 92 条目 / SHA-256 `fa1028c1d496e474f2a8e7cc85d3bda50cc9c85af7ebe8045783f9c625879222`**

## 7. 文档也改了

| 文件 | 改了什么 |
| --- | --- |
| `docs/产品说明计划书.md` | v1.1：新增 **§5.8「3D 房间」**（真实接线 + 写明「不是认知地图的 3D 推镜」），原 §5.8 部署包顺延 §5.9；§5.5 取舍表加 3D 场景行；台词数 14 → 12（两处）；演示视频条目按 D80 改口径并**如实说明哑按钮差异**；§附 AI Works 简介草稿加「它还住在一间屋子里」一段 |
| `docs/decisions.md` | **D80**（背景 / 四项拍板 / 队友文件明细 / 3D 接线 / 实测 / 风险） |
| `docs/status.md` | D80 条目 |
| `docs/3D共存方案.md` | §4 规矩 2 的「14 句」→「12 句」 |
| `contracts/contract.json` | tone.rules 里「断层 label」去掉（断层已下线） |
| `contracts/ui-contract.json` | `purpose` / `rules` 说明改成「已删干净」；并写明 `panel-mirror` 保留不许改名 |
| `web/js/app.js` | `applyTone()` 的 `this.say('mirror', …)` → `sayText()`（**不能对不存在的 key 调 `say()`** —— 会触发 error 态，也避免前端自编台词造成第二真相源）；两处注释更新 |
| `web/js/onboarding.js` | 注释更新（钩子已删） |

## 8. 风险（不藏）

- **正式域名还是旧包**：AI Works 上传侧 `ApplyUpload` 仍 **401**（平台侧 OSS 签名故障，`precheck` 200 → `zos/api` 401，与 11-22 D52 同一故障）。→ **仍需用户在自己 Chrome / Edge 手动传这个新 ZIP**。线上现在：three 走 CDN、`/api/advice` 仍 433、3D 页无入口、**有那两颗哑按钮**。
- **演示视频与线上有差异**：镜 3 会拍到已删的哑按钮（用户拍板不重录，如实说明）。
- **`panel-mirror` 这个 id 在源码里还带「mirror」字样**：用户拍板保留的宿主 id，契约已写明。
- **书架归类上限**：后端每类最多点名 5 条，条目多的类页面只列 5 条并如实写「这一类共 N 条」。彻底解决要给后端 items 补 `category` 字段（**要动契约，等排期**）。

## 9. 下一步（按优先级）

1. **用户手动上传新包**（`C:\Users\steam\Desktop\congxin.zip`，SHA `fa1028c1…`）→ 传完在正式域名复测：`POST /api/advice`（期望 200）+ `/web/3d/` 端到端 + three 本地加载 + 429 自愈 + 额度消耗。
2. **AI Works 项目简介**：草稿已写进计划书 §附，**等用户拍板后才改平台**。
3. **12-05 通道开闸**（窗口到 12-07 02:00）：创建项目 → 选赛道 8 → 填信息 → 填体验链接 `https://pekropd3uupx.aiworks.site` → 挂 `docs/产品说明计划书.md` → 挂 GitHub 链接 → 提交。
4. 12-05 后取 OAuth 凭证（App ID / App Key）+ 官方要求的有效测试账号。
5. 补发队友额度纠正（未实名搜索 10 次/天、**直答 2 次/天**）。
6. 赛后删除并轮换部署专用密钥 `C:\Users\steam\.zhihu-cli\access_secret.deploy`。
7. 待用户拍板的零碎：README 认知地形截图删不删 · 书架 `category` 字段排期 · 「加大模型」排期 · SEO 意图表述 · 时长口径与配音方式。
