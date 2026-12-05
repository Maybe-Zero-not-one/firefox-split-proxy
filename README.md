# 分域代理 · 让指定网站走本地 Clash

Firefox 扩展。规则内的站点走本地 Clash，其余保持直连。**只影响 Firefox，不动系统代理，也不影响其它浏览器和程序。**

仓库：<https://github.com/Maybe-Zero-not-one/firefox-split-proxy>（MIT）

**安装（推荐）**：[Firefox 附加组件商店](https://addons.mozilla.org/zh-CN/firefox/addon/firefox-split-proxy/) 一键安装 —— 无需改任何设置。

**离线安装**：[Releases](https://github.com/Maybe-Zero-not-one/firefox-split-proxy/releases/latest) 取 `split-proxy-1.1.1.xpi`（需要 `xpinstall.signatures.required=false`）。

> 三个渠道现在都是 **1.1.1**：商店、GitHub Releases、本地源码。
> 1.1.0 加了**出口 IP 纯净度检测**（点面板上的「检测纯净度」）。
>
> **1.1.1 是修 1.1.0 的启动失败**：`bg.js` 把一个函数从错误的模块 import 了
> （`isProbeHost` 实际在 `match.js`，却写成从 `purity.js` 拿），模块加载直接报
> `SyntaxError`，后台脚本整个不启动 —— 表现就是面板永远停在「读取中…」。
> 1.1.0 有用（请不要装），装 1.1.1。

```
                    ┌─ 规则内（github.com …）→ 127.0.0.1:7897 (Clash) → 出口 211.20.x.x
Firefox 请求 ───────┤
                    └─ 规则外（baidu.com …）→ 直连 → 家里宽带出口
```

## 能做到吗：能，而且已经在你这台机器上跑通了

先说清**为什么能**，这个决定了整套设计：

Firefox 的 `proxy.settings` API 是**全局**的 —— 只能设"所有请求走同一个代理"，做不了按站分流。
真正的分流只能靠 **`proxy.onRequest`**：它对**每一个请求**单独问一次"你要走哪"，我们按 URL 回答。
代价是每个请求都要过一遍 JS 回调，所以匹配逻辑必须很轻（`match.js` 全是纯函数，没有任何 IO）。

实测结果（`node test/live.test.mjs`，Firefox 160.0.1）：

| 场景 | 结果 |
|---|---|
| 规则内的 github.com | 走 Clash，1849 ms 打开 |
| 规则外的 baidu.com | 直连，**62 ms** 打开 |
| 把代理改到死端口 `127.0.0.1:1`，github 在规则内 | **失败**（`NS_ERROR_PROXY_CONNECTION_REFUSED`） |
| 同一配置下 baidu 在规则外 | **照常打开** |
| 空规则 + 默认走代理 | github 也走 Clash，能打开 |

第三、四行是关键：**规则内的站被真的送进了代理，规则外的真的没走**。这不是"看起来在跑"。

## 你机器上的现状（已探明）

| | |
|---|---|
| Clash | Clash Verge Rev，`verge-mihomo.exe` v1.19.33 |
| 混合端口 | **7897**（HTTP 和 SOCKS5 都吃，实测两种协议都能出网） |
| 外部控制 | `127.0.0.1:9097` 没监听（Verge 里 `enable_external_controller: false`），但**命名管道可用**，能查到策略组 |
| 策略组 | `国外流量`（当前 台湾 01）、`国内流量`（DIRECT）、`GLOBAL` |
| 系统代理 | **关着**（`ProxyEnable: 0`）—— 所以现在浏览器全靠直连 |
| 直连情况 | 国内站正常；`api.ipify.org` 这类**直连超时**（所以走代理才能测出口 IP） |

## 安装

Firefox 是 **release 渠道**，默认拒绝未签名扩展，两条路选一条：

### 方式 A：临时加载（最快，重启浏览器就消失）

```
about:debugging#/runtime/this-firefox
→ 临时载入附加组件 → 选 firefox-addons\split-proxy\src\manifest.json
```

适合先试试手感。缺点：每次重启 Firefox 都要重来。

### 方式 B：装 xpi 并允许未签名（长期用）

1. `about:config` → `xpinstall.signatures.required` 设为 `false`
2. `about:addons` → 右上齿轮 → 从文件安装附加组件 → 选 `firefox-addons\_dist\split-proxy-dist\split-proxy-1.1.1.xpi`

> 你机器上 `D:\Firefox` 可写（当前用户不是管理员但目录权限允许），
> 所以也可以走企业策略法（`distribution/policies.json` 里 `ExtensionSettings` 白名单），
> 那样不用改 `xpinstall.signatures.required`。缺点是改安装目录，升级 Firefox 时可能被覆盖。

## 用法

点工具栏图标 → 总开关 + 出口测试；「规则设置」打开完整配置。

规则写法（一行一条，`#` 注释）：

```
google.com                  ← 只写域名＝后缀匹配，含 www / mail 等所有子域
youtube.com
DOMAIN,x.com                ← 只要 x.com 本身，不含子域
DOMAIN-KEYWORD,openai       ← 域名里含 openai 就算
IP-CIDR,10.0.0.0/8          ← 按 IP 段（少见，本地分流一般用不上）
```

**规则匹配的是域名，不是 IP。** 这条要知道，因为它有个坑：

> 主页面走了代理，但它引用的静态资源在**别的域**（CDN），那些请求不会命中规则 → 走直连。
> 如果那个 CDN 域在国内能连，页面照样能用；如果连不上，就得把 CDN 域也加进规则。
> 实测过：给 baidu 只放行 `baidu.com` 不行，还得放行 `bdstatic.com`、`bdimg.com`，
> 否则页面主文档能开、样式脚本全挂。

## 出口 IP 纯净度检测（1.1.0 新增）

点面板上「检测纯净度」，它问 5 个来源，告诉你**现在这个节点到底能不能用**：

```
出口 IP  211.20.157.199      干净        100
Taiwan · Chunghwa Telecom Co., Ltd.
· 只有 1 家明确说"非机房"，其余没给判断 —— 别当铁证
· 欺诈分 0/100，低
经 HTTP 127.0.0.1:7897 · 欺诈分源 Low Risk · 耗时 4.8s
```

查了四件事：

| 维度 | 来源 | 为什么重要 |
|---|---|---|
| 是不是机房 IP | ip-api（hosting）、proxycheck（type） | **最硬的指标**。机房 IP 在注册、支付、流媒体风控里基本秒拒 |
| 有没有被标代理 | ip-api（proxy）、proxycheck（proxy） | 被公开收录的 IP，很多站直接拦 |
| 欺诈分 | scamalytics | 0–100，聚合风控源的历史行为 |
| 归属一致性 | 四家交叉 | 城市不一致通常是数据旧；**国家不一致**说明这个段换过手 |

### 一个必须知道的判断陷阱

**欺诈分 0 ≠ 纯净。** 实测 `8.8.8.8`（Google DNS，铁打机房）欺诈分也是 0/100。
Fraud Score 衡量的是「这个 IP 有没有干过坏事」，不是「它是不是住宅 IP」。
两个维度必须分开看 —— 扩展会分别报，不合并成一个数字糊弄过去。

### 检测请求为什么不会被你的规则带偏

面板里的 `fetch` 也会被 `proxy.onRequest` 拦一次。检测域名（`ip-api.com` 之类）不在你的
规则里，按普通逻辑会走**直连** —— 那测到的就是本机 IP，等于在测自己。

所以 `match.js` 里有一张 `PROBE_HOSTS` 表，优先级在用户规则**之前**：
检测域名永远走代理，且这个列表不写进你的规则（不会污染规则列表和统计）。

总开关关掉时，检测会**明确拒绝**而不是给个假结果：

```
⚠ 分流已关闭（全部直连）—— 现在测到的是本机 IP，不是节点 IP。先打开开关。
```

### 想关掉

设置里 `probeViaProxy: false` 可以让检测跟着普通规则走（一般是调试用）。

## 与 Clash 的关系

这个扩展**只管"哪些请求从哪个本地端口出去"**，分流到哪个节点完全由 Clash 决定：

- 扩展把 github 送进 `127.0.0.1:7897`
- Clash 按它自己的规则集（`mode: rule`）决定走 `国外流量` 组的哪个节点

所以 Clash 里那套规则**照样生效**。如果你的 Clash 规则已经把 google 分流到国外节点，扩展这边只需要
"把 google 从直连改成走 Clash"这一件事 —— 两层的职责不重叠。

**没有做的事**（也说清）：

- 不读 Clash 的订阅，不解析节点，不切节点
- 不接管系统代理、不管 TUN
- 不支持 UDP（Firefox 的 proxy API 本身不支持）

切换节点请继续用 Clash Verge 自己。想按站点切不同节点的话，得在 Clash 里加规则组，
扩展做不到（它只能选"走不走这个端口"）。

## 开发

```powershell
cd firefox-addons\split-proxy
node test/match.test.mjs     # 48 条 · 规则引擎（纯函数，0.1 秒）
node test/static.test.mjs    # 43 条 · manifest/语法/id 一致性/官方 lint（=AMO 那套）
node test/live.test.mjs      # 10 条 · 真 Firefox 装扩展 + 真分流验证（约 40 秒）
node test/build.mjs          # 打包成 _dist/split-proxy-dist/*.xpi
node test/build-source.mjs   # 打 AMO 的源码包 _dist/split-proxy-dist/*-source.zip
```

## AMO 上架状态检查

```powershell
# 查一次（401=审核中，404=slug 不存在，200+public=已上架）
node test/amo-check.mjs firefox-split-proxy

# 一直等到上架，每 5 分钟查一次
node test/amo-check.mjs firefox-split-proxy --watch

# 上架后自动把 README 和 Release 说明换成商店链接
node test/amo-check.mjs firefox-split-proxy --apply
```

`--apply` 只改 `README.md` 和 `RELEASE-NOTES-<本地版本>.md` 两处，改完要自己看 `git diff` 再提交。
想先试跑而不动真文件，用 `FX_AMO_ROOT=<副本目录>` 指向一份拷贝。
```

`live.test.mjs` 用一次性 profile，跑完删掉，不碰你日常的 Firefox。
它还会**临时构建三个变体**（改端口/改默认目标）来证明分流真的生效 —— 见文件头注释。

## 结构

```
src/
  manifest.json   MV2（Firefox 对 MV2 支持最完整，proxy API 也够用）
  match.js        规则解析与匹配 + 探测域名表（纯函数，能直接跑 Node 测试）
  purity.js       纯净度判定：多源归一、机房/代理/欺诈分、评级与评分（纯函数）
  bg.js           proxy.onRequest 决策 + 设置存储 + 纯净度检测 + 与 UI 通信
  popup.html/js   工具栏弹窗：总开关、出口测试、纯净度检测、最近走过的域
  options.html/js 规则编辑
test/
  match.test.mjs  64 条（含探测域名强制走代理）
  purity.test.mjs 65 条（多源归一、判定、分数）
  static.test.mjs 76 条（含 web-ext lint 零 error/warning）
  live.test.mjs   10 条
  build.mjs       打包
```

## 已知限制

- **只对 Firefox 生效。** 别的浏览器、别的程序照旧。
- **MV2**。Firefox 现在也支持 MV3，但 MV2 的 `background.scripts` 常驻更适合这种"每次请求都要问一次"的场景（MV3 的 service worker 会被回收，装监听要重来）。等 Firefox 真的下掉 MV2 再迁。
- **`proxy.onRequest` 每请求一次 JS 调用**。规则多了会慢一点点（几万条规则会明显）；日常几十条无感。
- **`moz-extension://` 页面在自动化里打不开**（BiDi 限制），所以 UI 用静态检查覆盖，不是真的渲染截图验证过。
- Clash 关掉时，规则内的站点会直接报 `NS_ERROR_PROXY_CONNECTION_REFUSED` —— 这是预期行为，不是 bug。
