# Codex PowerTools

在 Codex 桌面客户端的左侧栏打开中文用量看板，查看今日、本周、本月的 Token 消耗和美元估值。通过本地 MCP 服务运行，无需 API Key 或第三方运行时依赖。非 OpenAI 官方产品。

## 功能

- 按日、周、月查看趋势，可切换 Token 和美元，按日期、项目、模型交叉筛选。
- 项目和模型排行支持排序。悬停查看精确值，展开明细查看输入、缓存命中、输出和推理用量。
- 读取普通 JSONL 和 Zstandard 压缩日志，增量更新本地索引，支持手动刷新、深浅色和窄面板。

## Windows 安装

需要 Git、Node.js 22.20.0 或兼容的更新版本，以及带有 Codex CLI 和 MCP Apps 侧栏支持的桌面客户端。建议先在 PowerShell 中用 `node -v` 和 `codex --version` 确认环境。把仓库放到准备长期保留的目录。

```powershell
git clone https://github.com/jackinabyss-web/CodexPowerTools.git
Set-Location CodexPowerTools
npm.cmd run build
codex mcp add codex_powertools -- (Get-Command node.exe).Source (Resolve-Path .\dist\lib\server.mjs).Path
codex mcp get codex_powertools
```

在 Codex 左侧「更多」中找到 **Codex PowerTools**，打开后可固定。首次扫描需要几秒。如果未出现，在 MCP 设置中重新启用服务。已注册开发版 `powertools_poc` 的用户请避免重复注册。新安装直接使用上面的服务入口，无需执行开发版迁移脚本。

更新时在仓库目录执行 `git pull --ff-only` 和 `npm.cmd run build`，重新启用 MCP 服务，再右键刷新侧栏应用。底部输入框由宿主控制。卸载服务可运行 `codex mcp remove codex_powertools`，本地缓存会保留。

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
