# AMO 1.0.1 提交

1.0.0 已上架（`status=public`）。这是给 **1.0.1** 用的提交材料，直接抄。

---

## 上传哪个文件

```
_dist/split-proxy-dist/split-proxy-1.0.1.xpi        39.1 KB     ← 这个
_dist/split-proxy-dist/split-proxy-1.0.1-source.zip 75.3 KB     ← 只在表单问「是否用构建工具」选"是"时才传
```

版本号已经在 `manifest.json` 里写成 `1.0.1`，比商店上的 1.0.0 大，AMO 接受。

---

## What's new（Release notes，AMO 表单必填，最多 3000 字）

```
Icon update only — no functional changes.

The 1.0.0 icon was a single 48×48 SVG, downscaled by Firefox everywhere
(16px toolbar, 32px menus). Replaced with a proper size set (16/32/48/64/96/128 PNG)
and a redrawn shape: a site card on the left, splitting into a solid line to a filled
dot (proxied) and a dashed line to a hollow ring (direct). That is what the add-on does.

Rules, settings, permissions and behaviour are unchanged. Upgrading from 1.0.0 keeps
all existing settings and rules (stored in storage.local, independent of version).

Also fixed in the packaging script (no runtime effect): zip entry names used
backslashes on Windows, which the ZIP spec disallows — Firefox could fail to locate
icons. Entries are now written with forward slashes.
```

---

## 如果表单问「是否使用了代码生成 / 压缩 / 打包工具」

**答：否。**

理由：提交的 xpi 里 8 个文件与仓库 tag `v1.0.1` 的 `src/` 8 个文件逐字节一致
（SHA-256 相同），没有转译、没有拼接、没有压缩、没有代码生成。

本版相比 1.0.0 多出 6 个 PNG，那是设计时画好放进 `src/icons/` 的静态资源，
不是构建产物。

（如果已经在上一轮选了「是」并展开上传框：传 `split-proxy-1.0.1-source.zip`，
里面 `BUILD.md` 写了零依赖的打包步骤，解压后 `node test/build.mjs` 能复现出
SHA-256 相同的 xpi。）

---

## Notes to Reviewer（如果表单有这一栏）

```
No build step. The submitted package contains the 8 source files from src/ in the
public repo at tag v1.0.1, byte-for-byte identical (SHA-256 verified). This release
only replaces the icon: src/icon.svg was redrawn and six PNG sizes were added under
src/icons/. Those PNGs are hand-placed static assets, not build output.

No changes to logic, permissions, or the proxy behaviour reviewed in 1.0.0.
Still no remote code, no eval, no telemetry. The only network request remains the
optional "test egress IP" button in the popup, which fetches api.ipify.org and is
subject to the same rule engine as ordinary traffic.

Repo: https://github.com/Maybe-Zero-not-one/firefox-split-proxy (tag v1.0.1)
```

---

## 顺带建议：把 slug 改成英文

当前 slug 是 `分域代理-clash-分流`，URL 变成一长串百分号编码：

```
https://addons.mozilla.org/firefox/addon/%E5%88%86%E5%9F%9F%E4%BB%A3%E7%90%86-clash-%E5%88%86%E6%B5%81/
```

在 README、论坛、聊天里都不好复制，部分工具对非 ASCII 路径处理也不干净。

在开发者后台 → 编辑产品页 → 「附加组件网址」那栏可以改，建议 `split-proxy`
或 `firefox-split-proxy`（和 GitHub 仓库名一致）。改名后：

```
https://addons.mozilla.org/firefox/addon/split-proxy/
```

**改 slug 不影响已安装用户** —— Firefox 认的是 `guid`（`split-proxy@fxb.local`），
不是 slug。旧地址会自动重定向到新的。

⚠️ 但**别在审核过程中改**。等 1.0.1 也过了再改，或者现在就改（当前不在审核，
1.0.0 已公开）——现在改是最安全的时机。

---

## 提交后的检查

```powershell
cd firefox-addons\split-proxy
node test/amo-check.mjs split-proxy --watch     # 改了 slug 的话
node test/amo-check.mjs "分域代理-clash-分流" --watch   # 没改
```

上架后（`status=public` 且 version=1.0.1）会打印签名包地址。
拿到后用签名包再验一次安装：

```powershell
node test/verify-release.mjs <签名包路径>       # 5 条：能装、后台跑、分流生效、无报错
```
