/**
 * popup：只读展示 + 总开关 + 出口测试。
 * 规则的编辑放在 options 页（这里地方太小，写长列表很难受）。
 *
 * 注意：这里一律用 textContent / createElement 拼 DOM，不用 innerHTML。
 * AMO 的 lint 会把 innerHTML 标成 UNSAFE_VAR_ASSIGNMENT（审核会盯），
 * 而且这些内容里有用户可控的域名，用 DOM API 从根上就没有注入面。
 */
const api = typeof browser !== 'undefined' ? browser : chrome;
const $ = (id) => document.getElementById(id);

/**
 * 发消息给后台，带超时。
 *
 * 为什么必须有超时：后台脚本如果因为 import 错误之类的原因根本没启动，
 * `sendMessage` 不会 reject，那个 Promise **永远 pending** ——
 * 界面就永远停在「读取中…」，用户完全看不出哪里坏了。
 * （1.1.0 发布版就是这个坑：bg.js 有个 import 写错了名字，后台没起来。）
 *
 * 现在超时了就明确说"后台没响应"，让人知道该去 about:debugging 看错误。
 */
const SEND_TIMEOUT = 8000;
function send(msg, timeout = SEND_TIMEOUT) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve({
        ok: false,
        error: `后台脚本 ${Math.round(timeout / 1000)} 秒没响应 —— 多半是它没启动起来（去 about:debugging 看这个扩展的错误）`,
      });
    }, timeout);
    api.runtime.sendMessage(msg).then((value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    }).catch((error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ok: false, error: String(error?.message || error) });
    });
  });
}

function render(view) {
  const s = view.settings || {};
  const st = view.stats || {};

  const on = s.mode !== 'direct';
  $('modeToggle').checked = on;
  $('stateText').textContent = on
    ? (s.defaultTarget === 'proxy' ? '分流中（默认走代理）' : '分流中（默认直连）')
    : '已停用（全部直连）';

  const type = s.proxyType === 'socks' ? 'SOCKS5' : 'HTTP';
  $('proxyAddr').textContent = `${type} ${s.proxyHost}:${s.proxyPort}`;

  const n = Array.isArray(s.rules) ? s.rules.length : 0;
  $('ruleCount').textContent = `${n} 条 · 未命中走${s.defaultTarget === 'proxy' ? '代理' : '直连'}`;
  $('counts').textContent = `代理 ${st.proxied ?? 0} · 直连 ${st.direct ?? 0}`;

  // 最近走过的域名（代理那边更重要，只列它）
  const box = $('hosts');
  const hosts = (st.lastProxied || []).slice(0, 8);
  box.replaceChildren(...hosts.map((h) => {
    const d = document.createElement('div');
    d.className = 'host';
    d.textContent = '→ ' + h;
    return d;
  }));
}

/** 后台没起来时把话说清楚，别再停在"读取中"让人猜 */
function showFatal(message) {
  $('stateText').textContent = '后台没响应';
  $('stateText').style.color = 'var(--bad)';
  $('proxyAddr').textContent = '—';
  $('ruleCount').textContent = '—';
  $('counts').textContent = '—';
  const box = $('hosts');
  const d = document.createElement('div');
  d.className = 'host';
  d.style.color = 'var(--bad)';
  d.style.whiteSpace = 'normal';
  d.textContent = message || '拿不到后台状态';
  box.replaceChildren(d);
}

async function refresh() {
  const res = await send({ type: 'get' });
  if (res?.ok) {
    $('stateText').style.color = '';
    render(res);
  } else {
    showFatal(res?.error);
  }
}

$('modeToggle').addEventListener('change', async (e) => {
  const res = await send({ type: 'save', patch: { mode: e.target.checked ? 'proxy' : 'direct' } });
  if (res?.ok) {
    const after = await send({ type: 'get' });
    render({ settings: res.settings, stats: after?.stats });
  } else {
    // 保存失败要把开关拨回去，不能让它看起来是"已经改了"
    e.target.checked = !e.target.checked;
    showFatal(res?.error);
  }
});

$('btnOptions').addEventListener('click', () => api.runtime.openOptionsPage());

// ── 纯净度检测 ────────────────────────────────────────────────────
//
// 渲染一律走 DOM API（textContent / createElement），跟本文件其它地方一致 ——
// AMO lint 会把 innerHTML 标成 UNSAFE_VAR_ASSIGNMENT，而且这里要显示
// API 返回的字符串（ISP 名之类），用 DOM API 从根上没有注入面。

const LEVEL_CLASS = { clean: 'ok', ok: 'ok', warn: 'warn', bad: 'bad' };

function renderPurity(result) {
  const scoreEl = $('pScore');
  const ipEl = $('pIp');
  const bodyEl = $('pBody');
  const errEl = $('pErr');
  const metaEl = $('pMeta');

  if (!result) {
    scoreEl.textContent = '';
    scoreEl.className = 'purity-score';
    ipEl.textContent = '还没测';
    bodyEl.replaceChildren();
    bodyEl.classList.remove('on');
    errEl.textContent = '';
    metaEl.textContent = '';
    return;
  }

  if (!result.ok) {
    scoreEl.textContent = '';
    scoreEl.className = 'purity-score';
    ipEl.textContent = '';
    bodyEl.replaceChildren();
    bodyEl.classList.remove('on');
    errEl.textContent = result.error || '检测失败';
    metaEl.textContent = '';
    // 拿不到出口 IP 时把每个源的失败原因列出来，别只说"失败了"
    if (Array.isArray(result.tried) && result.tried.length) {
      const ul = document.createElement('div');
      ul.style.marginTop = '4px';
      for (const t of result.tried) {
        const d = document.createElement('div');
        d.className = 'purity-meta';
        d.textContent = `${t.url} → ${t.error}`;
        ul.append(d);
      }
      metaEl.replaceChildren(ul);
    }
    return;
  }

  const v = result.verdict || {};
  const cls = LEVEL_CLASS[v.level] || 'ok';
  scoreEl.textContent = String(result.score ?? '');
  scoreEl.className = `purity-score s-${v.level || 'ok'}`;
  ipEl.textContent = `${result.ip}　${v.headline || ''}　${v.summary || ''}`;

  errEl.textContent = '';
  metaEl.replaceChildren();

  const notes = Array.isArray(v.notes) ? v.notes : [];
  bodyEl.replaceChildren(...notes.map((text) => {
    const d = document.createElement('div');
    // 机房/代理那类用警告色，"数据不全"这类保持灰色
    const severe = /机房|数据中心|代理|VPN|欺诈分/.test(text) && !/低$|低，/.test(text);
    d.className = 'purity-note' + (severe ? ` ${cls}` : '');
    d.textContent = text;
    return d;
  }));
  bodyEl.classList.toggle('on', notes.length > 0);

  const meta = [
    `经 ${result.proxy}`,
    result.fraud?.ok ? `欺诈分源 ${result.fraud.band || ''}`.trim() : '欺诈分缺失',
    `耗时 ${((result.tookMs || 0) / 1000).toFixed(1)}s`,
  ].filter(Boolean).join(' · ');
  const m = document.createElement('div');
  m.textContent = meta;
  metaEl.replaceChildren(m);
}

$('btnPurity').addEventListener('click', async () => {
  const btn = $('btnPurity');
  btn.disabled = true;
  btn.textContent = '检测中…';
  $('pIp').textContent = '正在查 5 个源，约 5 秒…';
  $('pBody').classList.remove('on');
  $('pErr').textContent = '';

  const res = await send({ type: 'purity' });
  btn.disabled = false;
  btn.textContent = '检测纯净度';
  renderPurity(res);
});

// 打开面板时把上次结果带出来（存在后台内存里，关掉再开还在）
(async () => {
  const res = await send({ type: 'purityLast' });
  if (res?.ok && res.result) renderPurity(res.result);
})();

$('btnTest').addEventListener('click', async () => {
  const btn = $('btnTest');
  const box = $('result');
  btn.disabled = true;
  box.style.display = 'block';
  box.textContent = '测试中…（走的是当前规则）';

  const res = await send({ type: 'test' });
  btn.disabled = false;
  box.replaceChildren();

  if (res?.ok) {
    const mark = document.createElement('span');
    mark.style.color = 'var(--ok)';
    mark.textContent = '✅ 通了';
    box.append(mark, ` HTTP ${res.status} · ${res.body}`);
  } else {
    const mark = document.createElement('span');
    mark.style.color = 'var(--bad)';
    mark.textContent = '❌ ' + (res?.error || '未知错误');
    box.append(mark);
    const detail = document.createElement('div');
    detail.textContent = '目标 ' + JSON.stringify(res?.via || {});
    box.append(detail);
  }
});

refresh();
api.storage?.onChanged?.addListener(() => refresh());
