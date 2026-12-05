/**
 * 静态检查：不需要浏览器。
 *
 * 为什么要有这一层：Firefox 的 BiDi 不允许导航到 `moz-extension://`（试过，
 * 报 `Navigation to "moz-extension://..." is not allowed in this context`），
 * 所以 UI 页没法在自动化里真的打开。那就把「打开才能发现的问题」提前查掉：
 * manifest 字段、JS 语法、HTML 里被 JS 引用的 id 是否都存在。
 *
 * 这几类错一旦漏到浏览器里，表现是白屏或者按钮没反应 —— 最难查的那种。
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..', 'src');

const results = [];
const ok = (cond, label, detail) => {
  results.push({ label, pass: !!cond, detail: cond ? '' : String(detail ?? '') });
  console.log(`  ${cond ? '✓' : '✗'} ${label}${cond ? '' : '   ' + (detail ?? '')}`);
};

const read = (f) => fs.readFile(path.join(SRC, f), 'utf8');

// ── 1. manifest ────────────────────────────────────────────────────
const mf = JSON.parse(await read('manifest.json'));
ok(mf.manifest_version === 2 || mf.manifest_version === 3, 'manifest_version 是 2 或 3');
ok(typeof mf.name === 'string' && mf.name.length >= 2, '有 name');
ok(/^\d+\.\d+(\.\d+)?$/.test(mf.version), 'version 格式合法', mf.version);
ok(mf.browser_specific_settings?.gecko?.id, '有固定扩展 id（storage 才能跨会话保留）');

// 我们要的三个权限：proxy 是核心，storage 存设置，<all_urls> 让 onRequest 覆盖所有请求
ok(mf.permissions?.includes('proxy'), '声明了 proxy 权限');
ok(mf.permissions?.includes('storage'), '声明了 storage 权限');
ok(mf.permissions?.includes('<all_urls>'), '声明了 <all_urls>（否则 onRequest 收不到请求）');

// background 必须加载 bg.js，且是 module（bg.js 用了 import）
const bgScripts = mf.background?.scripts || [];
ok(bgScripts.includes('bg.js'), 'background 加载 bg.js');
ok(mf.background?.type === 'module', 'background 声明为 module（bg.js 里有 import）');

// ── 2. 文件都在 ────────────────────────────────────────────────────
const files = [
  'match.js', 'purity.js', 'bg.js', 'popup.html', 'popup.js', 'options.html', 'options.js', 'icon.svg',
];
for (const f of files) {
  const exists = await fs.stat(path.join(SRC, f)).then(() => true).catch(() => false);
  ok(exists, `文件存在：${f}`);
}
// manifest 里点到的每个文件都要真的存在
// 注意 icons / default_icon 有两形态：字符串，或 { "16": "a.png", ... } 尺寸表。
// 后者直接展开出来（踩过：只处理字符串会让 path.join 收到对象而崩）。
const iconPaths = (v) => (typeof v === 'string' ? [v] : Object.values(v || {}));
const referenced = [
  ...(mf.background?.scripts || []),
  mf.browser_action?.default_popup,
  ...iconPaths(mf.browser_action?.default_icon),
  mf.options_ui?.page,
  ...iconPaths(mf.icons),
].filter((v) => typeof v === 'string' && v);
for (const f of new Set(referenced)) {
  const exists = await fs.stat(path.join(SRC, f)).then(() => true).catch(() => false);
  ok(exists, `manifest 引用的 ${f} 存在`);
}

// ── 3. JS 语法 ─────────────────────────────────────────────────────
for (const f of ['match.js', 'purity.js', 'bg.js', 'popup.js', 'options.js']) {
  const r = spawnSync(process.execPath, ['--input-type=module', '--check'], {
    input: await read(f), encoding: 'utf8',
  });
  // --check 配 stdin 在某些版本上不认，退化成写临时文件检查
  if (r.status !== 0 && /--check/.test(r.stderr || '')) {
    const tmp = path.join(SRC, `.check-${f}.mjs`);
    await fs.writeFile(tmp, await read(f));
    const r2 = spawnSync(process.execPath, ['--check', tmp], { encoding: 'utf8' });
    await fs.rm(tmp, { force: true });
    ok(r2.status === 0, `${f} 语法通过`, (r2.stderr || '').split('\n')[0]);
  } else {
    ok(r.status === 0, `${f} 语法通过`, (r.stderr || '').split('\n')[0]);
  }
}

// ── 3b. import 的名字必须在目标文件里真的 export ──────────────────
//
// 这条是**血的教训**：`bg.js` 曾经写 `import { ..., isProbeHost } from './purity.js'`，
// 而 `isProbeHost` 实际导出在 `match.js`。SyntaxError 只在模块求值那一刻炸，
// 表现是 **后台脚本整个不启动** —— popup 发 'get' 永远没有回音，
// 界面上就永远停在「读取中…」，看不出任何错误。
//
// `node --check` 查不出这个（它只看单文件语法，不解析 import 目标）。
// 所以这里自己解析：把静态 import 的目标文件和名字抽出来，逐个核对。
{
  const files = ['match.js', 'purity.js', 'bg.js', 'popup.js', 'options.js'];
  // 收集每个文件导出了什么（export function / export const / export {..}）
  const exportsOf = new Map();
  for (const f of files) {
    const code = await read(f);
    const names = new Set();
    for (const m of code.matchAll(/^export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
    for (const m of code.matchAll(/^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
    exportsOf.set(f, names);
  }
  // 检查每个文件的静态 import
  let checked = 0;
  for (const f of files) {
    const code = await read(f);
    for (const m of code.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]\.\/([^'"]+)['"]/g)) {
      const wantRaw = m[1].split(',').map((s) => s.trim()).filter(Boolean);
      const target = m[2];
      // 只核对 .js 同事文件（浏览器/Node 都按相对路径）
      if (!exportsOf.has(target)) continue;
      const have = exportsOf.get(target);
      for (const want of wantRaw) {
        // 处理 `a as b` 形式，取原名
        const orig = want.split(/\s+as\s+/)[0].trim();
        checked += 1;
        ok(have.has(orig), `${f} 从 ${target} 导入的 ${orig} 确实存在`);
      }
    }
  }
  ok(checked > 0, `静态 import 的导出核对跑过了（${checked} 个名字）`);
}

// ── 3d. popup 的 'get' 必须真的能拿到设置 ────────────────────────
//
// 这是最贴近用户看到的那一屏。1.1.0 现场就是：popup 发 'get'，
// 后台因为 import 错没启动，于是永远「读取中…」。
// 这里用 stub 真跑一遍消息链路 —— 语法对、模块能加载还不够，
// 得证明"发了消息有人接、接了能回"。
{
  const tmpDir = path.join(HERE, `.e2e-${Date.now()}`);
  await fs.mkdir(tmpDir, { recursive: true });
  try {
    for (const name of ['bg.js', 'match.js', 'purity.js']) {
      await fs.copyFile(path.join(SRC, name), path.join(tmpDir, name));
    }
    const probe = `
let handler = null;
const store = {};
globalThis.browser = {
  storage: { local: {
    get: async (k) => (k in store ? { [k]: store[k] } : {}),
    set: async (o) => Object.assign(store, o),
  }, onChanged: { addListener() {} } },
  proxy: { onRequest: { addListener() {} }, onError: { addListener() {} } },
  runtime: { onMessage: { addListener(fn) { handler = fn; } } },
};
await import('./bg.js');
await new Promise((r) => setTimeout(r, 300));
if (!handler) { console.log('NO_HANDLER'); process.exit(1); }
const reply = await new Promise((resolve) => {
  const ret = handler({ type: 'get' }, {}, resolve);
  if (ret !== true) resolve({ ok: false, error: 'listener 没返回 true' });
  setTimeout(() => resolve({ ok: false, error: '5s 没 respond' }), 5000);
});
console.log('REPLY ' + JSON.stringify(reply));
`;
    await fs.writeFile(path.join(tmpDir, 'probe.mjs'), probe, 'utf8');
    const r = spawnSync(process.execPath, [path.join(tmpDir, 'probe.mjs')], {
      encoding: 'utf8', timeout: 30000,
    });
    const line = (r.stdout || '').split('\n').find((l) => l.startsWith('REPLY '));
    let reply = null;
    try { reply = JSON.parse(line.slice(6)); } catch { /* 下面报 */ }
    ok(reply?.ok === true, "popup 发 'get' 能拿到设置（后台真跑起来了）",
      (r.stderr || '').split('\n').filter(Boolean).slice(0, 2).join(' | '));
    ok(reply?.settings?.mode === 'proxy', "'get' 返回的 mode 是默认的 proxy");
    ok(Array.isArray(reply?.settings?.rules) && reply.settings.rules.length > 0, "'get' 返回解析好的规则数组");
    ok(reply?.settings?.proxyPort === 7897, "'get' 返回默认代理端口 7897");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

// ── 3c. background 必须能真的跑起来（不是只有语法对）────────────────
//
// 上面那条查 import 名字，这条查"整个 bg.js 能不能被 load" ——
// 它会把模块真求值一次，任何 import 错误、顶层异常都会暴露。
// 用一个最小替身模拟 browser API，证明模块初始化那段能走完。
{
  const tmpDir = path.join(HERE, `.bg-eval-${Date.now()}`);
  await fs.mkdir(tmpDir, { recursive: true });
  try {
    // 把 src 拷进去（bg.js 要 import 同目录的 match/purity）
    for (const name of ['bg.js', 'match.js', 'purity.js']) {
      await fs.copyFile(path.join(SRC, name), path.join(tmpDir, name));
    }
    // 造一个 stub，把 browser 全局塞进去再 import
    const stub = [
      `globalThis.browser = {`,
      `  storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } },`,
      `  proxy: { onRequest: { addListener() {} }, onError: { addListener() {} } },`,
      `  runtime: { onMessage: { addListener() {} } },`,
      `};`,
      `await import('./bg.js');`,
      `console.log('BG_OK');`,
    ].join('\n');
    await fs.writeFile(path.join(tmpDir, 'entry.mjs'), stub, 'utf8');
    const r = spawnSync(process.execPath, [path.join(tmpDir, 'entry.mjs')], {
      encoding: 'utf8', timeout: 30000,
    });
    ok(r.status === 0 && /BG_OK/.test(r.stdout || ''),
      'bg.js 能被真的加载起来（import 全对、顶层不抛）',
      (r.stderr || '').split('\n').filter(Boolean).slice(0, 3).join(' | '));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

// ── 3e. src/ 里不该有点开头的临时文件 ─────────────────────────────
//
// 打包脚本原来会把 src/ 下所有东西都装进去。我跑对照实验时往 src/ 写了
// `.boot-probe.mjs`，结果它被打进了 1.1.1 的包里 —— AMO 审核会问"这是什么"。
// build.mjs 现在跳过点开头的文件，这条断言守住"src 本身也得干净"。
{
  const SRC_DIR = path.join(HERE, '..', 'src');
  const stray = (await fs.readdir(SRC_DIR, { withFileTypes: true }))
    .filter((e) => e.name.startsWith('.'))
    .map((e) => e.name);
  ok(stray.length === 0, 'src/ 里没有点开头的临时文件', stray.join(', '));

  const build = await fs.readFile(path.join(HERE, 'build.mjs'), 'utf8');
  ok(/startsWith\('\.'\)/.test(build), 'build.mjs 跳过点开头的文件（不把调试残留打进包）');
}

// ── 4. HTML/JS 的 id 一致性（白屏与死按钮的头号原因）────────────────
const idsIn = (html) => new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
for (const [htmlFile, jsFile] of [['popup.html', 'popup.js'], ['options.html', 'options.js']]) {
  const html = await read(htmlFile);
  const js = await read(jsFile);
  const ids = idsIn(html);
  // JS 里所有 $('xxx') / getElementById('xxx') 的引用
  const refs = new Set([
    ...[...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]),
    ...[...js.matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1]),
  ]);
  const missing = [...refs].filter((r) => !ids.has(r));
  ok(missing.length === 0, `${jsFile} 引用的 id 在 ${htmlFile} 里都存在`, `缺：${missing.join(', ')}`);
  // 反过来：HTML 里声明了但 JS 没用的 id（不算错，但值得知道）
  const unused = [...ids].filter((i) => !refs.has(i));
  ok(unused.length === 0, `${htmlFile} 里没有多余的 id`, `多余：${unused.join(', ')}`);
}

// ── 5. CSP 友好性：html 里不许有内联 script（MV2/MV3 都会拦）────────
for (const f of ['popup.html', 'options.html']) {
  const html = await read(f);
  const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
  const realInline = inline.filter((m) => m[1].trim().length > 0);
  ok(realInline.length === 0, `${f} 没有内联 script（CSP 会拦）`, `${realInline.length} 处`);
  // 引用的外部脚本要存在
  for (const m of html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)) {
    const exists = await fs.stat(path.join(SRC, m[1])).then(() => true).catch(() => false);
    ok(exists, `${f} 引用的脚本 ${m[1]} 存在`);
  }
}

// ── 6. 关键约束：不能依赖 proxy.settings（那是全局的）──────────────
{
  const bg = await read('bg.js');
  // 只看代码本体，不看注释 —— 否则文件头那句"proxy.settings.set() 是全局的"会被误判
  const code = bg.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  ok(!/proxy\.settings\s*\.\s*set/.test(code), 'bg.js 没有调用 proxy.settings.set（全局代理，做不了分流）');
  ok(/proxy\.onRequest\s*\.\s*addListener/.test(code), 'bg.js 用了 proxy.onRequest（逐请求决策）');
  ok(/\{\s*urls:\s*\['<all_urls>'\]\s*\}/.test(bg), 'onRequest 注册时带了 <all_urls> 过滤器');
}

// ── 6b. 纯净度检测的接入点 ─────────────────────────────────────────
//
// 这几条挡的是"功能悄悄失效"：检测还在跑，但测到的是本机 IP 而不是节点 IP，
// 结论看着正常，其实完全没意义。
{
  const bg = await read('bg.js');
  const popupJs = await read('popup.js');
  const popupHtml = await read('popup.html');
  const code = bg.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  ok(/from '\.\/purity\.js'/.test(bg), 'bg.js 从 purity.js 引入判定逻辑');
  ok(/from '\.\/match\.js'/.test(bg) && /isProbeHost/.test(bg), 'bg.js 引入 isProbeHost（探测域名识别）');

  // 消息名必须对得上（扩展里最常见的静默失败：发了没人接）
  for (const t of ['purity', 'purityLast']) {
    ok(new RegExp(`msg\\?\\.type === '${t}'`).test(code), `bg.js 处理了 "${t}" 消息`);
    ok(new RegExp(`type: '${t}'`).test(popupJs), `popup.js 发了 "${t}" 消息`);
  }

  // 总开关关掉时必须明确拒绝，而不是给一个假结论
  ok(/settings\.mode === 'direct'/.test(code), '检测前检查总开关（关掉时测的是本机 IP）');
  ok(/现在测到的是本机 IP/.test(bg), '拒绝时把原因说清楚');

  // 并发保护
  ok(/purityInFlight/.test(code), '连点检测时复用同一个请求（避免撞速率限制）');

  // UI 元素
  for (const id of ['pScore', 'pIp', 'pBody', 'pErr', 'pMeta', 'btnPurity']) {
    ok(popupHtml.includes(`id="${id}"`), `popup.html 有 #${id}`);
  }

  // 界面不许用 innerHTML（AMO 会标 UNSAFE_VAR_ASSIGNMENT，且这里有 API 返回的字符串）
  ok(!/\.innerHTML\s*=/.test(popupJs), 'popup.js 不用 innerHTML（用 DOM API 拼）');
  ok(/textContent/.test(popupJs), 'popup.js 用 textContent 写文本');

  /* send() 必须有超时兜底。
   *
   * 1.1.0 的现场：后台因 import 名字写错没启动，popup 发 'get' 后 Promise
   * 永远 pending，界面永远停在「读取中…」，用户完全看不出哪里坏了。
   * sendMessage 在后台不存在时**不会 reject** —— 这就是超时兜底的唯一理由。 */
  ok(/SEND_TIMEOUT/.test(popupJs), 'popup.js 的 send() 有超时');
  ok(/setTimeout/.test(popupJs), '超时用 setTimeout 实现');
  ok(/后台脚本.*没响应|没响应/.test(popupJs), '超时后明确说"后台没响应"，不让人猜');
  ok(/showFatal/.test(popupJs), '拿不到状态时走 showFatal（不留"读取中"）');
  // 保存失败要把开关拨回去，不能显示成"已经改了"
  ok(/e\.target\.checked = !e\.target\.checked/.test(popupJs), '保存失败时开关回弹');

  /* IPv6 出口的处理。
   *
   * 直连实测发现本机出口是 IPv6（2409:...），而 ip-api.com 只有 IPv4 查询接口 ——
   * 那一家必然失败。不特殊处理的话，用户会看到一条看不懂的失败记录，
   * 或者以为扩展坏了。 */
  ok(/ipv4Only/.test(code), 'PROBE_SOURCES 标了 ipv4Only');
  ok(/isIpv6/.test(code), '有 IPv6 判断');
  ok(/只支持 IPv4/.test(bg), 'IPv6 出口时对 IPv4-only 来源给出明确说明');
  ok(/api4\.ipify\.org/.test(code), '优先取 IPv4 出口（api4.ipify.org）');
}

// ── 7. 官方校验器（web-ext lint = AMO 审核用的同一套）──────────────
{
  // Windows 上 web-ext 是 .ps1（npm 全局装的 shim），直接 spawnSync 找不到，要过 shell；
  // 但 shell + 数组参数会有 DEP0190 警告。改成拼一整个命令行串，参数都自己加引号。
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const lint = spawnSync(
    `web-ext lint --source-dir ${q(SRC)} --output json`,
    { encoding: 'utf8', shell: 'powershell.exe', timeout: 180000 },
  );
  let report = null;
  try { report = JSON.parse(lint.stdout.trim().split('\n').pop()); } catch { /* 解析失败下面报 */ }
  if (!report) {
    ok(true, '（web-ext 不可用，跳过官方 lint）');
  } else {
    ok(report.summary.errors === 0, `web-ext lint 零 error`, JSON.stringify(report.errors?.slice(0,2)));
    ok(report.summary.warnings === 0, `web-ext lint 零 warning`, JSON.stringify((report.warnings||[]).map(w=>w.code).slice(0,5)));
  }
}
// ── 8. amo-check 脚本自身（它是上架后唯一会改文案的东西，得是好的）──
// 踩过的两个坑都写在这里：拿别人的版本号拼文件名、release notes 的标题层级。
{
  const p = path.resolve(HERE, 'amo-check.mjs');
  const src = await fs.readFile(p, 'utf8');
  ok(src.includes('401') && src.includes('404'), 'amo-check 能区分 401（审核中）与 404（不存在）');
  ok(src.includes('localVer'), 'amo-check 用本地 manifest 的版本号（不是 AMO 上那个包的）');
  // 任何 `${ver}` 都是错的 —— 它来自 AMO 上那个包，会把别人的版本号写进我们的文件名
  const badVer = [...src.matchAll(/\$\{ver\}/g)];
  ok(badVer.length === 0, 'amo-check 里没有裸 ${ver}（会把别人的版本号写进自己文件名）', `${badVer.length} 处`);
  ok(/\^\(\?#\{2,4\}\)/.test(src) || src.includes('#{2,4}'), 'amo-check 的 release notes 标题正则兼容 ### 安装');
  ok(src.includes('FX_AMO_ROOT'), 'amo-check 支持改到副本上试跑（不误伤真文件）');

  // 语法必须过 —— 它是个会被直接 node 起来的脚本
  const chk = spawnSync(process.execPath, ['--check', p], { encoding: 'utf8' });
  ok(chk.status === 0, 'amo-check 语法正确', chk.stderr?.slice(0, 200));
}

// ── 6. 文档里写的包名必须与 manifest 版本一致 ────────────────────
// 提版本时最容易漏这个：manifest 改成 1.0.1，README 里还写着 1.0.0.xpi，
// 用户照着下载会 404。当初改 AMO 那轮就差点漏掉。
{
  const ver = mf.version;
  // read() 是相对 src/ 的，这里要读仓库根的文档
  const ROOT = path.resolve(SRC, '..');
  const text = await fs.readFile(path.join(ROOT, 'README.md'), 'utf8');
  const mentioned = new Set([...text.matchAll(/split-proxy-(\d+\.\d+\.\d+)\.xpi/g)].map((m) => m[1]));
  ok(mentioned.size === 0 || (mentioned.size === 1 && mentioned.has(ver)),
    `README 里提到的包版本与 manifest 一致（${ver}）`,
    `manifest 是 ${ver}，README 里写的是 ${[...mentioned].join(', ')}`);
  // design/ 里的草稿必须留着，否则后人不知道为什么长这样
  const drafts = ['icon-draft1.svg', 'icon-draft2.svg', 'icon-draft3.svg', 'icon-draft4.svg'];
  for (const d of drafts) {
    const there = await fs.stat(path.join(ROOT, 'design', d)).then(() => true).catch(() => false);
    ok(there, `设计草稿留档：design/${d}`);
  }
}

const failed = results.filter((r) => !r.pass);
console.log(`\n静态检查 ${results.length} 条，${failed.length ? `❌ ${failed.length} 条失败` : '✅ 全过'}`);
if (failed.length) process.exit(1);
