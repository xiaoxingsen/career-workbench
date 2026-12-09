# CareerWorkbench（岗位简历工作台）— AGENTS.md

面向求职者的桌面端个人岗位简历工作台（Electron 43.3.0 + Next.js 16.1.6 Standalone + SQLite WAL），当前版本 **`v0.21.0`**。核心 **A → B → C 三步闭环**：**A · 个人资料库（`/career/master`，统一拖拽 `.docx/.pdf/.pptx/.xlsx/.md/.txt/.json` 自动归类为底稿/亲历素材/行业参考，同屏管理结构化履历底稿与项目素材库，[office-extract.ts](src/lib/career/office-extract.ts) / [vault-classify.ts](src/lib/career/vault-classify.ts) / [vault-page.tsx](src/components/career/vault-page.tsx)） → B · 意向采岗（`/career/discover`，与 BOSS直聘/猎聘 参数联动的多维筛选 + Chrome 式多标签页内置浏览器 [tabbed-browser.ts](electron/main/discovery/tabbed-browser.ts) + 自动滚动翻页突破单页 15 条上限 + 队列多选删除/清理 + 手动粘贴 JD 单岗直达定制，[intent-discover-page.tsx](src/components/career/intent-discover-page.tsx)） → C · 交互式 AI 简历定制 Agent（`/career/jobs` 与 `/career/jobs/[id]`，流式 NDJSON 主笔 [holistic-composer.ts](src/lib/career/optimizer/holistic-composer.ts) + 多轮 ReAct 定制 Agent [resume-agent.ts](src/lib/career/optimizer/resume-agent.ts) + 多对话线程管理 [agent-threads.ts](src/lib/career/optimizer/agent-threads.ts) 与 `POST /api/career/drafts/[id]/agent-threads` + 多模态视觉检测/图片校验 [vision-support.ts](src/lib/career/optimizer/vision-support.ts) & [image-compress.ts](src/lib/career/image-compress.ts) + 个人资料库混合 RAG 引擎 [vault-rag.ts](src/lib/career/optimizer/vault-rag.ts) + AI/RAG 链路日志 [ai-trace-log.ts](src/lib/career/optimizer/ai-trace-log.ts) 与 `GET/DELETE /api/career/ai-logs` + 自动意图与设置识别 [agent-intent.ts](src/lib/career/optimizer/agent-intent.ts) + 4 层上下文管理器 [context-manager.ts](src/lib/career/optimizer/context-manager.ts) + 8 个 GitHub 开源/自定义 Agent Skills 与 `/` 斜杠命令面板 [agent-skills.ts](src/lib/career/optimizer/agent-skills.ts) + 6 套内置/自定义 PM 文风及按 JD 自动推荐 [pm-rubric.ts](src/lib/career/optimizer/pm-rubric.ts) / [prompts.ts](src/lib/career/optimizer/prompts.ts) + 共享流式超时/修复器 [stream-runner.ts](src/lib/career/optimizer/stream-runner.ts) + 分段式内置/自定义拼接尺度预设 [synthesis-presets.ts](src/lib/career/optimizer/synthesis-presets.ts) + 实时思考与 5 项用量花费 [telemetry.ts](src/lib/career/optimizer/telemetry.ts) / [holistic-telemetry-panel.tsx](src/components/career/holistic-telemetry-panel.tsx) + 自由拖拽分栏与布局偏好 [studio-layout.ts](src/lib/career/studio-layout.ts) / [resizable-split-handle.tsx](src/components/career/resizable-split-handle.tsx)，支持按岗选 PM 文风与对话自动切文风、输入 `/` 弹出开源技能面板、多对话侧边栏、模型感知的图片粘贴/上传、视口锁定独立防串扰滚动区、全栏位自由拖拽调宽调高与一键专注比例预设、右侧 `实时预览/在线直编/分屏对照` 3 模切换与章节快跳、Agent 对话内自主解锁/重选全库素材与切换设置、失败/中断保底保留图文与一键重试、50 模板导出 + 确认生成最终方案，[resume-agent-panel.tsx](src/components/career/resume-agent-panel.tsx) / [holistic-studio.tsx](src/components/career/holistic-studio.tsx)）** + 顶栏右侧滑出式 **「投递记录」抽屉（[applications-drawer.tsx](src/components/career/applications-drawer.tsx)）** 与全量备份。

---

## 1. 技术栈与目录地图

* **桌面壳与本地浏览器引擎（Electron）**：[electron/main/index.ts](electron/main/index.ts)、[electron/preload/index.ts](electron/preload/index.ts)
  * 启动默认直达 `/${locale}/career/master`，隐藏 Windows 默认菜单栏（保留原生编辑快捷键），窗口标题与页面顶栏自动读取 `package.json` 版本号。
  * 本地数据目录位于 `%APPDATA%\CareerWorkbench`（`jade.db` SQLite WAL + `jade-settings.json` + `career-exports/`），覆盖安装时自动保留用户数据。
  * **本地岗位采集与半自动投递（`electron/main/discovery/` + [electron/main/ipc/discovery.ts](electron/main/ipc/discovery.ts)）**：[manager.ts](electron/main/discovery/manager.ts)、[delivery-scripts.ts](electron/main/discovery/delivery-scripts.ts) 与插件化渠道适配器（[registry.ts](electron/main/discovery/adapters/registry.ts)、[boss.ts](electron/main/discovery/adapters/boss.ts)、[liepin.ts](electron/main/discovery/adapters/liepin.ts)、[generic.ts](electron/main/discovery/adapters/generic.ts)），通过独立登录态浏览器窗口采集岗位并支持“逐条核准/手动验证闸门”投递与打招呼。
* **核心领域逻辑（`src/lib/career/`）**：
  * **母简历解析与合并**：[structure.ts](src/lib/career/structure.ts)（支持 `#`–`####`、多种列表符、缩进续行与无前缀 `小标题：正文` 识别）、[section-schemas.ts](src/lib/career/section-schemas.ts) / [section-schema-meta.ts](src/lib/career/section-schema-meta.ts)（分章节字段/经历/扁平 3 模式预设 + AI 一键转规范格式）、[master.ts](src/lib/career/master.ts)（多版本合并、出处追踪、数字/职称/日期/联系方式冲突裁决）、[docx.ts](src/lib/career/docx.ts) / [pdf.ts](src/lib/career/pdf.ts)。
  * **求职方向与参考素材池**：[materials-types.ts](src/lib/career/materials-types.ts)、[materials.ts](src/lib/career/materials.ts) —— 5 类内置 PM 方向预设 + 用户自定义方向增删；公司/行业资料（如 `company_materials_index.json`）物理隔离存储，支持确定性推荐及 `学习记录 → 技能成长 → 内化到母简历（可选） → 岗位稿 skill_fusion 重构` 闭环。
  * **岗位发现与投递台账**：[discovery.ts](src/lib/career/discovery.ts)、[discovery-types.ts](src/lib/career/discovery-types.ts)、[matching/](src/lib/career/matching/evaluator.ts)（统一职业画像与级联更新 [profile-cascade.ts](src/lib/career/matching/profile-cascade.ts)、4 套内置评分视角预设 + 自定义扩展、4 维独立计分与素材隔离、统一阈值四象限/漏斗与过期可识别的 AI 语义点评）、[greeting.ts](src/lib/career/greeting.ts)、[delivery.ts](src/lib/career/delivery.ts)、[delivery-types.ts](src/lib/career/delivery-types.ts)（预检、排队、结果回填）、[applications.ts](src/lib/career/applications.ts)（严格区分 `greeted` 已打招呼、`platform_resume` 已发平台简历、`attachment_sent` 已发附件与 `closed` 已结束，未发简历不填投递日期、未确认不自动绑定定稿附件）、[growth.ts](src/lib/career/growth.ts)。
  * **JD 匹配与 AI 去味引擎**：[jd.ts](src/lib/career/jd.ts)（逐子句分别判断硬性要求/职责/加分项 + 支持手工改分类）、[discovery.ts](src/lib/career/discovery.ts)（证据化 `matchBreakdown`：区分有证据技能与待核实年限/学历门槛，母简历更新自动/一键重算匹配分）、[duplicate-check.ts](src/lib/career/duplicate-check.ts)（工作经历 vs 项目经历跨栏重合检测）、[engine.ts](src/lib/career/engine.ts)、[model.ts](src/lib/career/model.ts)、[optimizer/](src/lib/career/optimizer/runner.ts)（含 6 套内置 PM 提示词包与自定义扩展、6 条口径与分母归因规则、3 类业务/场站转产品追问链、双库分开召回 + 案例术语反查、`优化表达`快路径与`按岗补经历`3 步查证状态机、11 类风控红标含 `external_metric_leak` 与 `ungrounded_claim`、以及严重红标自动纠偏回炉）。
  * **渲染、服务与迁移备份**：[render.ts](src/lib/career/render.ts)、[templates.ts](src/lib/career/templates.ts)、[service.ts](src/lib/career/service.ts)（支持岗位原地更新与 `jdRevisions` 修订历史且定稿永久冻结原 JD、预编辑 `facts` 预览直导、双编辑器修订同步、整份/多选分段导出）、[http.ts](src/lib/career/http.ts)、[transfer.ts](src/lib/career/transfer.ts)（`v3 career-workbench/bundle` 全量包覆盖全部 13 张 `career_*` 业务表含提示词库、职业画像与评分视角并逐类展示数量，兼容 v1/v2）、[file-check.ts](src/lib/career/file-check.ts) / [export-text.ts](src/lib/career/export-text.ts)（ToUnicode 康熙部首检测）。
  * **顶栏导航与主工作区（`src/app/[locale]/career/` 与 `src/components/career/`）**：
    * [career-shell-bar.tsx](src/components/career/career-shell-bar.tsx) 提供 3 个主入口（`A 个人资料库` `/career/master`、`B 意向采岗` `/career/discover`、`C AI 简历定制` `/career/jobs`）及右侧「投递记录」抽屉（[applications-drawer.tsx](src/components/career/applications-drawer.tsx)）与「全量备份」；`/career/materials` 自动重定向至 `/career/master?zone=materials`。
  * **母简历工作区**：[master-page.tsx](src/components/career/master-page.tsx)（导入前树状结构核对与 `并入上条/改标题/排除` 微调、全板块行内 `+ 新增` 与 [section-adder.tsx](src/components/career/section-adder.tsx) AI 一键格式转换、经历分组卡片、小标题加粗、单条/整段优化）、[experience-optimizer.tsx](src/components/career/experience-optimizer.tsx)（接入提示词库方案、共用「本次用料」抽屉、Prompt 预览、目标方向视角与双轮审稿）。
  * **岗位精修工作区**：[draft-page.tsx](src/components/career/draft-page.tsx)、[draft-editor.tsx](src/components/career/draft-editor.tsx)（三栏布局：母简历素材 | JD 要求「按岗补经历」单点追问与主张级提案 | 实时预览导出）、[delivery-queue-panel.tsx](src/components/career/delivery-queue-panel.tsx)。
* **可扩展 AI 设置**：[settings-store.ts](src/stores/settings-store.ts)、[settings-dialog.tsx](src/components/settings/settings-dialog.tsx)（含「AI 提示词库」Tab）、[provider.ts](src/lib/ai/provider.ts)
  * 采用 **内置预设（OpenAI / DeepSeek / Anthropic / Google Gemini）+ 用户自定义添加供应商** 架构，支持自定义协议、Base URL、API Key、模型列表及 `localhost` 免 Key 本地模型。
* **数据库（`src/lib/db/` 与 `drizzle/migrations/`）**：
  * SQLite Schema 在 [schema.ts](src/lib/db/schema.ts) 与 [schema-career.ts](src/lib/db/schema-career.ts)（含 `career_rag_chunks` 在内共 14 张 `career_*` 业务表），最新迁移为 [0018_career_rag_chunks.sql](drizzle/migrations/0018_career_rag_chunks.sql)（需同步维护 [drizzle/migrations/meta/_journal.json](drizzle/migrations/meta/_journal.json)）；[pg-schema.ts](src/lib/db/pg-schema.ts) 仅用于 `drizzle:pg`，SQLite 运行时不引用。

---

## 2. 开发原则与工程铁律

1. **功能拓展优先采用“内置预设 + 自定义扩展/插件化”**：
   * 新增模型供应商、优化风格、求职方向、招聘平台适配器或导出模板时，统一设计为“内置预设 + 用户可扩展/配置”，避免硬编码单一固定选项。
2. **每次功能迭代同步递增版本号与文档徽章**：
   * 哪怕小改动或补丁修复，提交前都必须递增 [package.json](package.json) 的 `version`（当前 `0.21.0`；同步反映在窗口标题栏与安装包文件名），并**同步更新 [README.md](README.md) 顶部版本徽章/正文版本号与 [AGENTS.md](AGENTS.md) 中的当前版本号**。
3. **构建与样式严格保持离线可用**：
   * [layout.tsx](src/app/layout.tsx) 严禁重新引入 `next/font/google` 等构建期外网字体抓取；界面字体栈统一由 [globals.css](src/app/globals.css) 中本地系统字体变量定义。
4. **PDF 中文字体防乱码不可退化**：
   * `NotoSansSC-*.otf` 与 `DengXian` 在 Chromium PDF 下会产生 ToUnicode 康熙部首码（`\u2E80-\u2FDF`），导致全选复制乱码；必须保持 `Microsoft YaHei / PingFang SC / SimHei` 零偏旁字体栈及 `forPdf` 跳过外链字体。
5. **Windows 双 Node 版本与打包规范**：
   * 日常 `type-check`、`vitest`、`pnpm build` 与 `build:electron` 使用 **Node 22.22.2**（如 `%USERPROFILE%\.workbuddy\binaries\node\versions\22.22.2-6`）。
   * 运行 `electron-builder` 打包必须切换为 **Node 22.12.0**（如 `%USERPROFILE%\.workbuddy\binaries\node\versions\22.12.0`），避开 22.22.2 下 `fs.cpSync` 异常退出。
   * 使用 pnpm 10+ 打包 Win x64 时，`electron-builder` 输出 `platform-specific optional dependencies not bundled`（针对 darwin/linux/arm64/ia32）属正常日志，并非报错；受限沙箱环境可能拦截新生成 `.exe` 的运行探测，完整 NSIS 安装包请在宿主机普通 PowerShell 运行 [scripts/build-installer.ps1](scripts/build-installer.ps1)。
6. **SQLite 同步事务与路径可移植性**：
   * `better-sqlite3` 的 `db.transaction((tx) => ...)` 内严禁 `async`/`await`，一律同步调用 `.run()`；导出文件、材料索引路径解析与全量备份均不得把开发机绝对路径硬编码到源码或默认状态中。
7. **真实性隔离、去 AI 味与人工闸门**：
   * 外部参考素材库与公司资料不得自动写入母简历已确认事实；任何岗位投递、平台登录与验证码处理必须经由用户人工确认。
   * AI 改写提案与单条/整段优化结果均不得静默覆盖原文，必须携带 `DE_AI_WRITING_RULES` 与风险标牌提示由用户确认。
8. **单测、路由链接与隐私安全**：
   * 涉及 `generateDraft()` 的单元测试应 mock `@/lib/pdf/generate-pdf` 与 `./pdf`（避免 Chromium 测量触发默认 5s 超时）。
   * 前端 `<Link>` / `usePathname` 统一从 `@/i18n/routing` 导入；严禁把真实个人简历、`data/`、`.db`、`.docx`、`.pdf`、密钥或个人/公司敏感名称提交进 git 或测试夹具。
9. **Git 远端、发版自动推送与 Tag 安全**：
   * **每次生成新版本（完成版本号递增并通过类型检查、单测与构建校验）后，直接将变更提交并推送到个人 GitHub 远端 `origin`**（如推送前请先确认 `git status` 不含个人简历、`data/`、`.db`、`.docx`、`.pdf`、密钥等敏感文件）。
   * 推送目标固定为 `origin`（个人仓库），切勿推送到 `upstream`；打版本 tag 请使用独立前缀（如 `career-v0.15.x`），避免与上游已有 tag（如 `v0.3.1`–`v0.7.0`）冲突。

---

## 3. 常用命令（PowerShell 5.1 请用 `; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }` 替代 `&&`）

```powershell
# 1. 类型检查与全量单元测试（Node 22.22.2）
pnpm type-check
pnpm exec vitest run

# 2. 构建 Next.js Standalone 与 Electron 主/预加载脚本（Node 22.22.2）
pnpm build
pnpm build:electron

# 3. 一键生成 Windows NSIS 安装包并校验载荷（请在宿主机普通 PowerShell 运行）
powershell -ExecutionPolicy Bypass -File .\scripts\build-installer.ps1

# 4. 验收与隐私门禁脚本
node scripts/career/acceptance/verify-installer-payload.mjs --dir release-next/win-unpacked
node scripts/career/acceptance/ticket06-gates.mjs --exe release-next/CareerWorkbench-<version>-win-x64-setup.exe
node scripts/career/acceptance/delivery-privacy-scan.mjs --root scripts/career/acceptance
```
