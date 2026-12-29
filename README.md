# Codex PowerTools

在 Codex 桌面客户端的左侧栏打开中文用量看板，查看今日、本周、本月的 Token 消耗和美元估值。通过本地 MCP 服务运行，无需 API Key 或第三方运行时依赖。非 OpenAI 官方产品。

## 功能

- 按日、周、月查看趋势，可切换 Token 和美元，按日期、项目、模型交叉筛选。
- 项目和模型排行支持排序。悬停查看精确值，展开明细查看输入、缓存命中、输出和推理用量。
- 读取普通 JSONL 和 Zstandard 压缩日志，增量更新本地索引，支持手动刷新、文本选中复制、深浅色和窄面板。

## 用 AI 安装

复制下面整段提示词，发给能在本机执行终端命令的 Codex 或其他 AI 编程助手。首次安装和后续更新都可以使用这段提示词。

```text
请在我的电脑上安装或更新 Codex PowerTools，让我能从 Codex 桌面客户端的左侧栏打开用量看板。
仓库地址为 https://github.com/jackinabyss-web/CodexPowerTools.git

1. 检查 Git、Node.js（至少 22.20.0，支持 Zstandard）和 Codex CLI 是否可用。缺少工具时停止并告诉我缺什么，不要自行安装全局依赖。
2. 用 codex mcp list 检查已有注册。如果发现开发版 powertools_poc、同名服务指向其他程序或注册状态无法确认，先问我，不要删除、覆盖或重复注册。
3. 首次安装时，将仓库克隆到用户主目录下的 CodexPowerTools 文件夹。更新时沿用已有安装位置。若目标目录已存在，确认它是上述仓库的根目录、origin 地址正确且工作区干净，再执行 git pull --ff-only。检查或拉取失败就停止，保留现有文件。
4. 进入已确认的仓库根目录，运行 node scripts/build.mjs 构建。确认 dist/lib/server.mjs、dist/panel.html 和 dist/pricing/pricing.json 均存在且非空。任何一步失败都不要继续注册。
5. 仅在首次注册时执行 codex mcp add codex_powertools -- "<Node 可执行文件绝对路径>" "<仓库内 dist/lib/server.mjs 的绝对路径>"。请先解析并替换两个路径，保留引号。更新已有服务时保留原配置，不要先删除再添加，不要直接改写 config.toml。
6. 用 codex mcp get codex_powertools 核对启动命令、入口路径和启用状态。告诉我安装路径、验证结果，以及如何在侧栏打开和固定看板。不要自动重启客户端，不要输出密钥或完整配置。
```

### 打开看板

在 Codex 左侧「更多」中找到 **Codex PowerTools**，打开后可固定。首次扫描可能需要几秒。更新后，在 MCP 设置中重新启用该服务，再右键点击左侧的 **Codex PowerTools**，选择「刷新」。

如需卸载，可以告诉 AI「请仅移除 Codex PowerTools 的 `codex_powertools` 服务注册，保留项目文件、本地缓存和其他 MCP 服务」。

## 数据与计价

默认读取 `CODEX_HOME` 下的 `sessions` 和 `archived_sessions`。未指定时使用用户目录下的 `.codex`。索引和偏好默认保存在 Windows 的 `%LOCALAPPDATA%\CodexPowerTools`，可用 `POWERTOOLS_DATA_DIR` 覆盖。界面使用本机时区，周一为一周起点。

看板只覆盖本机可读的用量事件。索引含项目路径、模型名和用量等信息，请勿公开个人索引或真实日志。插件在本地解析日志，通过 MCP 将统计结果提供给宿主。

美元值按 [本地价目表](pricing/pricing.json) 的 Standard 档估算，不能作为实际账单或订阅额度。未知价格单列为未估价。可对照 [OpenAI API 定价](https://developers.openai.com/api/docs/pricing/) 更新价目表后重新构建。

## 开发与验证

```powershell
npm.cmd run build
npm.cmd test
```

完整测试需要 Windows 上安装 Chrome 或 Edge，用于运行无头模拟宿主。使用合成数据在浏览器预览时，在仓库内执行以下命令，打开终端输出的本机地址。示例目录需事先不存在，按 Ctrl+C 停止。

```powershell
node fixtures/make-sample.mjs work/demo
node scripts/host-sim.mjs --codex-home work/demo --data-dir work/demo-cache
```

`src/` 包含解析、去重、索引、计价及 MCP 协议。界面位于 `web/`，构建产物生成到 `dist/`。测试中的旧版侧栏源码仅用于隔离验证迁移和回滚。
