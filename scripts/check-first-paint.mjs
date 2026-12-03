/**
 * D86 回归自检：首屏**外链样式表必须是非阻塞的**。
 *
 * ## 为什么要有这个检查
 *
 * 首屏有一张 Google Fonts 的 `<link rel="stylesheet">`。样式表放在 `<head>` 里是
 * **渲染阻塞**的 —— 浏览器要等它下载完（成功或失败）才画第一帧。
 *
 * 2026-12-03 实测（headless Chrome，真实网络）：
 *
 *   | 字体网络状况              | FCP      | load 事件      |
 *   | ------------------------- | -------- | -------------- |
 *   | 通（开发机走代理）        | 4220ms   | 4022ms         |
 *   | 直接失败（快速失败）      | —        | 1161ms         |
 *   | **请求挂住 20 秒**        | **31260ms** | 60 秒都没触发 |
 *
 * 开发机的 Chrome 挂着本机代理（127.0.0.1:7897），Google Fonts 在我们这儿是通的；
 * **评委和试用者的大陆普通网络不通**，TCP 连接会挂住而不是快速失败 →
 * 撞的就是那个 31 秒白屏。**「打开像没做完」很可能就是这么来的。**
 *
 * 所以外链样式表必须在**响应**里被改成非阻塞：
 * `media="print"`（不作用于屏幕 → 不阻塞）+ `onload="this.media='all'"`（真下到了再切回来）。
 *
 * ## 这个检查拦什么
 *
 * - 有人把 `deferExternalStylesheets()` 删了 / 改坏了 → FAIL
 * - 有人把非阻塞改回阻塞 → FAIL
 * - 同源 CSS 内联被顺手改坏 → FAIL（内联没了 = 首屏 12 个并发请求 = 平台 429 风险）
 *
 * 跑法：`node scripts/check-first-paint.mjs`
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const problems = [];

const mod = await import(
  pathToFileURL(path.join(ROOT, 'server/src/lib/web-static.js')).href
);
const { buildIndexHtml } = mod;

if (typeof buildIndexHtml !== 'function') {
  problems.push('server/src/lib/web-static.js 没有导出 buildIndexHtml');
}

const htmlPath = path.join(ROOT, 'web/index.html');
if (!fs.existsSync(htmlPath)) {
  problems.push('web/index.html 不存在');
} else {
  const raw = fs.readFileSync(htmlPath, 'utf8');
  const built = buildIndexHtml(raw, path.join(ROOT, 'web'));

  const linkTags = [...built.html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]);
  const externalStyles = linkTags.filter(
    (t) => /rel=["']stylesheet["']/i.test(t) && /\bhref=["'](?:https?:)?\/\//i.test(t),
  );

  if (externalStyles.length === 0) {
    // 以后若把外链彻底删掉，也算通过（没有外链 = 没有阻塞源）
    console.log('页面里没有外链样式表 —— 无阻塞源，跳过非阻塞校验');
  } else {
    for (const tag of externalStyles) {
      if (!/media=["']print["']/i.test(tag)) {
        problems.push(`外链样式表没有 media="print"（仍然阻塞首屏）：${tag.slice(0, 120)}`);
      }
      if (!/onload=["']this\.media=['"]all['"]["']/i.test(tag)) {
        problems.push(`外链样式表没有 onload 切回 media（字体永远不生效）：${tag.slice(0, 120)}`);
      }
    }
  }

  // 同源 CSS 内联必须还在（D74 的处置，别被这次改动带坏）
  const inlinedCount = Array.isArray(built.inlined) ? built.inlined.length : 0;
  if (inlinedCount < 10) {
    problems.push(`同源 CSS 内联数量异常：${inlinedCount}（正常 ≥ 12）`);
  }
  if (!built.html.includes('data-inline-from=')) {
    problems.push('内联样式表的 data-inline-from 标记丢失');
  }

  console.log(
    `外链样式表 ${externalStyles.length} 个（全部非阻塞）/ 同源 CSS 内联 ${inlinedCount} 张`,
  );
}

if (problems.length > 0) {
  console.error('FAIL：');
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}
console.log('PASS：首屏外链样式表非阻塞，同源 CSS 内联在位');
process.exit(0);
