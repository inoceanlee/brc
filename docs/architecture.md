# BRC 架构

## 运行形态

BRC 是单一 npm 包 `@inoceanlee/brc`，支持 Windows、macOS 和 Linux。CLI 统一管理 Relay、Traefik 和 Agent。用户通过 pnpm 全局安装，使用 `brc setup` 初始化，再用 `brc start` 和 `brc stop` 管理进程。

公网 HTTPS 入口由用户管理，通常使用 Tailscale Funnel。入口将 HTTP、MCP 和 WebSocket 转发至本机 Traefik。Relay、Traefik 管理入口和 Agent 管理入口均绑定 loopback。BRC 不管理公网域名或 Funnel 生命周期。

```text
支持远程 MCP 的聊天客户端
             |
       公网 HTTPS 入口
             |
      Traefik (127.0.0.1)
             |
             v
  Relay (HTTP/MCP/OAuth)
             ^
             | 出站 WebSocket
             |
   Agent (27 种本机工具)
   管理端口仅限本机
```

Relay 只信任一个 loopback 代理跳点（`TRUST_PROXY=loopback`）。Traefik 覆盖客户端提交的 `X-Forwarded-For`，因此伪造转发头不能改变登录限流身份。

## 代码结构

- `packages/cli/`
  - `src/cli.ts`：运行入口与对象组装。
  - `src/commands/`：命令树、参数与帮助（`parser.ts`）、配置与诊断命令、取消信号。
  - `src/core/lifecycle/`：无 I/O 的启停规则、依赖接口与编排。
  - `src/adapters/process/`：进程启动、身份核验、就绪与健康请求、启动规格。
  - `src/adapters/storage/`：生命周期锁、运行记录、清理与 Relay 数据库。
  - `src/config/`：配置路径与环境解析，配置模型和校验复用 Shared。
  - `src/core/traefik/`：版本清单、配置渲染与归档规则；`src/adapters/traefik/`：发行查询、归档解压、配置写入、流程协调与子进程运行。
  - `src/core/maintenance/`：卸载与清理策略；`src/adapters/package/`：全局包管理；`src/adapters/terminal/`：进度显示。
- `packages/relay/`：`core/auth` 保存登录限流与会话规则，`adapters/http` 承载 Express、MCP 与页面，`adapters/storage` 独占 SQLite，`adapters/transport` 管理设备连接。
- `packages/agent/`：`adapters/` 承载文件、MCP、网络、系统服务、存储、终端与传输适配；`core` 保留与 I/O 无关的规则，`core/experiments` 保存加权分流与变体判定，`core/onboarding` 保存客户端排除判定，`core/ui` 与 `core/data` 保存预览类型与数据规则，`core/types` 保存共享类型；`cli.ts` 负责入口组装。遥测适配器只保留读写与网络调用，决策规则在核心目录。
- `packages/shared/`：唯一配置模型与校验（`config/`）、统一 CLI 结果与渲染（`cli/`）、统一诊断模块（`diagnostics/`）以及受管控制与日志接口。
- `native/brc-process/`：Rust 进程身份查询器，含自有函数与资源探针。
- `deploy/traefik/`：统一代理的静态和动态配置模板。
- `scripts/`：构建（含函数插桩）、测试发现、隔离基准与发布流程。
- `tests/`：Node 单测、生命周期安全、诊断与发行流程回归。

## 配置与身份

用户数据根默认位置：Windows 为 `%LOCALAPPDATA%\BRC\`，macOS 为 `~/Library/Application Support/brc/`，Linux 为 `$XDG_DATA_HOME/brc/`。可用 `BRC_DATA_ROOT` 覆盖。唯一可编辑配置文件为 `config/brc.yaml`，使用 `brc config show/get/set/apply/path` 管理。默认值、类型和校验集中在 `packages/shared/src/config/core/settings.ts`。

Relay 使用 SQLite 保存管理员、OAuth 客户端、访问令牌和设备归属。审计默认保留 30 天、50,000 条，定期分批清理。正常重启、升级和配置应用保留这些身份。数据库缺失、归属不一致或管理员异常时，拒绝危险的自动重建；新建数据库由 `brc setup` 初始化。

## 运行诊断

诊断配置（`diagnostics.enabled`、资源采样间隔、函数快照间隔、单条记录上限、保留天数）同样定义在 `settings.ts`，并通过受管子进程环境传递到 Relay、Agent 和 Traefik 管理进程。

组件日志、插桩产生的诊断事件、函数统计、资源采样和快照统一写入数据根下的 `brc-diagnostics.sqlite`。`SqliteDiagnosticsStore` 管理写入、保留与查询。身份库与日志库保持分离。

- 日志查询：`brc diagnose logs` 按时间、级别、来源、运行标识和组件查询统一库的事件。`--json` 输出结构化记录。组件文本日志仍写入 `logs/<component>.log`，并按容量轮转。
- 启动轨迹：`brc start --timing` 在 stderr 输出阶段耗时。`brc diagnose startup` 从统一库读取最近一次启动的总时长、阶段、失败位置与未归属时间。
- 函数统计：构建期对各包自有 TypeScript 函数插桩。运行时按函数 ID 聚合调用次数、累计时长与最大时长。调用次数超过运行契约阈值后按比例抽样计时，未命中样本不读取时钟；输出标注采样率与样本数，耗时按样本估算。异常函数累加错误次数，并保存首个失败样本的消息与栈。`brc diagnose functions` 从统一库的函数统计表读取，人类输出含采样率列，窄终端整表转卡片。
- 资源统计：CLI、Relay、Agent 持续采样 CPU 时间、RSS 与堆内存。Traefik 由管理进程采样，原生进程采样周期与数据库快照写入周期分离，停止时仍写最终快照。Rust 查询器报告系统峰值。`brc diagnose resources` 区分系统峰值与采样峰值，并标出已退出、过期或缺测状态。
- 快照：受管实例的快照写入统一库。CLI 只读查询，不读取其他进程内存。函数统计表新增的采样率与样本数列通过可重入迁移补齐，历史行按全量处理；库维护按保留阈值一次批量删除，轮转只检查一次文件大小。

## 生命周期与清理

启动时先检查各服务状态，再并发启动需要启动的服务并检查健康状态。启动失败时，按已启动顺序反向回滚。停止时按服务列表相反的顺序逐个停止。`LifecycleLock.runExclusive()` 是配置变更、启停和 Traefik 切换的唯一跨进程目录锁。进程身份由 Rust 查询器或 POSIX `/proc` / `ps` 核验；归属不明时拒绝干预。清理只回收 BRC 自有失效数据，保留活跃实例与用户配置。

## Traefik 与发布

HTTP、MCP 和 WebSocket 共用单一 `PathPrefix` 路由。Traefik 二进制按运行时平台和架构匹配官方稳定版，经 SHA-256 校验后解压切换。单包发行根为 `packages/cli`；文档文件模式由 CLI package manifest 配置。

## 共享接口清单

核心模块定义能力接口，外部对接实现；入口负责创建具体对象并注入。

- `SettingsCodec`（`packages/shared/src/config/adapters/yaml-store.ts`）：配置编解码，由 `createYamlSettingsCodec` 实现，CLI 配置读写与 Agent 配置管理共用。
- `runWithFileLock`（`packages/shared/src/config/adapters/file-lock.ts`）：统一文件锁，集中重试预算，支持取消信号；共享配置锁与 Agent 配置存储调用。
- `normalizePublicUrl`、`parseDurationMs`、`suggestNearest`、`displayWidth`（`packages/shared/src/config/core/settings.ts`、`cli/core/`）：地址归一化、时长解析、拼写建议与终端显示宽度，CLI 与 Agent 共用。
- `clearProgressLine`、`PROGRESS_REFRESH_INTERVAL_MS`（`packages/shared/src/progress/core.ts`）：进度擦行与刷新间隔，CLI 进度适配器与发布脚本共用。
- `FunctionTimingOptions.samplePolicy`、`FunctionTimingEntry.sampleRate`（`packages/shared/src/diagnostics/core/functions.ts`）：高频函数抽样契约；诊断快照、SQLite 写入与 CLI 展示共用。
- `RESOURCE_SNAPSHOT_INTERVAL_*`（`packages/shared/src/config/core/settings.ts`）：资源快照周期边界，由 CLI 入口注入采样器。
- `TraefikManagerOptions.input/output`（`packages/cli/src/adapters/traefik/manager.ts`）：可选注入；未提供时管理器按路径创建默认适配器。
- `parseRelease(value, target)`（`packages/cli/src/adapters/traefik/release.ts`）：平台目标可由入口传入，未传时按当前平台解析。
- `ManagedProcessResourceSamplerOptions.snapshotIntervalMs`（`packages/cli/src/adapters/process/resources.ts`）：快照写入周期由配置注入，与采样周期分离。
- `ManagedProcessResourcePort`、`SearchExecutionPort`、`ToolHistoryStorePort`、`CleanupPort`（`packages/shared/src/contracts/ports.ts`）：受管进程、搜索、工具历史与清理端口，由对应适配器实现并在入口组装。
- `DiagnosticQueryPort`、`RelayAuditPort`（`packages/shared/src/diagnostics/core/ports.ts`）：诊断查询与 Relay 审计端口，由 `SqliteDiagnosticsStore` 实现。
## 平台验证范围

Windows x64 有完整单元测试、原生组件构建与端到端验证。Linux 与 macOS 由 CI 矩阵运行完整单元测试。原生组件构建与端到端验证仅在 Windows x64 执行。资源采样的系统峰值可用性因平台而异，未在本机验证的平台结果不外推。
