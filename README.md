<div align="center">

# CareerWorkbench · 岗位简历工作台

**面向真实求职闭环的桌面端简历与职业成长工作台**

母简历资产沉淀 · JD 靶向筛选 · 去 AI 味多风格润色 · 零乱码导出 · 投递台账与面试复盘 · 技能成长反哺

[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)
[![Version](https://img.shields.io/badge/Version-v0.2.2-emerald.svg)](package.json)
[![Electron](https://img.shields.io/badge/Electron-43.3-47848f.svg)](https://www.electronjs.org/)
[![Next.js](https://img.shields.io/badge/Next.js-16-black.svg)](https://nextjs.org/)
[![SQLite](https://img.shields.io/badge/Storage-SQLite%20WAL%20Local-003b57.svg)](src/lib/db)

</div>

---

## 核心理念与工作闭环

告别在十几份 Word / PDF 之间来回复制粘贴、简历越改越乱、投完就忘的求职流程。工作台把一次求职拆成一条清晰的本地闭环：

1. **母简历（`/career/master`）**
   导入你过往的多份 `.docx` / `.pdf` / `.md` / `.txt` 简历或项目材料，自动合并经历、记录来源出处，并列出时间/职称/数字冲突供你逐项核准；所有后续岗位稿件都从这份经过核实的个人经历库里选材。
2. **新建岗位 & 岗位版本（`/career/new` · `/career/jobs`）**
   粘贴目标岗位 JD，自动拆解「硬性要求 / 职责 / 加分项」；进入三栏平铺工作台：**左栏选经历素材｜中栏看 JD 逐句匹配与 AI 提案｜右栏实时预览 50 套模板并导出**。
3. **投递台账（`/career/applications`）**
   记录每个岗位的投递状态（待投递 → 已投递 → 筛选 → 一面 → 二面 → HR → Offer → 已结束）、关联定稿版本、面试卡点与暴露的短板技能。
4. **技能成长闭环（`/career/growth`）**
   自动汇总目标岗位 JD 高频缺口与面试复盘短板并按重要度排序；学完一项新技能或完成一个 Demo 后一键导入母简历，AI 可结合岗位要求生成**包含过往履历融合在内的更新提案**供你审核。

---

## 主要特性

### 1. 去 AI 味 · 拒绝盲改 · 风险红牌把关
* **新增/已有工作经历多风格润色**：在母简历页直接支持 **大白话干练 / 结果优先 / STAR 复盘 / 资深视角 / 精简一句** 5 种风格一键优化，Prompt 内置强约束禁用“赋能、抓手、闭环、沉淀、矩阵”等 AI 套话。
* **人审把关的改写提案卡**：批量或单句 AI 改写永远先进入待审卡片，自动检查数字与单位变动、否定词反转、范围放大、`试点 -> 已上线`、`参与 -> 主导`、`团队 -> 个人` 以及 `跨时间线技能融合` 等风险并挂红色提示牌，**不经本人点击确认绝不悄悄写入正文**。
* **单句靶向练面试**：每条工作亮点或提案旁都提供 **「拿这句练面试」**，开场直接围绕这一句话模拟面试官连环深挖。

### 2. 50 套模板 · 零偏旁乱码 PDF · 一键整份或分段导出
* 内置全部 50 套简历模板，置顶 **「中文紧凑推荐」** 分组，取消硬性页数限制。
* 采用零康熙部首中文字体栈（`Microsoft YaHei / PingFang SC / SimHei`）并通过原始 PDF ToUnicode CMap 扫描校验，彻底解决离线导出 PDF 全选复制出现偏旁乱码的问题。
* **双模式灵活导出**：在母简历页支持 **一键导出整份简历** 或 **多选分段导出**（精准勾选章节或单条经历，输出 PDF / Word / Markdown）；在岗位工作台也支持直接对当前草稿按小节导出或冻结定稿。

### 3. 可扩展 AI 设置（内置预设 + 自定义添加供应商）
* 开箱即用内置预设：**OpenAI**、**DeepSeek**、**Anthropic**、**Google Gemini**。
* 支持在设置中 **`+ 添加供应商`**（一键预设模板涵盖 **硅基流动 / 通义千问 / 智谱 GLM / Kimi / OpenRouter / Ollama 本地模型**），自由填写显示名称、兼容协议（OpenAI / Anthropic / Gemini 兼容）、Base URL、模型列表与密钥；支持 `localhost` 本地模型免 Key 调用。

### 4. 本地隐私优先 · 全量迁移备份 · 覆盖升级不丢数据
* **全部数据只存在本机**：桌面端运行数据统一保存在 `%APPDATA%\CareerWorkbench`（SQLite WAL + `career-exports/`），API 密钥仅保存在本地渲染层存储，不上传第三方服务器。
* **全量便携备份（`v2 career-workbench/bundle`）**：支持一键导出/恢复母简历、目标岗位、草稿、定稿内容、投递台账与技能成长记录（兼容旧版 `v1` 仅母简历备份，排除密钥和本机绝对路径）。
* **防关窗丢稿 & 一键原地覆盖升级**：窗口切换或关闭前自动冲刷未保存修改；Windows NSIS 安装包配置为一键原地覆盖安装，升级后窗口标题栏与界面左上角实时显示当前版本号（`v0.2.2`）。

---

## 技术栈

| 层级 | 选型 |
| :--- | :--- |
| 桌面壳 | Electron 43.3 + esbuild |
| 前端与全栈服务 | Next.js 16 (Standalone) · React 19 · TypeScript 5 · Tailwind CSS 4 · Zustand 5 |
| 本地持久化 | SQLite (`better-sqlite3`, WAL 模式) + Drizzle ORM 0.45 |
| AI 调用 | Vercel AI SDK (`ai`, `@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/google`) |
| 文档生成与校验 | `puppeteer-core` (PDF)、`docx` (Word)、`mupdf` (PDF 解析校验) |
| 测试与验收 | Vitest 4 + 自定义安装载荷/隐私扫描脚本 |

---

## 快速开始（开发与打包）

> **Windows 环境双 Node 版本说明**：日常开发、单测、`next build` 与 `build:electron` 建议使用 **Node 22.22.x**；运行 `electron-builder` 打安装包请切换至 **Node 22.12.0**（一键脚本已自动处理）。

### 1. 安装依赖与开发运行

```powershell
pnpm install

# Web 开发模式
pnpm dev

# 桌面端联调（监听 Electron 主进程并在另一终端运行 pnpm dev）
pnpm dev:desktop
```

### 2. 类型检查与单元测试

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

### 4. 常用校验脚本

```powershell
# 校验安装包/解包目录无私人简历、数据库与嵌套残留
node scripts/career/acceptance/verify-installer-payload.mjs --dir release-next/win-unpacked
node scripts/career/acceptance/ticket06-gates.mjs --exe release-next/CareerWorkbench-<version>-win-x64-setup.exe

# 扫描交付目录与脚本无敏感个人信息泄露
node scripts/career/acceptance/delivery-privacy-scan.mjs --root scripts/career/acceptance
```

---

## 目录结构速览

```text
├── config/                     # electron-builder 打包与校验配置
├── drizzle/migrations/         # SQLite 数据库迁移文件
├── electron/main/              # Electron 桌面主进程、单实例锁、服务托管与更新
├── scripts/                    # 构建、一键打包（build-installer.ps1）与验收门禁脚本
├── src/
│   ├── app/[locale]/career/    # 母简历、新建岗位、岗位版本、投递台账、技能成长页面
│   ├── app/api/career/         # 岗位工作台、AI 优化/提案、定稿导出、投递与成长 API
│   ├── components/career/      # 三栏工作台、去 AI 味优化器、多选导出弹窗等 UI 组件
│   ├── components/settings/    # 内置预设 + 自定义 AI 供应商设置面板
│   ├── lib/career/             # 核心业务逻辑（合并、JD 匹配、风控模型、渲染、迁移）
│   └── stores/                 # Zustand 状态（settings-store / resume-store）
└── AGENTS.md                   # AI 协同开发架构约定与防坑指南
```

---

## 致谢与许可

本项目基于开源项目 [JadeAI](https://github.com/LingyiChen-AI/JadeAI) 进行深度重构与桌面化求职工作台演进，遵循 [Apache-2.0](LICENSE) 开源协议。
