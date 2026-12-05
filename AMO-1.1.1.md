# AMO 1.1.1 提交

> ⚠️ **这一版是为了修 1.1.0 的启动失败**。商店上现在的 1.1.0 后台脚本起不来，
> 面板永远停在「读取中…」，分流实际也没生效。1.1.1 要尽快覆盖它。

**已确认商店上那版确实是坏的**，不是推测 —— 我把 AMO 签名的 1.1.0 下载下来解出 `bg.js`：

```
signed xpi  https://addons.mozilla.org/firefox/downloads/file/5349377/firefox_split_proxy-1.1.0.xpi
sha256      ccb73550e2db283e351f21e98f47b242760d67a610495fff3a5bf9d52733cee3
size        59130 bytes

里面的 bg.js：
  import { decideTarget, parseRules, hostOf } from './match.js';
  import { normalizeProvider, judge, scoreOf, isProbeHost } from './purity.js';
                                                               ↑ 这个模块没有它
```

商店显示周下载 6、日均活跃 3。这些人现在都在用一个后台起不来的版本 ——
所以这是**紧急修复**，不是常规小版本。

提交前状态（2026-12-05）：

| 项 | 值 |
| --- | --- |
| 商店当前版本 | `1.1.0`，`status: public`，**已确认启动失败** |
| 本地待提交 | `1.1.1` |
| GitHub | `main` = `e7351b0`，tag `v1.1.1`，Release 已发 |
| 权限变化 | **无**（`proxy, storage, <all_urls>, tabs` 与 1.0.1 完全一致） |
| 商店 slug | `firefox-split-proxy`（注意不是 `split-proxy`） |

---

## 上传哪个文件

```
_dist/split-proxy-dist/split-proxy-1.1.1.xpi        48.5 KB     ← 这个
_dist/split-proxy-dist/split-proxy-1.1.1-source.zip 94.9 KB    ← 只在表单问「是否用构建工具」选"是"时才传
```

绝对路径：

```
D:\Deepseek Harness\Projects\杂\firefox-addons\_dist\split-proxy-dist\split-proxy-1.1.1.xpi
```

SHA-256（提交后对账用）：

```
F244A790C808793A00FE61CD6B2380660AA89452754D4108A97A8E50EEF6936B
```

包内 15 个文件与仓库 tag `v1.1.1` 的 `src/` **逐字节一致**（已用字节级比较验证，不是只看长度）。

---

## What's new（Release notes，AMO 表单必填，最多 3000 字）

**建议填英文**（AMO 审核员主要看英文，中文版可以放下面当补充）：

```
Urgent fix for a startup failure in 1.1.0, plus a new egress IP purity check.

## Startup fix (why this release exists)

1.1.0 shipped with a wrong import in the background script:

    import { ..., isProbeHost } from './purity.js'

isProbeHost is actually exported by match.js, so module evaluation threw
SyntaxError and the ENTIRE background script never started. Consequences:
proxy.onRequest never registered (splitting did not work at all) and
runtime.onMessage never registered (the popup got no answer, so it sat on
"loading" forever with no error shown).

This means the currently published 1.1.0 does not work for anyone who
installed it. 1.1.1 corrects it, so please prioritise this review if possible.

The popup also now has an 8-second timeout on messaging and reports
"background script not responding" instead of hanging silently.

## New: egress IP purity check (added in 1.1.0, now actually reachable)

The popup can query four public IP-intelligence services about the current
proxy exit IP and report: whether it is a datacenter IP, whether it is
publicly flagged as a proxy/VPN, a fraud score, and whether the geo data
from different providers agrees.

## Privacy: what the new feature sends

When the user clicks "check purity", the add-on sends the exit IP address
(obtained from api.ipify.org) to these endpoints as a URL path segment:

  http://ip-api.com/json/<ip>
  https://ipwho.is/<ip>
  https://ipinfo.io/<ip>/json
  https://proxycheck.io/v2/<ip>
  https://scamalytics.com/ip/<ip>

No cookies, no identifiers, no request body, nothing else. The IP queried is
the user's own proxy exit IP - the same address those services would see
anyway if the user visited their website. The check is entirely manual
(user clicks a button); there is no automatic or background request.

These requests are routed through the configured proxy on purpose. Without
that, the check would measure the local ISP address instead of the proxy,
which would make the result meaningless.

## Unchanged

Permissions are identical to 1.0.1: proxy, storage, <all_urls>, tabs.
No new permissions were requested.

No remote code, no eval, no telemetry, no analytics. All matching logic is
local pure functions (match.js / purity.js).
```

中文补充（如果表单允许或你想写中文）：

```
紧急修复 1.1.0 的后台启动失败，同时带上出口 IP 纯净度检测。

1.1.0 里 bg.js 写成 `import { isProbeHost } from './purity.js'`，而它实际由
match.js 导出。模块加载直接 SyntaxError，整个后台脚本不启动 —— 分流没生效，
popup 发消息也没人应答，所以界面永远停在「读取中」，连错误都显示不出来。

也就是说，商店上现在这版 1.1.0 对所有安装者都是不能用的。1.1.1 修掉它，
若时间允许请优先审核。

顺带加了 8 秒超时，后台没响应时会明确报错而不是静默卡住。

纯净度检测：点按钮后把当前代理出口 IP 发给 4 家公开的 IP 情报服务，
查是不是机房 IP、有没有被标代理、欺诈分、归属一致性。只发 IP 本身，
不带 cookie、不带标识、不带请求体。纯手动触发，没有后台自动请求。
这些请求会故意走你配置的代理，否则测到的是本机地址，结果没意义。

权限没有任何变化。
```

---

## 如果表单问「是否使用了代码生成 / 压缩 / 打包工具」

**答：否。**

理由（已验证）：提交的 xpi 里 **15 个文件**与仓库 tag `v1.1.1` 的 `src/` 15 个文件
**逐字节一致**（字节级比较，不是只看长度）。没有转译、没有拼接、没有压缩、没有代码生成。

打包只用 `Compress-Archive` 同级的 `ZipFile.CreateEntryFromFile`（零依赖），
`BUILD.md` 写了复现步骤。

> 如果已经在上一轮选了「是」并展开上传框：传 `split-proxy-1.1.1-source.zip`，
> 解压后 `node test/build.mjs` 能复现出字节相同的 xpi。

---

## Notes to Reviewer（如果表单有这一栏）

```
This release primarily fixes a startup crash introduced in 1.1.0.

In 1.1.0, src/bg.js imported isProbeHost from './purity.js', but that function
is exported by './match.js'. Module evaluation therefore failed with a
SyntaxError and the background script never executed: proxy.onRequest and
runtime.onMessage were never registered. The popup showed a permanent "loading"
state with no error, because browser.runtime.sendMessage does not reject when
the background is absent - the promise simply never settles. 1.1.1 corrects the
import and adds an explicit 8s timeout in the popup so this class of failure is
visible instead of silent.

Reviewer-relevant details for the network access:

1. No new permissions. manifest permissions are unchanged from 1.0.1
   (proxy, storage, <all_urls>, tabs).

2. The four IP-intelligence lookups are user-initiated only. They run when the
   user clicks "check purity" in the popup. There is no timer, no background
   polling, no startup request. If the user never clicks, no such request is
   ever made.

3. What is transmitted is the exit IP address as a URL path segment, plus a
   standard User-Agent added by curl/fetch. No cookies, no custom headers with
   identifiers, no request body, no persistent identifier of any kind.

4. The IP sent is the user's own proxy exit IP. These services would receive the
   same address anyway if the user opened their website through the proxy.

5. These requests intentionally go through the user's configured proxy. Their
   purpose is to characterise that proxy's exit IP; measuring the direct
   connection instead would produce a misleading result. A setting
   (probeViaProxy) exists to turn this behaviour off.

6. The add-on sends nothing anywhere on its own. The only automatic network
   activity remains the proxy routing decisions themselves - the extension never
   opens a connection by itself except when the user presses "test" or
   "check purity".

7. No remote code, no eval, no telemetry. match.js and purity.js are pure local
   functions with no I/O.

Repo: https://github.com/Maybe-Zero-not-one/firefox-split-proxy (tag v1.1.1)
Changes since 1.0.1: https://github.com/Maybe-Zero-not-one/firefox-split-proxy/compare/v1.0.1...v1.1.1
```

---

## ⚠️ 提交前必须改一处产品页文案（否则审核一定卡）

我查了商店上现在的描述，里面写着：

```
所有数据都留在本机，不发往任何服务器。扩展本身不联网 —— 唯一一次网络请求
是你在弹窗里点"测一下出口"时，它去请求 api.ipify.org 看出口 IP。
```

**这句从 1.1.0 起就不成立了。** 纯净度检测会向这些域名发请求：

```
取出口 IP（先用 api4，失败才退到别的）
  api4.ipify.org          首选，强制 IPv4
  api.ipify.org           备选
  www.cloudflare.com/cdn-cgi/trace   备选
  ifconfig.me             备选

查这 4 家情报（必定全部查一遍）
  ip-api.com              机房/代理标记
  ipwho.is                归属
  ipinfo.io               归属
  proxycheck.io           代理标记
  scamalytics.com         欺诈分
```

同一页上写着"不发往任何服务器 / 扩展本身不联网"，而代码里有这些请求 ——
这是审核最容易抓的矛盾，也是唯一真正可能把这个版本卡住的地方。

**改法：把那段"关于隐私"换成下面这段**（开发者后台 → 编辑产品页 → 描述）。

---

## 产品页描述里要替换的那段

英文版（如果描述是英文，按你现在的语言改）：

```
Privacy
────────
Everything else stays on your machine. The add-on does not collect statistics,
does not phone home, and does not track you.

It makes exactly two kinds of network request, both only when you click:

1. "Test egress" — fetches api.ipify.org to show your current exit IP.

2. "Check IP purity" — sends that exit IP (as a URL path segment only) to
   ip-api.com, ipwho.is, ipinfo.io, proxycheck.io and scamalytics.com, to find
   out whether the IP is a datacenter address, whether it is publicly flagged as
   a proxy/VPN, and a fraud score.

Nothing else is transmitted: no cookies, no account data, no stable identifier,
no request body. If you never click, no such request is ever made.
```

中文版（对应你现在的中文描述）：

```
关于隐私
──────────
除下面这两种测试之外，所有数据都留在本机。不收集统计、不上报、不跟踪你。

扩展只会在你手动点击时发出两类请求：

1. 「测一下出口」—— 请求 api.ipify.org，显示当前出口 IP。

2. 「检测纯净度」—— 把那个出口 IP 作为 URL 路径分别查询 ip-api.com、
   ipwho.is、ipinfo.io、proxycheck.io、scamalytics.com，判断它是不是机房 IP、
   有没有被公开标记为代理、以及欺诈分。

除此之外不发送任何东西：不带 cookie、不带账号信息、不带可识别你的标识、
不带请求体。不点这两个按钮，一个请求都不会发。
```

> 另外那句「扩展本身不联网」也要去掉 —— 它现在有两处联网行为，
> 说"不联网"是错的。改成「扩展不主动联网，只在你点击时发起上述查询」。

---

## 一条必须提前想好的问答

审核员很可能会问：**「为什么要把 IP 发给第三方？这算不算数据收集？」**

准备好的回答：

> 那是这个功能的全部内容 —— 判断一个出口 IP 干不干净，必须问专门做这件事的数据库，
> 没有本地办法能知道"这个 IP 有没有被标记成机房"。发出去的就是那个 IP 本身，
> 没有任何附加信息。
>
> 如果你在浏览器里直接打开 ipinfo.io，你的 IP 同样会到它那里，而且还会带上 cookie。
> 这里发得更少：一次 GET，路径里只有 IP，没有 cookie、没有指纹。
>
> 功能是手动触发的。不点按钮，一个请求都不会发。

---

## 提交后的检查

```powershell
cd firefox-addons\split-proxy
node test/amo-check.mjs firefox-split-proxy --watch
```

上架后（`status=public` 且 `version=1.1.1`）会打印签名包地址。
拿到签名包后**一定要再验一次**，因为这次的教训就是「包能装上 ≠ 能跑」：

```powershell
node test/verify-release.mjs <签名包路径>
```

或者直接装进一个临时 Firefox 实例看面板能不能读出状态（不是「读取中」）。
这一步不能省 —— 1.1.0 就是栽在这儿。

---

## 提交清单（照打勾）

**先改产品页，再传包**（顺序别反 —— 描述里的矛盾比包本身更容易卡审核）：

- [ ] **改产品页描述里「关于隐私」那段** —— 现在写着"不发往任何服务器 / 扩展本身不联网"，
      和代码里 5 个查询域名矛盾。换成第 2 节那两段之一
- [ ] 上传 `split-proxy-1.1.1.xpi`（SHA-256 `F244A79…936B`）
- [ ] What's new 填英文那段（或中英都填）
- [ ] 「是否用构建工具」选 **否**
- [ ] Notes to Reviewer 填上（第 2/3/5 条是审核最关心的）
- [ ] 提交后 `node test/amo-check.mjs firefox-split-proxy --watch` 盯着
- [ ] 过审后下载签名包 → `verify-release.mjs`
- [ ] 装进真实 Firefox，确认面板**不是**「读取中」
