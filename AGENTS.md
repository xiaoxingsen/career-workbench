# CareerWorkbench（岗位简历工作台）— AGENTS.md

面向求职者的桌面端岗位简历工作台（基于 Electron + Next.js Standalone + SQLite 本地持久化），核心闭环：**母简历素材库 → 按岗位 JD 精筛与去 AI 味微调 → 零乱码导出 → 投递台账与面试复盘 → 技能成长反哺简历**。

---

## 1. 技术栈与目录地图

* **桌面壳（Electron 43.3.0）**：[electron/main/index.ts](electron/main/index.ts)、[electron/preload/index.ts](electron/preload/index.ts)
  * 启动默认直达 `/${locale}/career/master`，隐藏 Windows 默认菜单栏（保留原生编辑快捷键），窗口标题与页面顶栏自动读取 `package.json` 版本号。
  * 本地数据目录位于 `%APPDATA%\CareerWorkbench`（`jade.db` SQLite WAL + `jade-settings.json` + `career-exports/`），覆盖安装时自动保留用户数据。
* **核心领域逻辑（`src/lib/career/`）**：
  * [master.ts](src/lib/career/master.ts) / [structure.ts](src/lib/career/structure.ts) — 多份旧简历合并、出处追踪、冲突裁决、`Fact` / `EntryMeta` 结构解析。
  * [jd.ts](src/lib/career/jd.ts) / [engine.ts](src/lib/career/engine.ts) — JD 句子拆分、按岗位要求匹配候选段落、公司背景加权与缺口识别。
  * [model.ts](src/lib/career/model.ts) — AI 改写提案卡、`DE_AI_WRITING_RULES`（禁 AI 套话、多风格去 AI 味优化）、数字/范围/交付状态/职权/跨时间线融合风控检查。
  * [render.ts](src/lib/career/render.ts) / [templates.ts](src/lib/career/templates.ts) — 简历章节构建与 50 套模板分类（置顶「中文紧凑推荐」）。
  * [service.ts](src/lib/career/service.ts) — 母简历修订、草稿生成、定稿冻结、双编辑器修订号同步、整份/多选分段导出（PDF/Word/Markdown）。
  * [applications.ts](src/lib/career/applications.ts) / [growth.ts](src/lib/career/growth.ts) — 8 阶段投递台账、面试复盘、JD+面试缺口聚合推荐、新学技能导入与联动融合提案。
  * [transfer.ts](src/lib/career/transfer.ts) — 便携备份与恢复（`v2 career-workbench/bundle` 全量包，向后兼容 `v1 career-workbench/master`，不含密钥与本机绝对路径）。
  * [file-check.ts](src/lib/career/file-check.ts) / [export-text.ts](src/lib/career/export-text.ts) — Word/PDF 正文提取与原始 ToUnicode CMap 康熙部首检测。
* **工作台页面（`src/app/[locale]/career/` 与 `src/components/career/`）**：
  * 5 个次导航页签：`母简历`（`/career/master`）、`新建岗位`（`/career/new`）、`岗位版本`（`/career/jobs`）、`投递台账`（`/career/applications`）、`技能成长`（`/career/growth`）。
  * 岗位工作台（`draft-editor.tsx`）：三栏可拖拽布局（母简历素材库 | JD 要求与 AI 提案 | 实时预览与导出），支持单句靶向练面试与直接导出。
* **可扩展 AI 设置（`src/stores/settings-store.ts`、`src/components/settings/settings-dialog.tsx`、`src/lib/ai/provider.ts`）**：
  * 采用 **内置预设（OpenAI / DeepSeek / Anthropic / Google Gemini）+ 用户自定义添加供应商** 架构，支持自定义协议、Base URL、Key、模型列表与 `localhost` 免 Key 本地模型（如 Ollama）。
* **数据库（`src/lib/db/` 与 `drizzle/migrations/`）**：
  * SQLite Schema 在 [schema.ts](src/lib/db/schema.ts) 与 [schema-career.ts](src/lib/db/schema-career.ts)；注意 [pg-schema.ts](src/lib/db/pg-schema.ts) 仅用于 `drizzle:pg`，SQLite 运行时不引用。

---

## 2. 开发原则与工程铁律

1. **功能拓展优先采用“内置预设 + 自定义扩展/插件化”**：
   * 新增选项（如模型供应商、改写风格、导出器、模板）时优先设计为可配置/可扩展体系，避免单纯硬编码固定选项。
2. **每次迭代同步递增版本号**：
   * 哪怕小功能改动或补丁修复，提交前也必须递增 `package.json` 的 `version`（同步体现在桌面标题栏、页面顶栏与安装包文件名）。
3. **Node 双版本约束（Windows 构建与打包）**：
   * 日常校验、单测、Next 构建与 Electron 编译使用 **Node 22.22.2**（如 `C:\Users\14011\.workbuddy\binaries\node\versions\22.22.2-6`）。
   * 运行 `electron-builder` 打包必须切换为 **Node 22.12.0**（如 `C:\Users\14011\.workbuddy\binaries\node\versions\22.12.0`），避开 22.22.2 下 `fs.cpSync` 异常退出问题。
4. **PDF 中文字体不可退化**：
   * `NotoSansSC-*.otf` 与 `DengXian` 在 Chromium PDF 下会产生 ToUnicode 康熙部首码（`\u2E80-\u2FDF`），导致全选复制乱码；必须保持 `Microsoft YaHei / PingFang SC / SimHei` 零偏旁字体栈及 `forPdf` 跳过外链字体。
5. **SQLite 同步事务与路径可移植性**：
   * `better-sqlite3` 的 `db.transaction((tx) => ...)` 内严禁 `async`/`await`，一律同步调用 `.run()`；定稿下载与全量备份统一基于相对文件名解析，不得绑定本机绝对路径。
6. **去 AI 味与用户把关**：
   * AI 改写/优化建议不得自动覆盖原文，必须展示风险标牌并由用户确认；Prompt 严格遵守 `DE_AI_WRITING_RULES`，禁用“赋能/抓手/闭环/沉淀/矩阵”等套话；界面文案保持面向终端用户的简洁中文，不出现内部工单号或工程术语。
7. **路由链接与隐私安全**：
   * 前端 `<Link>` 统一从 `@/i18n/routing` 导入以保留 `[locale]` 前缀；严禁把真实个人简历、`data/`、`.db`、`.docx`、`.pdf`、密钥或隐私扫描硬编码信息提交进 git 或打入安装包。

---

## 3. 常用命令

```powershell
# 类型检查与全部单元测试（Node 22.22.2）
pnpm type-check
pnpm exec vitest run

# 构建生产包（Next.js Standalone + Electron）
pnpm build
pnpm build:electron

# 一键生成 Windows 覆盖安装包并完成载荷校验（推荐在本机正常 PowerShell 执行）
powershell -ExecutionPolicy Bypass -File .\scripts\build-installer.ps1

# 验收与隐私门禁脚本
node scripts/career/acceptance/verify-installer-payload.mjs --dir release-next/win-unpacked
node scripts/career/acceptance/ticket06-gates.mjs --exe release-next/CareerWorkbench-<version>-win-x64-setup.exe
node scripts/career/acceptance/delivery-privacy-scan.mjs --root scripts/career/acceptance
```
