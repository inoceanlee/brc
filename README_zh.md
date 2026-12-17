# Better Remote Commander（BRC）

[English](README.md) | 简体中文

BRC 让你在 AI 聊天窗口里直接操作自己的电脑。把支持远程 MCP 的聊天端接入 BRC 后，你可以让它管理文件、运行终端命令和查看系统状态。例如，在 Gemini 的聊天端接入 BRC 后，你可以直接让它整理文件夹或运行一条命令。

BRC 基于 [shahidx0x/better-remote-commander](https://github.com/shahidx0x/better-remote-commander) 重写，支持 Windows、Linux 和 macOS。

## 它能做什么

- 读取、写入、搜索和整理电脑中的文件和文件夹。
- 在终端运行命令并管理进程。
- 查看系统信息和服务状态。
- 通过聊天端完成 OAuth 授权与设备配对，公网入口和本机权限由你控制。

## 工作原理

BRC 在本机运行三个服务。Relay 负责账号、OAuth 授权和设备配对，Traefik 负责接收公网入口转发的请求，Agent 负责完成本机操作。

公网 HTTPS 入口由你自行准备，例如 Tailscale Funnel 或 Cloudflare Tunnel。入口需要把 HTTPS 和 WebSocket 流量转发到本机 `http://127.0.0.1:13001`。BRC 不创建或管理公网隧道，Agent 也不会监听公网端口。

## 准备工作

- Windows 10/11 x64、Linux x64/arm64 或 macOS x64/Apple Silicon。
- Node.js 22.15.0 或更高版本，以及 pnpm 或 npm。
- 一个可用的公网 HTTPS 入口。
- 初始化时需要访问 GitHub，以下载并验证 Traefik。

## 快速上手

### 安装 BRC

使用 pnpm 全局安装：

```sh
pnpm add -g @inoceanlee/brc
```

或使用 npm：

```sh
npm install -g @inoceanlee/brc
```

### 初始化

```sh
brc setup
```

按提示配置管理员账号（默认 `admin`）和至少 8 位密码。初始化会创建本地配置并下载 Traefik。

### 配置公网地址

准备好公网入口后，把地址告诉 BRC：

```sh
brc config set services.publicUrl https://your-domain.example
```

只填写 HTTPS 源地址，不要附加 `/mcp`。

### 启动并配对设备

```sh
brc start
```

首次启动时，终端会显示设备验证页面和配对码。打开页面并批准配对，然后运行 `brc status` 确认 Agent 在线。

### 接入 AI 聊天端

在支持远程 MCP 的聊天端中添加服务器 `https://your-domain.example/mcp`，按提示完成 OAuth 授权即可开始使用。

## 常用命令

| 命令 | 作用 |
| --- | --- |
| `brc help` | 查看全部命令和帮助 |
| `brc start` | 启动服务 |
| `brc stop` | 停止服务 |
| `brc restart` | 重启服务 |
| `brc status` | 查看服务状态 |
| `brc logs [relay\|agent\|traefik\|cli]` | 查看组件日志 |
| `brc config show` | 查看当前配置 |
| `brc config set <key> <value>` | 修改配置并保存 |
| `brc config path` | 查看配置文件路径 |
| `brc update traefik` | 检查并更新 Traefik |
| `brc clean` | 清理过期的临时文件、日志和旧数据 |
| `brc uninstall --confirm <data-root>` | 停止服务，删除 BRC 数据和全局安装 |

`brc version`、`brc completion` 和 `brc diagnose` 等命令可通过 `brc help` 查看。

## 更新 BRC

```sh
pnpm up -g @inoceanlee/brc --latest
# 或
npm update -g @inoceanlee/brc
```

## 配置与数据

BRC 默认把配置和数据保存在以下位置：

- Windows：`%LOCALAPPDATA%\BRC\`
- Linux：`$XDG_DATA_HOME/brc` 或 `~/.local/share/brc`
- macOS：`~/Library/Application Support/brc`

通过环境变量 `BRC_DATA_ROOT` 可以修改数据根目录。配置文件位于数据根目录下的 `config/brc.yaml`，运行 `brc config path` 可以查看准确路径。服务日志保存在 `logs/`，诊断数据保存在 `data/brc-diagnostics.sqlite`。日志和诊断数据默认保留 7 天，日志总容量上限为 50 MiB，BRC 会自动清理过期数据。

## 常见问题

- **Agent 等待配对**：运行 `brc start` 会再次显示验证页面和配对码。批准配对后，运行 `brc status` 确认 Agent 在线。
- **聊天端无法连接**：先用 `brc status` 检查服务，再确认公网入口已转发到 `http://127.0.0.1:13001` 并支持 WebSocket。MCP 地址应为 `https://your-domain.example/mcp`。
- **`/mcp` 返回 HTTP 401**：未授权请求收到 401 属于正常现象。在聊天端完成 OAuth 授权即可，不要关闭 Relay 的身份验证。
- **服务启动失败**：分别查看 `brc logs relay`、`brc logs traefik` 和 `brc logs agent`。安全边界见 [SECURITY.md](SECURITY.md)。

## 卸载

**保留配置和数据：**先停止服务，再用安装时的包管理器删除 BRC。

pnpm：

```sh
brc stop
pnpm remove -g @inoceanlee/brc
```

npm：

```sh
brc stop
npm uninstall -g @inoceanlee/brc
```

**彻底卸载：**该操作会停止服务，并永久删除 BRC 数据。删除范围包括配置、数据库、日志、诊断数据和临时文件。之后会删除全局安装。运行前可以用 `brc uninstall --preview` 查看将删除的内容。

```sh
brc uninstall --confirm <data-root>
```

`<data-root>` 填写上文列出的数据根目录，或 `BRC_DATA_ROOT` 指定的路径。Windows 会在 BRC 退出后完成包卸载。如果卸载失败，按终端给出的报告路径查看原因，或使用安装时的包管理器手动删除。BRC 无法识别安装来源时，会在删除数据前停止。

## 许可协议与安全

安全规范参见 [SECURITY.md](SECURITY.md)，开源协议参见 [LICENSE](LICENSE)，第三方工具归属详见 [NOTICE](NOTICE)，技术架构见 [docs/architecture.md](docs/architecture.md)。
