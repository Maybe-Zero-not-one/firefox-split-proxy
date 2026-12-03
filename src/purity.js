/**
 * 出口 IP 纯净度判定（纯函数，没有浏览器 API）。
 *
 * 为什么单独一个文件：判定规则是这次改动里最容易搞错的部分，而且错了之后
 * 表现很隐蔽 —— 端口还是通的、页面还能开，只是"你以为它干净，其实不"。
 * 能单独测就够了。
 *
 * 一个核心认知（写在这里免得以后忘）：
 *   **欺诈分 0 ≠ 纯净。**
 *   Fraud Score 衡量的是"这个 IP 有没有干过坏事"，
 *   不是"它是不是住宅 IP"。
 *   实测 8.8.8.8（Google DNS，铁打机房）欺诈分也是 0/100。
 *   所以机房标记必须单独判，不能被一个漂亮的 0 分盖过去。
 */

/**
 * 国家名归一。
 *
 * 各家 API 写法不一致：有的给 "Taiwan"，有的给 "TW"，有的给 "United States"。
 * 不归一的话，同一个国家会被算成两个，凭空造出"不一致"的假警报
 * （这条在脚本版里真的踩过）。
 */
const COUNTRY_ALIASES = {
  TW: 'TW', TAIWAN: 'TW', 'TAIWAN, PROVINCE OF CHINA': 'TW', 台灣: 'TW', 台湾: 'TW',
  US: 'US', USA: 'US', 'UNITED STATES': 'US', 'UNITED STATES OF AMERICA': 'US', 美国: 'US', 美國: 'US',
  JP: 'JP', JAPAN: 'JP', 日本: 'JP',
  HK: 'HK', 'HONG KONG': 'HK', 香港: 'HK',
  SG: 'SG', SINGAPORE: 'SG', 新加坡: 'SG',
  KR: 'KR', 'SOUTH KOREA': 'KR', 'KOREA, REPUBLIC OF': 'KR', 韩国: 'KR', 韓國: 'KR',
  GB: 'GB', UK: 'GB', 'UNITED KINGDOM': 'GB', 英国: 'GB', 英國: 'GB',
  DE: 'DE', GERMANY: 'DE', 德国: 'DE', 德國: 'DE',
  CN: 'CN', CHINA: 'CN', 中国: 'CN', 中國: 'CN',
  FR: 'FR', FRANCE: 'FR', 法国: 'FR', 法國: 'FR',
  NL: 'NL', NETHERLANDS: 'NL', 荷兰: 'NL', 荷蘭: 'NL',
  CA: 'CA', CANADA: 'CA', 加拿大: 'CA',
  AU: 'AU', AUSTRALIA: 'AU', 澳大利亚: 'AU', 澳洲: 'AU',
  RU: 'RU', RUSSIA: 'RU', 俄罗斯: 'RU', 俄羅斯: 'RU',
  IN: 'IN', INDIA: 'IN', 印度: 'IN',
  BR: 'BR', BRAZIL: 'BR', 巴西: 'BR',
  TR: 'TR', TURKEY: 'TR', 土耳其: 'TR',
  VN: 'VN', VIETNAM: 'VN', 越南: 'VN',
  TH: 'TH', THAILAND: 'TH', 泰国: 'TH', 泰國: 'TH',
  MY: 'MY', MALAYSIA: 'MY', 马来西亚: 'MY',
  PH: 'PH', PHILIPPINES: 'PH', 菲律宾: 'PH',
  ID: 'ID', INDONESIA: 'ID', 印尼: 'ID', 印度尼西亚: 'ID',
};

export function normCountry(value) {
  if (!value) return null;
  const key = String(value).trim().toUpperCase();
  return COUNTRY_ALIASES[key] || key;
}

/** 判断 type 字段是不是机房。只看明确词，别把 Business 算进去（会误杀住宅宽带） */
export function isHostingType(type) {
  return /hosting|datacenter|data center|vps|cloud server|dedicated/i.test(String(type || ''));
}

/**
 * 把四家 API 的原始返回归一成同一个形状。
 *
 * 每家的字段名都不一样，而且"没判断"和"判断成否"必须区分开：
 * ip-api 会明确给 hosting:false，其余三家大多给 null。
 * 把 null 当成 false 会让结论看起来比实际更确定。
 */
export function normalizeProvider(name, data) {
  if (!data || typeof data !== 'object') return { provider: name, ok: false, error: '空返回' };
  switch (name) {
    case 'ip-api.com': {
      if (data.status !== 'success') return { provider: name, ok: false, error: data.message || '查询失败' };
      return {
        provider: name, ok: true,
        country: data.country ?? null, city: data.city ?? null, region: data.regionName ?? null,
        isp: data.isp ?? null, org: data.org ?? null, asn: data.as ?? null,
        flags: { hosting: data.hosting === true ? true : data.hosting === false ? false : null, proxy: data.proxy === true ? true : data.proxy === false ? false : null },
        kind: null,
      };
    }
    case 'ipwho.is': {
      if (!data.success) return { provider: name, ok: false, error: data.message || '查询失败' };
      return {
        provider: name, ok: true,
        country: data.country ?? null, city: data.city ?? null, region: data.region ?? null,
        isp: data.connection?.isp ?? null, org: data.connection?.org ?? null,
        asn: data.connection?.asn ? `AS${data.connection.asn}` : null,
        flags: { hosting: null, proxy: null }, kind: null,
      };
    }
    case 'ipinfo.io': {
      if (!data.ip) return { provider: name, ok: false, error: data.error?.message || '查询失败' };
      return {
        provider: name, ok: true,
        country: data.country ?? null, city: data.city ?? null, region: data.region ?? null,
        isp: null, org: data.org ?? null,
        asn: typeof data.org === 'string' && data.org.startsWith('AS') ? data.org.split(' ')[0] : null,
        flags: { hosting: null, proxy: null }, kind: null,
      };
    }
    case 'proxycheck.io': {
      // 返回形状是 { status, [ip]: {...} }，ip 是动态键
      const entry = Object.keys(data).find((k) => k !== 'status');
      const d = entry ? data[entry] : null;
      if (data.status !== 'ok' || !d) return { provider: name, ok: false, error: data.message || '查询失败' };
      return {
        provider: name, ok: true,
        country: d.country ?? null, city: d.city ?? null, region: null,
        isp: d.provider ?? null, org: d.organisation ?? null, asn: d.asn ?? null,
        flags: {
          proxy: d.proxy === 'yes' ? true : d.proxy === 'no' ? false : null,
          // 只认明确机房词。Business 是"商用宽带段"，中华电信的住宅 IP 也是 Business，
          // 算进来就会把干净 IP 判成不干净（脚本版踩过）。
          hosting: isHostingType(d.type) ? true : null,
        },
        kind: d.type ?? null,
      };
    }
    default:
      return { provider: name, ok: false, error: '不认识的来源' };
  }
}

/**
 * 汇总成结论。
 *
 * @param {object} input
 *   - providers: normalizeProvider() 的结果数组
 *   - fraud: { ok, score, band } 或 { ok:false, error }
 * @returns {{level, headline, notes, summary}}
 *   level: 'clean' | 'ok' | 'warn' | 'bad'
 */
export function judge({ providers = [], fraud = null } = {}) {
  const good = providers.filter((p) => p && p.ok);
  const notes = [];
  let level = 'clean';

  const hostingYes = good.filter((p) => p.flags?.hosting === true);
  const hostingNo = good.filter((p) => p.flags?.hosting === false);
  const proxyYes = good.filter((p) => p.flags?.proxy === true);
  const proxyNo = good.filter((p) => p.flags?.proxy === false);

  // ① 机房 IP —— 最硬的指标，先判
  if (hostingYes.length) {
    level = 'bad';
    notes.push(`被 ${hostingYes.map((p) => p.provider).join(' / ')} 标为机房或数据中心`);
  } else if (hostingNo.length === 0) {
    notes.push('没有来源给出机房判断，数据不全');
    if (level === 'clean') level = 'ok';
  } else if (hostingNo.length === 1) {
    notes.push('只有 1 家明确说"非机房"，其余没给判断 —— 别当铁证');
  }

  // ② 代理标记
  if (proxyYes.length) {
    if (level !== 'bad') level = 'warn';
    notes.push(`被 ${proxyYes.map((p) => p.provider).join(' / ')} 标为代理或 VPN`);
  } else if (proxyNo.length === 0) {
    notes.push('没有来源给出代理判断');
  }

  // ③ 欺诈分
  if (fraud?.ok) {
    if (fraud.score >= 75) {
      level = 'bad';
      notes.push(`欺诈分 ${fraud.score}/100，很高`);
    } else if (fraud.score >= 25) {
      if (level === 'clean') level = 'warn';
      notes.push(`欺诈分 ${fraud.score}/100，偏高`);
    } else {
      notes.push(`欺诈分 ${fraud.score}/100，低`);
    }
  } else {
    notes.push(`欺诈分拿不到：${fraud?.error || '未知'}`);
  }

  // ④ 国家一致性（归一后比）
  const countries = new Set(good.map((p) => normCountry(p.country)).filter(Boolean));
  if (countries.size > 1) {
    if (level === 'clean') level = 'warn';
    notes.push(`各家国家不一致：${[...countries].join(' / ')} —— 这个段可能换过手`);
  }

  const headline = {
    clean: '干净',
    ok: '基本干净（数据不全）',
    warn: '有疑点',
    bad: '不干净',
  }[level];

  // 一句能给 UI 直接显示的摘要：国家 · ISP
  const primary = good[0] || {};
  const summary = [primary.country, primary.isp || primary.org].filter(Boolean).join(' · ') || '未知归属';

  return { level, headline, notes, summary, countrySet: [...countries] };
}

/**
 * 评分（0-100，越高越干净），给 UI 做个直观的数字。
 *
 * 不是简单的 100-欺诈分：机房是硬伤，命中直接压到很低。
 */
export function scoreOf({ level, fraud, providers = [] }) {
  const good = providers.filter((p) => p && p.ok);
  const base = { clean: 100, ok: 80, warn: 55, bad: 20 }[level] ?? 50;
  let score = base;
  // 欺诈分再往下压（但别压成负）
  if (fraud?.ok && fraud.score > 0) {
    score = Math.max(0, score - Math.round(fraud.score * 0.35));
  }
  // 有库明确说非机房、非代理，加一点确定性
  const confirmed = good.filter((p) => p.flags?.hosting === false && p.flags?.proxy === false).length;
  if (confirmed >= 2) score = Math.min(100, score + 3);
  return Math.round(score);
}
