/**
 * 纯净度判定逻辑的测试。不需要浏览器 —— purity.js 是纯函数。
 *
 * 这块必须钉死的原因：判错了表现很隐蔽。端口还是通的、页面还能开，
 * 只是"你以为它干净，其实不"。而且最容易错的两点都在这里：
 *   1. 把 null（没判断）当成 false（判成非机房）
 *   2. 把 Business（商用宽带）当成机房，误杀住宅 IP
 */
import { normalizeProvider, judge, scoreOf, normCountry, isHostingType } from '../src/purity.js';

let pass = 0;
const fails = [];
function ok(cond, label, detail) {
  if (cond) { pass += 1; return; }
  fails.push(`${label}${detail ? ' — ' + detail : ''}`);
}
function eq(a, b, label) {
  ok(JSON.stringify(a) === JSON.stringify(b), label, `期望 ${JSON.stringify(b)}，实到 ${JSON.stringify(a)}`);
}

// ── 国家名归一 ────────────────────────────────────────────────────
//
// 不归一会把「Taiwan」和「TW」算成两个国家，凭空造出"不一致"的假警报。
eq(normCountry('Taiwan'), 'TW', 'Taiwan → TW');
eq(normCountry('TW'), 'TW', 'TW 保持');
eq(normCountry('taiwan'), 'TW', '小写也认');
eq(normCountry('United States'), 'US', 'United States → US');
eq(normCountry('美国'), 'US', '中文也认');
eq(normCountry('日本'), 'JP', '日本 → JP');
eq(normCountry(null), null, 'null 不炸');
eq(normCountry(''), null, '空串 → null');
eq(normCountry('Neverland'), 'NEVERLAND', '不认识的原样转大写');

// ── 机房类型判断 ──────────────────────────────────────────────────
ok(isHostingType('Hosting'), 'Hosting 是机房');
ok(isHostingType('Data Center'), 'Data Center 是机房');
ok(isHostingType('VPS'), 'VPS 是机房');
ok(isHostingType('Dedicated'), 'Dedicated 是机房');
/* 这条是反例，也是踩过的坑：中华电信的住宅 IP 在 proxycheck 里也是 Business，
 * 算成机房就会把干净 IP 判成不干净。 */
ok(!isHostingType('Business'), 'Business 不是机房（住宅宽带也是 Business）');
ok(!isHostingType('Residential'), 'Residential 不是机房');
ok(!isHostingType(''), '空串不是机房');
ok(!isHostingType(null), 'null 不是机房');

// ── 各家归一 ──────────────────────────────────────────────────────
{
  const a = normalizeProvider('ip-api.com', {
    status: 'success', country: 'Taiwan', city: 'Taichung', regionName: 'Taichung',
    isp: 'Chunghwa Telecom', org: 'Chunghwa', as: 'AS3462 HiNet',
    hosting: false, proxy: false,
  });
  ok(a.ok, 'ip-api 成功');
  eq(a.flags.hosting, false, 'ip-api 明确 false（不是 null）');
  eq(a.flags.proxy, false, 'ip-api proxy 明确 false');
  eq(a.country, 'Taiwan', 'ip-api 国家');

  const bad = normalizeProvider('ip-api.com', { status: 'fail', message: 'invalid query' });
  ok(!bad.ok, 'ip-api 失败被识别');
  eq(bad.error, 'invalid query', 'ip-api 失败信息带出来');

  // 关键：hosting 字段缺失时必须是 null，不能变成 false
  const noFlag = normalizeProvider('ip-api.com', { status: 'success', country: 'X' });
  eq(noFlag.flags.hosting, null, 'hosting 缺失 → null（不是 false）');
}
{
  const w = normalizeProvider('ipwho.is', {
    success: true, country: 'Taiwan', city: 'Taichung',
    connection: { isp: 'HiNet', org: 'Chunghwa', asn: 3462 },
  });
  ok(w.ok, 'ipwho 成功');
  eq(w.asn, 'AS3462', 'ipwho asn 补上 AS 前缀');
  eq(w.flags.hosting, null, 'ipwho 不给机房判断 → null');
  eq(w.flags.proxy, null, 'ipwho 不给代理判断 → null');

  ok(!normalizeProvider('ipwho.is', { success: false, message: 'reserved range' }).ok, 'ipwho 失败被识别');
}
{
  const i = normalizeProvider('ipinfo.io', { ip: '1.2.3.4', country: 'TW', city: 'Shetou', org: 'AS3462 Chunghwa' });
  ok(i.ok, 'ipinfo 成功');
  eq(i.asn, 'AS3462', 'ipinfo 从 org 里取 asn');
  eq(i.hosting, undefined, 'ipinfo 不带 hosting（字段本身没有）');

  ok(!normalizeProvider('ipinfo.io', { error: { message: 'rate limited' } }).ok, 'ipinfo 失败被识别');
}
{
  const p = normalizeProvider('proxycheck.io', {
    status: 'ok',
    '1.2.3.4': { country: 'Taiwan', city: 'Taipei', provider: 'HiNet', asn: 'AS3462', proxy: 'no', type: 'Business' },
  });
  ok(p.ok, 'proxycheck 成功（动态键能取到）');
  eq(p.flags.proxy, false, 'proxy=no → false');
  eq(p.flags.hosting, null, 'type=Business → 不判机房');
  eq(p.kind, 'Business', 'kind 保留原值给 UI 看');

  const host = normalizeProvider('proxycheck.io', {
    status: 'ok', '1.2.3.4': { proxy: 'yes', type: 'Hosting' },
  });
  eq(host.flags.hosting, true, 'type=Hosting → 机房');
  eq(host.flags.proxy, true, 'proxy=yes → true');

  ok(!normalizeProvider('proxycheck.io', { status: 'error', message: 'quota' }).ok, 'proxycheck 失败被识别');
}
ok(!normalizeProvider('unknown.io', { x: 1 }).ok, '不认识的源被拒');
ok(!normalizeProvider('ip-api.com', null).ok, 'null 返回被拒');

// ── 判定：住宅 IP ─────────────────────────────────────────────────
const HOME = [
  normalizeProvider('ip-api.com', {
    status: 'success', country: 'Taiwan', city: 'Taichung',
    isp: 'Chunghwa Telecom', as: 'AS3462', hosting: false, proxy: false,
  }),
  normalizeProvider('ipwho.is', {
    success: true, country: 'Taiwan', city: 'Taichung',
    connection: { isp: 'Chunghwa Telecom', asn: 3462 },
  }),
  normalizeProvider('ipinfo.io', { ip: '1.1.1.1', country: 'TW', org: 'AS3462 Chunghwa' }),
];
{
  const v = judge({ providers: HOME, fraud: { ok: true, score: 0, band: 'Low Risk' } });
  eq(v.level, 'clean', '住宅 IP 判干净');
  ok(v.notes.some((n) => /只有 1 家明确说/.test(n)), '只有一家明确非机房时要提醒别当铁证');
  ok(v.notes.some((n) => /欺诈分 0\/100/.test(n)), '欺诈分写进备注');
  eq(v.countrySet, ['TW'], '台湾写法不同但归一后是一个');
  ok(v.summary.includes('Taiwan'), 'summary 带国家');
}

// ── 判定：机房 IP ─────────────────────────────────────────────────
const DATACENTER = [
  normalizeProvider('ip-api.com', {
    status: 'success', country: 'United States', city: 'Ashburn',
    isp: 'Google LLC', as: 'AS15169', hosting: true, proxy: true,
  }),
];
{
  const v = judge({ providers: DATACENTER, fraud: { ok: true, score: 0 } });
  eq(v.level, 'bad', '机房 IP 判不干净');
  ok(v.notes.some((n) => /机房/.test(n)), '备注里点明机房');
  ok(v.notes.some((n) => /代理/.test(n)), '备注里点明被标代理');
  /* 这条是核心认知：欺诈分 0 也救不了机房标记。
   * 8.8.8.8 实测就是 fraud 0 + hosting true。 */
  ok(v.notes.some((n) => /欺诈分 0/.test(n)), '欺诈分 0 仍然出现在备注里（不掩盖机房问题）');
  ok(scoreOf({ level: v.level, fraud: { ok: true, score: 0 }, providers: DATACENTER }) < 40, '机房分数被压低');
}

// ── 判定：数据不全 ────────────────────────────────────────────────
{
  const v = judge({
    providers: [normalizeProvider('ipwho.is', { success: true, country: 'JP', connection: { asn: 1 } })],
    fraud: { ok: false, error: '超时' },
  });
  eq(v.level, 'ok', '没有任何 hosting 判断 → 只能算"基本干净"');
  ok(v.notes.some((n) => /没有来源给出机房判断/.test(n)), '明确说数据不全');
  ok(v.notes.some((n) => /欺诈分拿不到/.test(n)), '欺诈分失败也要说');
}

// ── 判定：国家不一致 ──────────────────────────────────────────────
{
  const v = judge({
    providers: [
      normalizeProvider('ip-api.com', { status: 'success', country: 'Japan', hosting: false, proxy: false }),
      normalizeProvider('ipwho.is', { success: true, country: 'Singapore', connection: { asn: 1 } }),
    ],
    fraud: { ok: true, score: 0 },
  });
  eq(v.level, 'warn', '国家不一致 → 有疑点');
  ok(v.notes.some((n) => /国家不一致/.test(n)), '备注点明国家不一致');
}

// ── 判定：欺诈分高 ────────────────────────────────────────────────
{
  const v = judge({
    providers: [normalizeProvider('ip-api.com', { status: 'success', country: 'US', hosting: false, proxy: false })],
    fraud: { ok: true, score: 88 },
  });
  eq(v.level, 'bad', '欺诈分 88 直接判不干净');
}
{
  const v = judge({
    providers: [normalizeProvider('ip-api.com', { status: 'success', country: 'US', hosting: false, proxy: false })],
    fraud: { ok: true, score: 40 },
  });
  ok(v.level === 'warn' || v.level === 'bad', '欺诈分 40 至少要有疑点', v.level);
}

// ── 判定：空输入 ──────────────────────────────────────────────────
{
  const v = judge({});
  eq(v.level, 'ok', '空输入不崩，也不谎称干净');
  eq(v.summary, '未知归属', '空输入 summary 有兜底');
}

// ── 分数 ──────────────────────────────────────────────────────────
ok(scoreOf({ level: 'clean', fraud: { ok: true, score: 0 }, providers: HOME }) >= 90, '干净住宅接近满分');
ok(scoreOf({ level: 'bad', fraud: { ok: true, score: 0 }, providers: DATACENTER }) <= 30, '机房低分');
{
  // 欺诈分高时分数要往下压
  const low = scoreOf({ level: 'clean', fraud: { ok: true, score: 60 }, providers: HOME });
  const high = scoreOf({ level: 'clean', fraud: { ok: true, score: 0 }, providers: HOME });
  ok(low < high, '欺诈分越高分数越低');
  ok(low >= 0, '分数不会变负');
}

// ── 汇总 ──────────────────────────────────────────────────────────
if (fails.length) {
  console.log(`\npurity.js  ❌ ${fails.length} 条失败 / 共 ${pass + fails.length} 条\n`);
  fails.forEach((f) => console.log('  ✗ ' + f));
  process.exit(1);
}
console.log(`purity.js  ✅ ${pass} 条全过`);
