/**
 * 后台：持有设置 + 装 proxy.onRequest 监听。
 *
 * ⚠️ 一个必须知道的 Firefox 事实：`proxy.settings.set()` 是**全局**的
 * （所有请求一个代理），做不了"某站走代理"。真分流只能靠
 * `proxy.onRequest` —— 它对**每一个请求**单独问一次"你要走哪"，
 * 所以我们能按 URL 决定。代价是每请求一次 JS 回调，逻辑必须很轻
 * （这就是 match.js 全是纯函数、没有任何 IO 的原因）。
 */

import { decideTarget, parseRules, hostOf } from './match.js';
import { normalizeProvider, judge, scoreOf, isProbeHost } from './purity.js';

const api = typeof browser !== 'undefined' ? browser : chrome;

const DEFAULTS = {
  mode: 'proxy',            // 'proxy' = 分流生效；'direct' = 全部直连（等于关掉）
  defaultTarget: 'direct',  // 没命中规则时：直连
  proxyHost: '127.0.0.1',
  proxyPort: 7897,          // Clash Verge 的 mixed 口（实测这台机是 7897）
  proxyType: 'http',        // 'http' 或 'socks'；Clash 的 mixed 口两种协议都吃
  probeViaProxy: true,      // 纯净度检测强制走代理（否则测到的是本机 IP）
  rulesText: [
    '# 一行一条。写域名默认按「后缀」处理（含自身与所有子域）',
    '# 也支持 Clash 原生写法：DOMAIN / DOMAIN-SUFFIX / DOMAIN-KEYWORD / IP-CIDR',
    '',
    'google.com',
    'youtube.com',
    'github.com',
    'openai.com',
    'x.com',
    'twitter.com',
  ].join('\n'),
};

let settings = { ...DEFAULTS, rules: [] };
let stats = { proxied: 0, direct: 0, lastProxied: [], lastDirect: [] };
const RECENT_MAX = 40;

function remember(bucket, host) {
  const list = stats[bucket];
  list.unshift(host);
  if (list.length > RECENT_MAX) list.length = RECENT_MAX;
}

function applySettings(raw) {
  const s = { ...DEFAULTS, ...(raw || {}) };
  s.proxyPort = Number(s.proxyPort) || 7897;
  s.rules = parseRules(s.rulesText || '');
  if (s.mode !== 'direct') s.mode = 'proxy';
  if (s.defaultTarget !== 'proxy') s.defaultTarget = 'direct';
  settings = s;
  return settings;
}

/** 当前的代理描述符（给 proxy.onRequest 返回） */
function proxyDescriptor() {
  const type = settings.proxyType === 'socks' ? 'socks' : 'http';
  const entry = { type, host: settings.proxyHost, port: settings.proxyPort };
  // SOCKS 要让 DNS 也在代理解（否则本地解析暴露、且可能解析错）
  if (type === 'socks') entry.proxyDNS = true;
  return entry;
}

const DIRECT = { type: 'direct' };

// ── 纯净度检测 ────────────────────────────────────────────────────
//
// 这一块的所有请求都会被 proxy.onRequest 拦一次，而 purity.js 的 PROBE_HOSTS
// 保证它们走代理 —— 否则拿到的就是本机 IP，等于在测自己。

const PROBE_TIMEOUT = 12000;

/** fetch + 超时 + 明确的失败原因（不要静默返回空字符串） */
async function fetchText(url, { timeout = PROBE_TIMEOUT } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { cache: 'no-store', signal: ctl.signal, redirect: 'follow' });
    const text = await r.text();
    return { ok: r.ok, status: r.status, text };
  } catch (error) {
    const aborted = error?.name === 'AbortError';
    return { ok: false, error: aborted ? `超时 ${timeout}ms` : String(error?.message || error) };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, opts) {
  const r = await fetchText(url, opts);
  if (!r.ok) return { ok: false, error: r.error || `HTTP ${r.status}` };
  try {
    return { ok: true, data: JSON.parse(r.text) };
  } catch {
    return { ok: false, error: `返回不是 JSON：${String(r.text).slice(0, 80)}` };
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 问"我是谁"。多个源依次试，第一个认出来的就用 */
async function detectExitIp() {
  const tried = [];
  for (const url of [
    // 先 IPv4 —— 后面有几家（ip-api）只认 IPv4，拿到 IPv6 会白跑一家
    'https://api4.ipify.org?format=json',
    'https://api.ipify.org?format=json',
    'https://www.cloudflare.com/cdn-cgi/trace',
    'https://ifconfig.me/ip',
  ]) {
    const r = await fetchText(url);
    if (!r.ok) { tried.push({ url, error: r.error || `HTTP ${r.status}` }); continue; }
    let ip = null;
    if (url.includes('ipify')) {
      try { ip = JSON.parse(r.text).ip; } catch { /* 落到下面 */ }
    } else if (url.includes('cloudflare')) {
      ip = /^ip=(\S+)$/m.exec(r.text)?.[1];
    } else {
      ip = r.text.trim().split('\n')[0].trim();
    }
    if (ip && (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || /^[0-9a-f:]+$/i.test(ip))) {
      return { ip, source: url, trace: url.includes('cloudflare') ? r.text : null, tried };
    }
    tried.push({ url, error: `认不出 IP：${String(r.text).slice(0, 60)}` });
  }
  return { ip: null, tried };
}

/** 这个 IP 是不是 IPv6（只认 IPv4 的来源要跳过它，免得白跑一趟） */
function isIpv6(ip) {
  return typeof ip === 'string' && ip.includes(':');
}

const PROBE_SOURCES = [
  {
    name: 'ip-api.com',
    // 这家只有 IPv4 查询接口；出口是 IPv6 时要跳过（见 runPurityCheck）
    ipv4Only: true,
    url: (ip) => `http://ip-api.com/json/${ip}?fields=status,country,regionName,city,isp,org,as,asname,mobile,proxy,hosting,query`,
  },
  { name: 'ipwho.is', url: (ip) => `https://ipwho.is/${ip}` },
  { name: 'ipinfo.io', url: (ip) => `https://ipinfo.io/${ip}/json` },
  { name: 'proxycheck.io', url: (ip) => `https://proxycheck.io/v2/${ip}?vpn=1&asn=1&risk=1` },
];

/** scamalytics 的欺诈分藏在 HTML 里，MV2 后台没有 DOMParser 可用，只能正则 */
async function fetchFraudScore(ip) {
  const r = await fetchText(`https://scamalytics.com/ip/${ip}`, { timeout: 20000 });
  if (!r.ok) return { ok: false, error: r.error || `HTTP ${r.status}` };
  const score = /Fraud Score:\s*(\d+)/i.exec(r.text)?.[1];
  const band = /class="panel_title[^"]*"[^>]*>\s*([^<]+?)\s*</i.exec(r.text)?.[1];
  if (score == null) return { ok: false, error: '页面里没找到 Fraud Score（结构可能变了）' };
  return { ok: true, score: Number(score), band: band || null };
}

/**
 * 跑一次完整检测。
 *
 * @returns {Promise<object>} 结果直接给 UI 渲染
 */
async function runPurityCheck() {
  const startedAt = Date.now();

  /* 总开关关掉时先拦下 —— 那时候所有请求都直连，
   * 测出来的是本机出口 IP，"结论"会完全误导。 */
  if (settings.mode === 'direct') {
    return {
      ok: false,
      error: '分流已关闭（全部直连）—— 现在测到的是本机 IP，不是节点 IP。先打开开关。',
    };
  }
  if (settings.probeViaProxy === false) {
    return {
      ok: false,
      error: '「检测走代理」被关掉了，测到的会是本机 IP。到设置里打开它。',
    };
  }

  const exit = await detectExitIp();
  if (!exit.ip) {
    return { ok: false, error: '拿不到出口 IP —— 代理没通？端口对吗？', tried: exit.tried };
  }

  const providers = [];
  for (const src of PROBE_SOURCES) {
    /* ip-api 只支持 IPv4。出口是 IPv6 时这一家必然失败 ——
     * 与其发一个注定 400 的请求，不如直接标成"不支持"，
     * 别让它变成一条看不懂的失败记录。 */
    if (src.ipv4Only && isIpv6(exit.ip)) {
      providers.push({ provider: src.name, ok: false, error: '该来源只支持 IPv4，当前出口是 IPv6' });
      continue;
    }
    const r = await fetchJson(src.url(exit.ip));
    providers.push(r.ok
      ? normalizeProvider(src.name, r.data)
      : { provider: src.name, ok: false, error: r.error });
    await sleep(120);   // ip-api 有 45 次/分钟的限制，串行加延迟
  }

  const fraud = await fetchFraudScore(exit.ip);
  const verdict = judge({ providers, fraud });
  const score = scoreOf({ level: verdict.level, fraud, providers });

  return {
    ok: true,
    ip: exit.ip,
    source: exit.source,
    at: new Date().toISOString(),
    tookMs: Date.now() - startedAt,
    proxy: `${settings.proxyType === 'socks' ? 'SOCKS5' : 'HTTP'} ${settings.proxyHost}:${settings.proxyPort}`,
    providers,
    fraud,
    verdict,
    score,
  };
}

/** 最近一次检测结果（popup 关掉再打开还在），存内存不落盘 */
let lastPurity = null;
/** 正在跑的检测（并发复用，避免连点触发多次请求） */
let purityInFlight = null;

// ── 装载 ──────────────────────────────────────────────────────────
async function load() {
  const stored = await api.storage.local.get('settings');
  applySettings(stored?.settings);
}

// 每个请求问一次；这里必须快。解析 URL 的 host 是唯一开销。
api.proxy.onRequest.addListener((details) => {
  try {
    const target = decideTarget(details.url, settings);
    if (target === 'proxy') {
      stats.proxied += 1;
      remember('lastProxied', hostOf(details.url));
      return proxyDescriptor();
    }
    stats.direct += 1;
    remember('lastDirect', hostOf(details.url));
    return DIRECT;
  } catch (error) {
    // 这里抛异常会让请求直接失败，比走错路严重得多 —— 一律退回直连
    console.error('[split-proxy] onRequest 出错，退回直连:', error);
    return DIRECT;
  }
}, { urls: ['<all_urls>'] });

api.proxy.onError.addListener((error) => {
  console.error('[split-proxy] proxy.onError:', error?.message || error);
});

// ── 与 UI 通信 ────────────────────────────────────────────────────
api.runtime.onMessage.addListener((msg, _sender, respond) => {
  (async () => {
    try {
      if (msg?.type === 'get') {
        respond({ ok: true, settings, stats });
      } else if (msg?.type === 'save') {
        const next = applySettings({ ...settings, ...msg.patch });
        await api.storage.local.set({ settings: next });
        respond({ ok: true, settings: next });
      } else if (msg?.type === 'reset') {
        const next = applySettings({ ...DEFAULTS });
        await api.storage.local.set({ settings: next });
        respond({ ok: true, settings: next });
      } else if (msg?.type === 'resetStats') {
        stats = { proxied: 0, direct: 0, lastProxied: [], lastDirect: [] };
        respond({ ok: true, stats });
      } else if (msg?.type === 'purity') {
        /* 并发保护：面板里连点会同时进来好几个检测，
         * 每个都打 5 个接口，容易撞速率限制。同一个 promise 复用就好。 */
        if (!purityInFlight) {
          purityInFlight = runPurityCheck()
            .then((r) => { lastPurity = r; return r; })
            .catch((e) => ({ ok: false, error: String(e?.message || e) }))
            .finally(() => { purityInFlight = null; });
        }
        respond(await purityInFlight);
      } else if (msg?.type === 'purityLast') {
        respond({ ok: true, result: lastPurity });
      } else if (msg?.type === 'test') {
        // 用当前代理设置实际发一次请求，看通不通（拿出口 IP 佐证）
        const pd = proxyDescriptor();
        const url = 'https://api.ipify.org?format=json';
        try {
          const r = await fetch(url, {
            cache: 'no-store',
            // Firefox 扩展里的 fetch 默认就受 proxy.onRequest 影响，
            // 这里不用也不能手动指定代理
          });
          const text = await r.text();
          respond({ ok: true, via: pd, status: r.status, body: text.slice(0, 200) });
        } catch (error) {
          respond({ ok: false, via: pd, error: String(error?.message || error) });
        }
      } else {
        respond({ ok: false, error: '未知消息: ' + msg?.type });
      }
    } catch (error) {
      respond({ ok: false, error: String(error?.message || error) });
    }
  })();
  return true;   // 异步 respond
});

load().catch((e) => console.error('[split-proxy] 载入设置失败:', e));
