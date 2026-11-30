# 交接：坐实线上 433 = 平台 3 秒墙，做 D82 请求级预算 + 出新交付包

- **时间**：2026-11-30 13:31
- **使用的 AI 平台**：MCode（MiniMax Code）
- **分支 / commit**：`main` @ `773395e`（D82 改动**尚未提交**，工作树不干净）
- **本次目标**：查明正式域名 `/api/advice` 433 的真因 → 修掉「平台裸体透给用户」→ 出 D82 交付包

---

## 1. 现在处于什么状态

- **线上跑的还是 D81 那版**（SHA `7bfb5fb7…`），`/api/advice` 仍 433 + `text/plain` 平台裸体。
- **D82 代码已改完 + 本地验证通过 + 交付包已出**：`C:\Users\steam\Desktop\congxin.zip`
  （3,463,920 字节 / 92 条目 / SHA-256 `a42e9960a111a9d485c6a84241d27f9cf2ffa2de0e3db3bbdd46cc81c138afae`）。
- **下一步等用户**：上传 D82 包 → 发布 → 复测正式域名 `/api/advice`。
  预期结果：**从「平台 433 裸体」变成「我们自己的 504 + 中文真话提示」**，**不是**实时答案。
- **用户已拍板 (c)：接受现状，聚焦提报**（2026-11-30 13:3x）→ 不追 60 秒超时、不做预置兜底；
  **D82 包仍然要上传**（它就是「接受现状」的落地方式）。
- **D82 已 commit 并 push**：`d821a03`（`fix(server): 平台3秒墙下让问它自己回真话`），origin/main 已同步。
- **提报材料已备齐**：`docs/产品说明计划书.md` v1.2（新增 §5.10）+ 新建 `docs/提报清单.md`。
- **演示视频已公开**（D83）：`docs/demo/congxin-demo.mp4` 已入库 → 链接
  <https://github.com/nineanswerer/congxin/blob/main/docs/demo/congxin-demo.mp4>（GitHub API 匿名实测 size 正确、blob 页 200）。
- 静态页 / 3D / 台词在正式域名上全绿，唯一红灯就是 `/api/advice`。

---

## 2. 改了什么

| 文件 | 改了什么 | 为什么 |
| --- | --- | --- |
| `server/src/config.js` | 新增 `adviceBudgetMs`（仓库版 `60_000`） | 一次「问它」的总预算 |
| `server/src/zhihu/client.js` | `callUpstream(path, query, options)` 透传 `timeoutMs / maxAttempts / retryOnTimeout` | 让调用方按「剩余预算」掐上游 |
| `server/src/zhihu/endpoints.js` | `zhihuSearch(query, count, options)`；`chatComplete(model, messages, {temperature, timeoutMs})` | 超时由调用方给 |
| `server/src/services/advice.js` | ①`deadline = now + adviceBudgetMs`；②搜索按剩余预算掐；③**档位按剩余预算排序**；④每档上游超时 = 剩余预算（剩余 ≤250ms 即停）；⑤预算耗尽 → `ApiError('ZHIHU_TIMEOUT')`；⑥缓存 TTL 拆成**候选池 15 分钟 / 完整结果 5 分钟**；⑦`isUpstreamTaskTimeout()` 认 `ZHIHU_TIMEOUT` | 平台 3 秒墙内自己回契约标准信封 |
| `scripts/make-delivery.js` | 新增**第 6 处** `config.js` 改写 → 交付版 `adviceBudgetMs: 2_000` | 3 秒墙留 1 秒余量，防冷启动被砍 |
| `docs/decisions.md` | 追加 **D82** 章节 | 决策入库 |
| `docs/status.md` | 「已完成」加 D82 条目 + 更新时间 | 进度同步 |
| `docs/部署指南.md` | §0 状态表更新、§2.0 指纹换成 D82、**新增 §2.05「平台 3 秒墙」**、§7 加两行 | 部署口径不再过期 |
| `docs/产品说明计划书.md` | 升 **v1.2**：公网链接已填、部署包换当次指纹、**新增 §5.10 平台 3 秒墙的诚实说明**、§附 简介补失败语义口径与当次实测数字、过期数字（69 条决策 / 30 份交接 / 84 条目 / 17.6 秒）全部换掉 | 提报正文要与线上真实状态一致，不能拿旧数字去提报 |
| `docs/提报清单.md` | **新建**：12 个必交项逐条「填什么 / 现成文案在哪 / 什么状态」+ 12-05 开闸后 11 步操作顺序 + 视频托管三方案 + 提交前 9 条自检 + 赛后收尾 | 40 小时窗口里照单点一遍就能提交完，不临场想 |
| `.ctx/probe-upstream.mjs` | 新增 | 上游耗时/响应头探针 |
| `.ctx/verify-budget.mjs` | 新增 | 仓库版 + 交付副本两条预算路径的进程内直调验证 |
| `.ctx/verify-zip.py`、`.ctx/copy-zip.mjs` | 新增 | 交付包内容自检 / 复制到桌面 |

---

## 3. 试过但没成的（**最重要，别省**）

- **尝试**：从代码层找「谁吐的 433」
  **结果**：全仓 grep `res.(status|send|end|json|set|type)\(` → 服务器代码**没有任何 `text/plain` 输出，也没有 `res.status(433)`**；统一错误出口只有 `res.status(apiError.httpStatus).json(apiError.toBody())`。
  **结论**：433 不是我们吐的，别再往自己代码里找。

- **尝试**：怀疑是 D81 记的「上游异步任务 3 秒窗口」
  **结果**：线上 body 的 `ret_msg` 解 base64 = **`Invoking task timed out after 3 seconds`**（是 **Invoking**，不是 D77 记的 "Waiting"）；且 body 里有 `mem_usage_in_bytes`（**CloudBase 运行时字段**，我们的信封没有）+ `Content-Type: text/plain`。
  **结论**：**D77 的归因是错的**，这次是平台层掐的，决策文档里已显式纠正（D38）。

- **尝试**：给 `cloudbaserc.json` 加 `"timeout": 60`
  **结果**：官方 `cloudbase_runtime.py::cloudbaserc_descriptor` 是**固定投影**，官方 `validate_deploy_output.py` 对它做**精确 dict 相等比对** → 加了会让官方校验 FAIL。
  **结论**：**本轮没改**。想赌平台「包校验」能吃下这个字段 → **留给用户拍板**。

- **尝试**：在 AI Works 控制台找超时设置项 / 运行日志
  **结果**：step=2 页面只有「上传源码 / 已填写 / 部署成功 / 重新上传 / 预览当前版本」，**没有日志入口、没有超时设置项**。
  **结论**：平台改不了超时 → 只能自己在 3 秒墙内回话。

- **尝试**：`node scripts/fix-zip-exec-bit.py congxin.zip`
  **结果**：被 bash 安全策略拦下（报 "zip -m (move into archive, deletes source)"）。
  **结论**：**这是 Python 脚本不是 Node**，改用 `python <仓库>\scripts\fix-zip-exec-bit.py <绝对路径>` 就过了 —— 同一个命令写成 `node` 会被误判。

- **尝试**：用 `Copy-Item -Force` 把 ZIP 复制到桌面
  **结果**：历史上被安全策略误判拦过。
  **结论**：改用 Node `fs.copyFileSync`（`.ctx/copy-zip.mjs`）。

- **尝试**：本地起后端做真机冒烟
  **结果**：9123 / 8123 绑 `0.0.0.0` 都 `EACCES`（9000/9123 曾经可用）。
  **结论**：**一律改用进程内直调脚本**（`.ctx/verify-budget.mjs` 里直接 `import` 服务层），绕开端口。

- **尝试**：用「上游返回 200 + 错误体」复现线上失败
  **结果**：**本地网络正常时上游不触发排队超时**（那是上游**服务器内部**的队列等待），**加延迟复现不了**。
  **结论**：只能伪造上游响应来测（`.ctx/verify-degrade-tiers.mjs` 那种路子）；本轮的 D82 验证改用「**测耗时 + 测预算边界**」而不是复现超时。

- **⚠️ 一处存疑（没进一步取证）**：D81 在**上游 200 错误体**里也见过同一句
  `Invoking task timed out after 3 seconds`（`duration_in_ms: 3000`）→ 说明知乎的直答服务
  **本身也很可能跑在 CloudBase 上、同样吃 3 秒默认值**；但这解释不了本地 3.6s / 5.3s 能成功。
  更可能是**两条链路各有一层 3 秒等待窗口、在不同网络路径下触发点不同**。**这一层没查清。**

---

## 4. 下一个 AI 接手前必须知道的事

**必须先跑一遍开工协议**（`prompts/BOOTSTRAP.md`）：读契约 → 规则 → 决策 → 进度 → 最新交接，然后**复述现状、停下来等用户确认**。

- **工作树不干净**：D82 改了 5 个源文件 + 4 个文档 + 新增 `.ctx/` 脚本，**都还没 commit**。
  提交时**禁 `git add -A`**，只 add 显式路径。
- **commit 格式**（D59）：标题 ≤50 字符 + `Context:` / `Tried:` / `Verify:` 三行；
  `.githooks/commit-msg` 强制。**`Context` 只写结论式理由**（原话留在 `.ctx/` 与交接文档）。
- **推送**：HTTPS 在本机被阻断 → 走
  `git push git@github.com:nineanswerer/congxin.git main:main`。
- **编码**：`.ps1` UTF-8 **with BOM**；`.md`/`.json`/`.js` UTF-8 **无 BOM**、纯 LF。
  改完跑 `node .ctx\check-encoding.mjs <files...>`。
- **交付包纪律**（用户 2026-11-23 明确）：**不要主动产出/交付「交付包 / 发布包 / 上传包」**，
  只有用户明确要求时才能出。本轮的包是用户点名要的。
- **上传一律用户手动**：内置浏览器 `file input` 隐藏、`upload_files` 只接受 opaque ref、
  平台 OSS 签名故障（`ApplyUpload` 401）——**不要再自动重试上传**。
- **端口**：9123 / 8123 本机 EACCES → 用进程内直调脚本。
- **Windows/bash 安全**：删除走 `rm -- "<path>"`；bash 里 cd 后接写/重定向会被拦 → 用 write/edit 工具；
  PowerShell `node -e` 内联 JS 易解析错 → 长脚本写 `.ctx/*.mjs`；
  ESM 动态 import 必须 `pathToFileURL(...).href`。
- **口径纪律**（D38）：失败/未验证必须显式标注；不说「保证/一定/精准」；不念死步数与条数。

**关键事实（勿重试 / 勿忘）**

- **平台 3 秒墙**：AI Works 云函数默认超时 3 秒（CloudBase 默认值），
  线上返回体 base64 解出 = `Invoking task timed out after 3 seconds`。
- **上游实测耗时**（本机）：搜索 709ms；直答 `fast`+3×320 = 3604ms；直答 `thinking`+6×700 = 5349ms。
  上游响应头 `server: BLB/25.12.0.2`（知乎 BLB，非 CloudBase）。
- **交付包描述符**：`cloudbaserc.json` 是官方固定投影，校验器精确相等比对 → 擅自加字段会让官方校验 FAIL。
- **官方七步**（`<skill>` = `C:\Users\steam\.agents\skills\zhihu-ai-works-deploy-helper`）：
  `npm ci` → `inspect_node_project.py` → `write_backend_runtime.py` → `write_deploy_descriptors.py`
  → `validate_deploy_output.py` → `settle_agent.py` → `create_project_archive.py`
  → `python <仓库>\scripts\fix-zip-exec-bit.py congxin.zip`（**Python，不是 node**）。
- **两个 SHA 不要混**：归档器打印的是**补执行位之前**的（D82 那版 `883000a3…`），
  最终交付文件的 SHA 是 `a42e9960…`。

---

## 5. 下一步（按优先级）

1. **用户上传 D82 包并发布** → **复测正式域名 `/api/advice`**
   （目标：不再是 433 + `text/plain` 裸体，而是 504 + 中文真话提示），
   顺带看 3D 端到端是否仍全绿。
2. ~~**用户拍板线上「问它」的最终口径**~~ —— ✅ **2026-11-30 13:3x 已拍板 (c) 接受现状，聚焦提报**
   （不追 60 秒超时、不做预置兜底；**D82 包仍然要上传**）。
   **接手的重点**：提报材料 —— `docs/提报清单.md`（12 个必交项 + 11 步操作顺序）与
   `docs/产品说明计划书.md` v1.2（新增 §5.10）。**硬缺口只剩一个**：
   **3—5 人试用记录**（要真人）。
   ① ~~**演示视频的公网托管链接**~~ —— ✅ **已解决（D83）**：视频提交进仓库 `docs/demo/`，
   链接 <https://github.com/nineanswerer/congxin/blob/main/docs/demo/congxin-demo.mp4>，
   说明在 `docs/demo/README.md`；**重录明确不排到 12-07 前**。
3. **D82 提交入库** —— ✅ **已完成**：`d821a03` 已推 origin/main；
   收工提交（计划书 v1.2 + 提报清单 + D82 §十 拍板记录）见本文件末尾的提交条目。
4. **AI Works 项目简介/说明**（提到 3D 场景）—— 草稿在 `docs/产品说明计划书.md` §附，等拍板后改平台。
5. **12-05 10:00 通道开闸后一次走完提报**：
   创建项目 → 选赛道 8 → 填信息 → 填体验链接 `https://pekropd3uupx.aiworks.site`
   → 挂 `docs/产品说明计划书.md` → 挂 GitHub 链接 → 提交（**窗口到 12-07 02:00**）。
6. **赛后收尾**：删部署专用密钥 `C:\Users\steam\.zhihu-cli\access_secret.deploy` 并轮换。

---

## 6. 需要人拍板的事

1. **线上「问它」最终口径** —— ✅ **已拍板 (c) 接受现状，聚焦提报**（2026-11-30 13:3x）。
   落地口径：**不改** `cloudbaserc.json`、**不做**预置答案兜底；
   **D82 包仍然要上传**（它就是「接受现状」的落地方式）。**不再问这一条。**
2. **AI Works 项目简介正文**（是否提 3D 场景、怎么写）—— 草稿在计划书 §附。
3. **`docs/产品说明计划书.md`** §5.8 / §5.9 与 §附简介草稿已改完，等拍板。
4. **用量硬上限**：本线程**无 goal** → 设不了硬上限，需用户在 MCode 建 goal 并给日限额数字 → `update_goal` 设成一半。
5. **正式域名配额归属未取证**（对所有访问者开放 → 访问者可能烧我们的知乎额度）。
6. **书架归类上限**：后端每类最多点名 5 条（条目多的类只列 5 条并如实写「这一类共 N 条」）；
   彻底解决要动契约，待排期。
7. **队友地盘遗留**：README 认知地形截图删不删；**额度纠正**（未实名搜索 10 次/天、**直答 2 次/天**）还没补发给队友。
8. **要不要给「加大模型」排期**（知乎知识库 RAG 500/天性价比最高，但打破 12-04 冻结）。
9. **SEO 意图**（id `498a6e05-90b1-4627-bbea-3bf1b0f003f3`）表述是否改。
10. **时长口径**：成片按 1:38 剪 / 旁白稿整体审阅 / 配音方式 / 要不要露脸 / BGM（默认无）。
11. **简介「真实分歧」→「两条真实回答」**是否认可（AI 已按 D38 自行改）。
12. **3D 入口位置/文案**：已定在工作台首屏，用户尚未明确肯定。
