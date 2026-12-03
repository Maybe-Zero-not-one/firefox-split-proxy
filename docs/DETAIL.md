# 分域代理 · 实现细节

> 交接文档（`docs\交接.md`）讲**怎么接手、怎么发版、踩过哪些坑**。
> 本文讲**代码实际怎么写的**：数据结构、决策链路、几个非直觉的取舍。
> 改代码前看交接；想不通"当初为什么这么干"时看这里。

---

## 一、为什么是 MV2

| | MV2 | MV3 |
| --- | --- | --- |
| `proxy.onRequest` | 完整支持，可**同步**返回 | 支持，但 Service Worker 会被回收，状态得从存储重建 |
| 后台形态 | 持久 background page | Service Worker，随时可能被回收 |
| Chrome 兼容 | ❌ | ✅ |

**选 MV2 的唯一理由：`proxy.onRequest` 的监听器必须同步返回决策。** 后台页常驻意味着设置能放在内存里，监听器里零 IO。MV3 下 SW 冷启动时内存状态是空的，得先异步预热，而监听器不能 `await` —— 那是一次重写，不是改个版本号。

---

## 二、`match.js`：规则的全部语义（140 行，纯函数）

### 规则对象

```js
{ kind: 'DOMAIN' | 'DOMAIN-SUFFIX' | 'DOMAIN-KEYWORD' | 'IP-CIDR', value: '转小写后的值' }
```

**没有 action 字段。** 命中就是"走代理"，不命中走 `defaultTarget`。这是两态（代理 / 直连），不是三态路由表。

### 四种 kind 的匹配语义

| kind | 写法 | 判定 | `api.example.com` | `example.com` | `notexample.com` |
| --- | --- | --- | --- | --- | --- |
| `DOMAIN` | `DOMAIN,api.example.com` | `===` | ✅ | ❌ | ❌ |
| `DOMAIN-SUFFIX` | `DOMAIN-SUFFIX,example.com` | `===` 或 `endsWith('.'+v)` | ✅ | ✅ | ❌ |
| `DOMAIN-KEYWORD` | `DOMAIN-KEYWORD,google` | `includes` | — | — | — |
| `IP-CIDR` | `IP-CIDR,10.0.0.0/8` | IPv4 段 | — | — | — |

**三个容易写错的地方：**

1. **`DOMAIN-SUFFIX` 含自身** —— 判定是 `host === value || host.endsWith('.' + value)`。只写 `endsWith` 的话 `example.com` 自己反而不命中（`'example.com'.endsWith('.example.com')` 是 false）。
2. **裸写域名默认按 `DOMAIN-SUFFIX`**（`parseRule` 末尾那条正则）。写 `github.com` 你多半想要 `gist.github.com` 也走代理。
3. **`DOMAIN-KEYWORD` 是纯 `includes`** —— `google` 能命中 `notgoogle.com`。这是它和 `SUFFIX` 的本质区别，别拿来当后缀用。

### `parseRule` / `parseRules`

```js
parseRule('DOMAIN-SUFFIX,Example.COM')  // → { kind: 'DOMAIN-SUFFIX', value: 'example.com' }
parseRule('# 注释')                      // → null
parseRule('// 注释')                     // → null
parseRule('github.com')                  // → { kind: 'DOMAIN-SUFFIX', value: 'github.com' }
parseRule('乱写的东西!!')                 // → null
```

- `KIND,value` 形式，kind 大小写不敏感，**value 一律转小写**
- 认不出来的返回 `null`（不是抛错，调用方可以据此提示）
- `parseRules` **去重**：`kind|value` 相同只留第一条

### `decideTarget(url, settings)` —— 四个分支，顺序不能乱

```js
if (settings.mode === 'direct') return 'direct'                    // ① 总开关
const host = hostOf(url)
if (!host) return 'direct'                                          // ② URL 畸形
for (const rule of settings.rules) {                                // ③ 顺序遍历
  if (matchRule(rule, host)) return 'proxy'                         //    首个命中即代理
}
return settings.defaultTarget === 'proxy' ? 'proxy' : 'direct'       // ④ 兜底
```

- ① 放最前：总开关关掉时连 host 都不用解析
- ② 解析失败退回直连，别让畸形 URL 走代理
- ③ **首个命中者胜**，不是"最具体者胜"。用户拖顺序就能改结果 —— 这是功能，不是 bug
- ④ 兜底默认 `direct`（`bg.js` 的 `DEFAULTS.defaultTarget = 'direct'`）

### 为什么整文件零 IO

`bg.js` 头注释：每个请求都要问一次，逻辑必须很轻。所以 `match.js` 里没有任何 `await`、不读存储、不碰 `browser.*` —— 这也是它能被 Node 直接测（48 条，0.1 秒）的原因。

---

## 三、`bg.js`：设置缓存与决策链路（136 行）

### 设置只有**一个**键，规则是文本

`storage.local` 里只有一个键 `settings`：

```js
{
  mode: 'proxy',            // 'proxy' 分流生效 / 'direct' 全部直连（等于关掉）
  defaultTarget: 'direct',  // 没命中规则时走哪边
  proxyHost: '127.0.0.1',
  proxyPort: 7897,          // Clash Verge 的 mixed 口
  proxyType: 'http',        // 'http' | 'socks'
  rulesText: '一行一条的文本',  // ← 规则存文本，不是数组
}
```

**`rulesText` 是原文，`rules` 数组只在内存里。** `applySettings()` 每次把文本 `parseRules()` 一遍。好处：用户在设置页编辑的就是原文，注释、空行、顺序都原样保得住。

### 为什么必须缓存进内存

`proxy.onRequest` 的监听器是**同步**的：

```js
api.proxy.onRequest.addListener((details) => {
  const target = decideTarget(details.url, settings)   // settings 是内存变量
  ...
}, { urls: ['<all_urls>'] })
```

里面 `await storage.local.get()` 就会返回 Promise，Firefox 当成"没意见"→ 回退默认行为。

**更新路径只有一条**：UI 发 `save` 消息 → `applySettings()` 更新内存 → 写回 `storage`。

**没有用 `storage.onChanged`** —— 只有一个窗口在写，多一层监听就多一个可能失效的环。

### `stats` 在内存，不持久化

```js
let stats = { proxied: 0, direct: 0, lastProxied: [], lastDirect: [] }
const RECENT_MAX = 40
```

- 重启归零。它是"这次用起来怎么样"的即时观察，不是统计报表
- 两个 `last*` 各**最多 40 条**（`unshift` 后截断）
- 不加上限会怎样：每个请求都 `unshift`，一天几万条，内存和 `get` 消息体积都会失控

### `onRequest` 里必须 try/catch

```js
try {
  ...
} catch (error) {
  console.error('[split-proxy] onRequest 出错，退回直连:', error)
  return DIRECT
}
```

**这里抛异常会让那个请求直接失败**，比"走错路"严重得多。任何意外都退回直连：错误代价从"页面打不开"降到"该翻墙的没翻"。

### SOCKS 要带 `proxyDNS`

```js
if (type === 'socks') entry.proxyDNS = true
```

不加的话 DNS 在本地解析：一是暴露你要访问什么，二是可能解析出被污染的地址。

### 出口测试

UI 发 `test` 消息 → bg 用当前设置 `fetch('https://api.ipify.org?format=json')` → 返回出口 IP。

**扩展里的 fetch 自动受 `proxy.onRequest` 影响**，所以这个测试真走的是用户配的那条路，不用（也不能）手动指定代理。

### 消息协议

| `msg.type` | 作用 |
| --- | --- |
| `get` | 返回 `{ settings, stats }` |
| `save` | `patch` 合并 → 解析 → 落盘 → 返回新 settings |
| `reset` | 回到 `DEFAULTS` |
| `resetStats` | 清计数和最近列表 |
| `test` | 发一次真请求，返回出口 IP 或错误 |

处理是异步的（`respond` 后面 `return true`），因为 `save` / `test` 要 `await`。

---

## 四、图标生成链路

```
src\icon.svg
    ↓ test\make-icons.mjs 的 page 子命令
浏览器 canvas 渲染 512×512 → PNG base64
    ↓ 落盘
design\icon-512.png
    ↓ Pillow（LANCZOS）
src\icons\icon-{16,32,48,64,96,128}.png
```

**为什么不用 Pillow 直接画 SVG**：本机没有 cairosvg / svglib / inkscape / imagemagick，Pillow 也不内置 SVG 渲染。

**为什么不手写每个尺寸**：实测用 Pillow 复刻 SVG 会把那段三段分支画成斜线（几何参数抄错一点就走样）。从 512 降采样更忠于源图。

**为什么 512 而不是更大**：16px 从 512 降采样已经足够锐利；再大对 16px 没帮助，LANCZOS 的核反而更大、边缘更糊。

**canvas 那个坑**：用 `<img src="data:image/svg+xml...">` 再 `drawImage`，导出的 PNG **会带白底**（实测四角 `(255,255,255,255)`）。要么确保 SVG 本身透明并在 canvas 上直接画，要么导出后做一次 alpha 校正。

`design\amo-icon-512.png` 是这条链路的产物，给 AMO 的 Add-on icon 用 —— 它和 `manifest.icons` 是两个独立字段（见交接文档第十节坑 #4）。

---

## 五、打包的两个硬约束

### 1. entry 名必须正斜杠

```powershell
# 错的（Windows 上 entry 变成 icons\icon-16.png）
[System.IO.Compression.ZipFile]::CreateFromDirectory($src, $zip)

# 对的（自己算 entry，统一成 /）
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $full, 'icons/icon-16.png')
```

zip 规范 APPNOTE 4.4.17.1 规定分隔符是 `/`。Firefox 按规范解析，反斜杠可能被当成文件名的一部分 → 图标路径找不到。

**症状特别隐蔽**：扩展能装、功能能用、只有图标不显示。肉眼看不出来，得解压看 entry 名。

### 2. 临时文件同盘

```js
const tmp = path.join(DIST, `.tmp-${Date.now()}.zip`)   // ✅ 同目录
const tmp = path.join(os.tmpdir(), 'x.zip')             // ❌ 跨盘 rename → EXDEV
```

`fs.rename` 在同一文件系统内是原子的；跨盘（C: → D:）会 `EXDEV`。打包最后一步是 `rename(tmp, out)`，所以临时文件必须在 `out` 同目录。

### 3. 只打 `src\`

`build.mjs` 从 `src\` 递归收集，`test\` / `design\` / `docs\` 天然进不去。这条靠目录结构保证，不靠排除列表 —— 排除列表会漏。

---

## 六、三个刻意的取舍

### 只做两态：走代理 / 直连

`match.js` 头注释写明：只做两态，**不做 UDP、不做 TUN，也不需要理解 Clash 的 205 个节点**。

所以规则没有 action 字段。要做"某站强制直连（哪怕默认是代理）"得改数据结构 —— `decideTarget` 的 ③ 步要从 `return 'proxy'` 变成 `return rule.action`，并补默认值。不是加个字段就完事。

### 不做规则订阅

保持"设置只在这台机器、不发任何请求"。代价是规则手工维护；好处是没有隐私问题、没有订阅失效、没有"远端给了条黑规则"的风险。

加订阅必须**同时**改三处：`data_collection_permissions`（从 `none` 改成声明网络访问）、AMO 的隐私政策、README 的说明。少一处审核会退。

### IPv6 的 CIDR 不实现

`ipv4ToInt` 遇到非 IPv4 返回 `null`，`ipInCidr` 随之返回 `false`。

本地分流用不上；写一个只覆盖一半的 IPv6 匹配**比不写更危险** —— 用户会以为它管用。

---

## 七、纯净度检测（1.1.0）

### 检测请求必须强制走代理

这是整个功能的地基。面板里的 `fetch` 也会被 `proxy.onRequest` 拦一次，
而 `ip-api.com` 这类域名不在用户的规则里 → 走**直连** → 拿到本机 IP。

于是"检测"变成了"测自己"，而且**结果看起来完全正常** —— 有个 IP、有归属、
有分数，只是那个 IP 不是节点的。这种失败最难发现。

解法是 `match.js` 里的 `PROBE_HOSTS`：

```js
if (s.probeViaProxy !== false && isProbeHost(host)) return 'proxy';
```

三条设计约束：

1. **优先级在用户规则之前**。放后面的话，用户一条 `DOMAIN-KEYWORD,ip` 就能把探测
   打回直连。
2. **不写进用户规则**。塞进去会污染规则列表和统计，用户点开设置会看到一堆不认识的域名。
3. **`probeViaProxy` 缺省为 true**。老配置升级上来没有这个字段，要默认开。

### 两条反直觉的判定规则

**① 欺诈分 0 ≠ 纯净。**

`Fraud Score` 衡量的是"这个 IP 有没有干过坏事"，不是"它是不是住宅 IP"。
实测 `8.8.8.8`（Google DNS，铁打机房）欺诈分也是 `0/100`。
所以机房标记必须**单独判**，不能被一个漂亮的 0 分盖过去。

代码里体现为 `judge()` 先判 hosting，再判 proxy，最后才看 fraud —— 顺序不能换。

**② `Business` 不是机房。**

中华电信的住宅 IP（`211.20.157.199`）在 proxycheck 里 `type: "Business"`。
"商用宽带段"和"数据中心"不是一回事。第一版把 business 算进机房，结果干净 IP 被判成
"不干净"，已改回只认 `hosting|datacenter|vps|cloud server|dedicated`。

### null 和 false 必须分开

四家里通常只有 `ip-api` 会明确给 `hosting: false`，其余返回 null（没这个字段）。

```js
flags: { hosting: data.hosting === true ? true : data.hosting === false ? false : null }
```

如果把 null 当成 false（`!!data.hosting`），结论会看起来比实际更确定。
UI 上要如实说：

```
· 只有 1 家明确说"非机房"，其余没给判断 —— 别当铁证
```

### IPv6 出口

直连实测发现本机出口是 IPv6（`2409:...`），而 `ip-api.com` **只有 IPv4 查询接口**。
不特殊处理的话那一家必然失败，用户会看到一条看不懂的错误。

现在 `PROBE_SOURCES` 上标 `ipv4Only: true`，检测时遇到 IPv6 出口直接标
"该来源只支持 IPv4，当前出口是 IPv6"，不发那个注定失败的请求。
探测出口 IP 时也优先用 `api4.ipify.org` 拿 IPv4。

### 并发

面板上连点会同时进来好几个检测，每个打 5 个接口，很容易撞 `ip-api` 的 45 次/分钟限制。
`purityInFlight` 让同一个 promise 复用：

```js
if (!purityInFlight) {
  purityInFlight = runPurityCheck().finally(() => { purityInFlight = null; });
}
respond(await purityInFlight);
```

### 总开关关掉时明确拒绝

```js
if (settings.mode === 'direct') {
  return { ok: false, error: '分流已关闭（全部直连）—— 现在测到的是本机 IP，不是节点 IP。先打开开关。' };
}
```

这里不能"照样测"：那时候所有请求都直连，测出来的是家里的宽带 IP，
结论（干净/不干净）对节点毫无意义，但用户看不出来。

---

## 八、测试为什么这么分层

| 层 | 耗时 | 守住的东西 | 会因为什么变红 |
| --- | --- | --- | --- |
| `static.test.mjs` | 1 秒 | manifest 结构、文件引用、语法、id 一致性、消息名配对、`web-ext lint` | 改文件忘了改引用 |
| `match.test.mjs` | 0.1 秒 | 四种 kind 的匹配语义、去重、四个决策分支、探测域名强制走代理 | 改规则逻辑 |
| `purity.test.mjs` | 0.1 秒 | 多源归一（null≠false）、机房/代理判定、国家归一、评级、评分 | 改判定逻辑 |
| `live.test.mjs` | 40 秒 | 端到端分流行为 | **Firefox 版本、proxy API 行为** |

前三层是"我写的逻辑对不对"，第四层是"Firefox 还认不认我这套"。

**第三层不能省**：`proxy.onRequest` 的行为在 Firefox 大版本间变过。前两层全绿、第三层红的唯一原因就是 API 变了。

**第三层不能断言"应该失败"**：代理不通时 Firefox **回退直连**（实测四种死法页面都能打开，见交接文档第四节），这是浏览器行为不是 bug。测试要断言"假代理收到了什么"，不是"页面打不开"。

---

## 九、文件职责一句话表

| 文件 | 一句话 |
| --- | --- |
| `src\manifest.json` | 身份与权限。改 permission 要同步 README 和 AMO 隐私政策 |
| `src\match.js` | 规则的全部语义（解析 + 匹配 + 决策）+ 探测域名表。纯函数，零 IO，改了跑 64 条 |
| `src\purity.js` | 纯净度判定：多源归一、机房/代理/欺诈分、国家归一、评级与评分。纯函数，改了跑 65 条 |
| `src\bg.js` | 缓存设置 + 逐请求决策 + 计数 + 消息协议 + 检测编排。**不放业务规则** |
| `src\popup.js` | 开关、出口测试、纯净度检测、看最近走过的域 |
| `src\options.js` | 规则文本编辑（存原文），写 `storage` 后靠消息让 bg 更新内存 |
| `test\build.mjs` | 只打 `src\`，逐文件 entry，产物进 `..\_dist\split-proxy-dist\` |
| `test\purity.test.mjs` | 判定逻辑（含 null≠false、Business≠机房 两条反直觉规则） |
| `test\live.test.mjs` | 一次性 profile + BiDi + 记录型假代理 |
