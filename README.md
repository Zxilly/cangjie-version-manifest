# cangjie-version-manifest

[仓颉编程语言](https://cangjie-lang.cn) SDK 的机器可读版本清单。

## 版本清单

[`versions.json`](./versions.json) 包含经过审核的 LTS 和 STS 版本：

```jsonc
{
  "channels": {
    "sts": {
      "versions": { /* ... */ },
      "latest": "1.1.0"
    },
    "lts": {
      "versions": { /* ... */ },
      "latest": "1.0.5"
    }
  }
}
```

独立生成的 [`nightly.json`](./nightly.json) 包含 nightly 通道数据：

```jsonc
{
  "versions": { /* ... */ },
  "latest": "1.3.0-alpha.20260822010033",
  "components": { /* ... */ }
}
```

客户端仅在操作 nightly 版本时获取 `nightly.json`，避免常规 LTS/STS 请求加载额外的版本数据。

独立生成的 [`cjcj.json`](./cjcj.json) 包含 [`cjcj`](https://github.com/cjcj-dev/cjcj) 通道数据（仅收录 `>= 0.0.2` 版本，包含各宿主与交叉编译 SDK 以及独立发布的 `stdx` 组件与校验摘要）：

```jsonc
{
  "latest": "0.0.3",
  "versions": { /* ... */ },
  "components": { /* ... */ }
}
```

每个版本下的 SDK 按工具链标识组织。原生 SDK 使用宿主平台标识：

| 标识 | 宿主平台 |
| --- | --- |
| `win32-x64` | Windows x64 |
| `darwin-arm64` | macOS Apple Silicon |
| `darwin-x64` | macOS Intel |
| `linux-arm64` | Linux AArch64 |
| `linux-x64` | Linux x64 |
| `ohos-arm64` | OpenHarmony AArch64 |
| `ohos-x64` | OpenHarmony x64 |

交叉编译 SDK 使用 `<host-platform>-<target>`，其中 `target` 保留上游发布的目标平台标识。
例如：`win32-x64-ohos`、`darwin-arm64-ios`、`linux-x64-android` 和 `win32-x64-ohos-arm32`。

每个工具链条目包含 `name`、`sha256` 和 `url`。
nightly 生成器从 Release 中读取与 SDK 同名的 `.sha256` 文件，验证摘要格式后写入清单；同一 SDK URL 已有的摘要可以复用。新发布的原生 Windows x64 ZIP 也使用官方校验文件，不再请求 Scoop 提交历史。没有可用的有效摘要时，原生 Windows 包会使本次刷新失败，不会发布空摘要。其它平台保留原有行为。

兼容历史数据：2026-09-03 至切换前（2026-12-21）的原生 Windows x64 ZIP 曾存在上游 sidecar 与下载内容不符的情况。生成器按版本、文件名和下载 URL 保留已验证的历史记录；遇到这段时间的未知 Windows 包不会信任旧 sidecar，也不会覆盖已有清单。

### 附加组件

除 `versions` 外，每个通道还包含按 SDK 版本组织的 `components`，保存以下附加组件的下载链接：

- `docs`：主文档。
- `stdx-docs`：stdx API 文档。
- `stdx`：stdx 二进制包，按归档文件中的平台标识组织。

```jsonc
{
  "channels": {
    "sts": {
      "components": {
        "1.1.0-beta.25": {
          "docs": {
            "name": "cangjie-docs-html-1.1.0-beta.25.tar.gz",
            "url": "..."
          },
          "stdx-docs": {
            "name": "cangjie-stdx-docs-html-1.1.0-beta.25.1.tar.gz",
            "url": "..."
          },
          "stdx": {
            "linux-x64": {
              "name": "cangjie-stdx-linux-x64-1.1.0-beta.25.1.zip",
              "url": "..."
            },
            "ohos-aarch64": {
              "name": "cangjie-stdx-ohos-aarch64-1.1.0-beta.25.1.zip",
              "url": "..."
            }
            /* ... */
          }
        }
      }
    }
  }
}
```

这些链接直接取自上游 Release API：`stdx` / `stdx-docs` 来自 GitCode 的 `cangjie_stdx`，
`docs` 来自 `cangjie-docs-bundle`。不同仓库的命名方式以各自发布的资产为准，不自行重建下载地址。

`stdx` 的平台标识与归档文件名保持一致，例如 `linux-x64`、`linux-aarch64`、`mac-aarch64`、
`windows-x64`、`ohos-aarch64`、`ohos-x64`、`android-aarch64`、`ios-aarch64` 和 `ios-simulator-x64`。
组件条目包含 `name` 和 `url`，仅为实际发布了附加组件的版本生成对应条目。

### Nightly 版本来源

nightly 通道基于 GitCode `Cangjie/nightly_build` Releases 中的静态资产生成。
本仓库负责发现 Release，并将发布标签映射到资产中的 SDK 版本；
客户端直接使用清单提供的下载 URL 和版本元数据。

## 自动更新

nightly 工作流与 cjcj 工作流每 6 小时运行一次，分别将 `nightly.json` 与 `cjcj.json` 直接提交到 `master`。
正式版本工作流通过 PR 更新 `versions.json` 中的 LTS/STS 及其附加组件，供人工审核。
三个工作流共用同一个并发组，分别维护各自的数据文件。
组件或 nightly 接口返回 429 时会有限退避，遵守 Retry-After；超出等待预算则保留原清单并报告失败。
抓取不完整、最新版本回退、已有平台或组件消失时拒绝覆盖。nightly 允许发布新版本时滚动淘汰最旧历史。
确认上游有意撤回的版本或组件后，需要单独审核清单变更。

### GitCode API 认证

可以在 GitHub 仓库的 **Settings → Secrets and variables → Actions** 中添加 `GITCODE_TOKEN`（可读取上述公开发布信息的最小权限 GitCode PAT）。本地运行时可用同名环境变量。未设置时保持匿名访问；设置后仅对 `https://api.gitcode.com` 的 Release API 请求发送 Bearer 认证头，不随重定向或资产下载发送。GitHub 数据源仍使用独立的 `GITHUB_TOKEN`。

## 本地使用

```bash
pnpm install
pnpm scrape:releases
pnpm scrape:nightly
pnpm update:cjcj
```

## 许可证

ISC
