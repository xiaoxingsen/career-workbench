<div align="center">

# CareerWorkbench · 岗位简历工作台

**面向真实求职闭环的桌面端个人岗位简历与职业成长工作台**

母简历资产沉淀 · 求职方向与素材隔离 · 可视化搜岗与 4 维评分视角 · 提示词中心与双路径查证 · 零乱码导出 · 受控投递台账 · 技能成长反哺

[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/Version-v0.22.0-emerald.svg)](package.json)
[![Electron](https://img.shields.io/badge/Electron-43.3-47848f.svg)](https://www.electronjs.org/)
[![Next.js](https://img.shields.io/badge/Next.js-16-black.svg)](https://nextjs.org/)
[![SQLite](https://img.shields.io/badge/Storage-SQLite%20WAL%20Local-003b57.svg)](src/lib/db)

</div>

---

## 核心理念与 A → B → C 三步求职闭环

告别在十几份 Word / PDF 之间来回复制粘贴、人工逐段勾选拼接、操作链路过深的繁琐流程。工作台从 `v0.16.0` 起重构为极简直觉的 **A → B → C** 三步桌面闭环，同时保持「硬锚点真实锁定、外部素材隔离、人工可控」原则：

1. **A · 个人资料库（`/career/master`）**
   统一拖拽上传 `.docx` / `.pdf` / `.pptx` / `.xlsx` / `.md` / `.txt` 与 `.json` 素材索引包，自动识别归类为「简历底稿」「📘 亲历项目素材」与「📙 行业参考」，同屏管理 **结构化履历底稿** 与 **项目/行业素材库**；无需强制学习或手动逐条绑定即可随时进入下一步。
2. **B · 意向采岗（`/career/discover`）**
   通过与招聘网站（BOSS直聘 / 猎聘 / 自定义渠道）参数联动的多维筛选栏（经验、学历、薪资档位、公司规模、融资阶段、求职类型、发布时效、仅企业直招）与 **多标签页内置隔离浏览器**（支持顶部标签栏、可编辑网址框、一键复制网址、快捷站点、右键菜单与自动滚动/翻页采岗），支持 5–100 条批量采集与中断停止；同时提供已采队列二次筛选排序、Shift 连选、批量收藏/忽略/拉黑企业/多选删除及一键清理空壳或拦截项，挑中岗位后一键点击 **`✨ 去 AI 定制这份简历 →`**。
3. **C · AI 简历定制（`/career/jobs` · `/career/jobs/[id]`）**
   升级为 **4 级低延迟自适应路由 · 选中即改与单条锁定 · RAG v2（RankLLM 列表精排）+ 按岗可切换 6 套 PM 文风 + GitHub 开源 `/` 斜杠技能面板的交互式 AI 简历定制 Agent 工作台（`v0.22.0`）**：
   * **4 级自适应执行路由**：纯设置切换（换模板/切尺度/切文风）与规则对比提问走 **Tier 0 本地秒答（0 次模型调用）**；纯追问与侧栏引用单条微调走 **Tier 1 单轮直出（跳过全库 RAG + 流式正文实时抽取，首字即答案）**；局部板块改稿走 **Tier 2（至多 2 轮）**，仅深度重构/跨库重选启用 **Tier 3 完整 4 轮 ReAct**。
   * **选中即改 · 逐条采用 · 单条锁定 · 侧栏引用**：支持在右侧 **`实时预览` / `在线直编` / `分屏对照`** 三种模式下直接选中或点击任意要点发起单句/单段精修（内置「✂️精简 / 🎯突出个人贡献 / 📈改成结果前置 / 🧹去AI味 / 🔢补全口径」+ 自定义微调动作），只读取该段原文与绑定证据并展示词级红绿对比，支持**逐条勾选「✓ 采用」或「✓ 采用并锁定 🔒」**；已锁定条目受代码层物理保护，整稿重写与深度重构绝不覆写；点击 **`💬 引用到对话`** 可直接挂载到左侧对话框精确联动。
   * **RAG v2 增强管线（全库双路召回 + RankLLM 列表精排）**：解除 BM25 Top-48 盲区门控，实现全库缓存向量 + BM25 真双路融合、元数据过滤（领域/含指标/排除源）、相关性低分截断、`Small-to-Big ±1` 相邻切片合并及 JD 多需求拆解子查询；插件化重排支持**零配置本地结构精排、RankLLM 滑动窗口列表重排（可直复主对话模型或 Ollama 本地）与 Cross-Encoder（SiliconFlow/Jina）**；保留多对话侧栏、多模态看图提问、50 套模板导出与定稿模拟面试。
   在底稿或定制工作室生成简历时，可以切到其他板块浏览，再返回同一份简历查看进度和结果。
4. **顶栏常驻「投递记录」抽屉 & 全量备份**
   随时在顶栏右上角滑出投递台账抽屉查看打招呼/发简历/发附件/面试进度，或一键导出/恢复 `v3` 全量便携备份包。

---

## 主要特性

### 1. 统一 AI 提示词中心 · 证据归因 · 11 类防伪红标
* **6 套内置 PM 提示词包 + 自定义扩展**：开箱提供实干去 AI 味、B 端痛点抽象、AI/Agent 评测护栏、Google X-Y-Z 极简一句流、资深取舍视角，以及 **业务/场站转产品与具身（`pm_ops_transition`）** 方案；支持在设置中自由复制、编辑、导入导出 JSON 与一键预设。
* **6 条口径与分母诚实度规则 + 3 类一线追问链**：严格分离平台总盘子与个人改动、禁止频率与粒度同变时硬算伪百分比、禁止单点实测反推节省率、区分知识规模/命中率与业务终局；针对结算对账、看板稽核与场站转具身/AI 提供不依赖 ROI 百分比的精准追问引导。
* **11 类风控红标与严重风险自动回炉**：每条提案均经过源码级诚实度防火墙检验（含数字/单位变动、范围放大、`试点 -> 已上线`、`参与 -> 主导`、`external_metric_leak` 偷渡参考素材数字、`ungrounded_claim` 无据主张及照搬 JD 原句），触发严重红标时自动回炉纠偏，且**未经人工点击接受绝不改写原文**。

### 2. 50 套模板 · 零偏旁乱码 PDF · 一键打开导出目录
* 内置全部 50 套简历模板，置顶 **「中文紧凑推荐」** 分组，支持母简历直导与岗位草稿实时排版；支持输出 PDF、Word（`.docx`）、Markdown 与图片简历（PNG）。
* 采用零康熙部首中文字体栈（`Microsoft YaHei / PingFang SC / SimHei`）并在导出阶段执行 PDF ToUnicode CMap 扫描校验，彻底解决离线导出 PDF 全选复制乱码的问题。
* 桌面端导出完成后可直接一键打开本地导出文件夹（`career-exports/`）。

### 3. 全模块插件化架构（内置预设 + 用户自定义扩展）
* **AI 模型供应商**：内置 OpenAI、DeepSeek、Anthropic、Google Gemini 预设，支持自定义添加任意 OpenAI/Anthropic/Gemini 兼容供应商（覆盖硅基流动、通义千问、智谱 GLM、Kimi、OpenRouter 与 `localhost` 本地模型免 Key 调用）。
* **求职方向、评分视角、提示词包与招聘平台**：均采用「内置预设 + 自定义增删改查/复制/重置默认」架构，并支持跨功能联动。

### 4. 本地隐私优先 · `v3` 全量迁移备份 · 覆盖升级保留数据
* **全部数据只存在本机**：桌面端数据统一保存在 `%APPDATA%\CareerWorkbench`（SQLite WAL + `jade-settings.json` + `career-exports/`），模型密钥仅存本机。
* **全量便携备份（`v3 career-workbench/bundle`）**：一键导出/恢复全部 13 张 `career_*` 业务表（含母简历修订、岗位与定稿、发现岗位、职业画像、评分视角、提示词库、方向预设、参考素材、投递队列、投递台账与技能成长），自动重映射跨账号内置 ID，排除密钥与本机绝对路径，并向下兼容 `v1`/`v2` 备份包。
* **防关窗丢稿 & 原地覆盖安装**：窗口关闭/切换前自动冲刷未保存修改；Windows NSIS 安装包支持双击原地覆盖升级，标题栏实时读取当前版本号（`v0.16.4`）。

---

## 技术栈

| 层级 | 选型 |
| :--- | :--- |
| 桌面壳与采集引擎 | Electron 43.3 + esbuild + 独立登录态内置浏览窗 |
| 前端与全栈服务 | Next.js 16 (Standalone) · React 19 · TypeScript 5 · Tailwind CSS 4 · Zustand 5 |
| 本地持久化 | SQLite (`better-sqlite3`, WAL 模式) + Drizzle ORM 0.45 |
| AI 调用 | Vercel AI SDK (`ai`, `@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/google`) |
| 文档生成与校验 | `puppeteer-core` (PDF)、`docx` (Word)、`mupdf` (PDF 解析与 ToUnicode 校验) |
| 测试与验收 | Vitest 4 + 安装载荷与隐私门禁脚本 |

---

## 快速开始（开发与打包）

> **Windows 环境双 Node 版本说明**：日常类型检查、单测、`next build` 与 `build:electron` 使用 **Node 22.22+**（如 `22.22.2` / `22.23.4`）；运行 `electron-builder` 打 NSIS 安装包请切换至 **Node 22.12.0**（一键脚本已自动处理）。

### 1. 安装依赖与开发运行

```powershell
pnpm install

# Web 开发模式
pnpm dev

# 桌面端联调（监听 Electron 主进程并在另一终端运行 pnpm dev）
pnpm dev:desktop
```

### 2. 类型检查与全量单元测试

```powershell
pnpm type-check
pnpm exec vitest run
```

### 3. 一键生成 Windows 覆盖安装包

```powershell
# 自动完成 Next.js 构建 + Electron 编译 + NSIS 打包 + 包体与隐私校验
powershell -ExecutionPolicy Bypass -File .\scripts\build-installer.ps1
```

生成的安装包位于 `release-next\CareerWorkbench-<version>-win-x64-setup.exe`，双击即可原地覆盖更新旧版本并保留已有个人简历数据。

### 4. 常用验收与隐私门禁脚本

```powershell
# 校验安装包/解包目录无私人简历、数据库与嵌套残留
node scripts/career/acceptance/verify-installer-payload.mjs --dir release-next/win-unpacked
node scripts/career/acceptance/ticket06-gates.mjs --exe release-next/CareerWorkbench-<version>-win-x64-setup.exe

# 扫描代码或交付目录无真实手机号、个人邮箱、API 密钥或敏感文件泄露
node scripts/career/acceptance/delivery-privacy-scan.mjs --root scripts/career/acceptance
```

---

## 目录结构速览

```text
├── config/                         # electron-builder 打包与校验配置
├── drizzle/migrations/             # SQLite 数据库迁移文件（最新至 0016）
├── electron/main/
│   ├── discovery/                  # 本地浏览窗岗位采集、受控投递与平台适配器注册表
│   └── ...                         # Electron 主进程、单实例锁、服务托管与更新
├── scripts/                        # 构建、一键打包（build-installer.ps1）与验收门禁脚本
├── src/
│   ├── app/[locale]/career/        # 6 个主导航页签（母简历/方向与素材/发现/岗位版本/台账/成长）+ 手动建岗/工作台
│   ├── app/api/career/             # 母简历、格式转换、画像/视角、提示词库、发现点评与投递 API
│   ├── components/career/          # 三栏工作台、可插拔新增器、匹配分析看板、去 AI 味优化器
│   ├── components/settings/        # 内置预设 + 自定义 AI 供应商与 AI 提示词库面板
│   ├── lib/career/
│   │   ├── matching/               # 统一职业画像、4 维评分视角插件与可视化聚合引擎
│   │   ├── optimizer/              # PM 口径规则、提示词汇编、查证状态机与诚实度防火墙
│   │   └── ...                     # 结构化解析、合并冲突、重排去重、渲染与 v3 迁移备份
│   └── stores/                     # Zustand 状态（settings-store / resume-store）
└── AGENTS.md                       # AI 协同开发架构约定与工程铁律
```

---

## 致谢与许可

本项目基于开源项目 [JadeAI](https://github.com/LingyiChen-AI/JadeAI) 进行深度重构与桌面化求职工作台演进，遵循 [Apache-2.0](LICENSE) 开源协议。
