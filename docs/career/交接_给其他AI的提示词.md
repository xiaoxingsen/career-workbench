# 给其他 AI 的交接提示词

用途：把这份文件里「A 段」整段复制给新的 AI（或新会话）即可；B 段是它需要的事实与命令，C 段是使用说明。
生成时间：2026-11-30；对应代码：`codex/career-workbench` @ `198ddc0`，桌面版 0.1.4。

---

## A. 直接复制这段

```text
你接手一个已经在用的桌面软件「岗位简历工作台」（Windows / Electron + Next.js + SQLite）。
不要重新设计，先读代码和文档，再按「本轮目标」动手。

【仓库】
C:/Users/14011/Desktop/岗位简历工作台
分支 codex/career-workbench；接手基线 HEAD = 198ddc0（干净工作区）。
版本 0.1.4。功能提交为 90eb9ae，其后 3b911b0 / f9e7f99 / 198ddc0 只有文档改动。
本地提交、不推送；不要动用户原件与已有交付目录。

【先读这几份（按顺序）】
1. docs/career/使用说明_功能与联动.md —— 软件怎么用、四层数据怎么联动（最完整）
2. docs/career/交接_第五轮交付_2026-11-27.md —— 第五轮交付点与未验证项
3. docs/career/交付_技术路线与验收记录.md —— 架构、技术路线、验收证据索引
4. docs/career/交付_窗口验收清单.md —— 只能在真实窗口做的事
5. 代码入口：src/lib/career/service.ts（母稿/稿件/定稿全流程）、engine.ts（选材）、render.ts（组稿）、
   src/app/api/career/**、src/components/career/**、src/app/[locale]/career/**

【产品是什么】
母简历（事实层，带出处/确认状态/冲突）→ 岗位（JD+公司背景快照）→ 稿件（选材/改写/排序）→ 定稿（冻结正文/来源/主题/指纹，出 Word+PDF，可发起模拟面试）。
母简历是唯一事实源；不确定的写法显式标「暂用/待核实」；定稿后任何改动都不影响已投递的文件与面试快照。

【用户当前的数据状态（重要）】
- 应用库：%APPDATA%/CareerWorkbench/jade.db。里面是用户「整理版母简历」：1 次修订、74 段（已确认 51、暂用 23、待核实 0、冲突 0）。
- 整理版可携带文件：交付/母简历_整理版_20261127.json
- 替换前的原库备份：%APPDATA%/CareerWorkbench/_bak-automaster-20261127/
- 交付目录（只读参考，别改）：交付/工单01-06_第五轮返工_0.1.4/（含候选 EXE、修订 27 备份、六件、逐单证据、复验脚本）
- 第五轮候选：release-next/CareerWorkbench-0.1.4-win-x64-setup.exe（217,794,821 字节，sha256 1311d40c…d6145）

【用户的工作约定（必须遵守）】
- 产物落在项目内（交付/ ×），缓存/日志放项目内临时目录并收尾删除；二进制不入库，靠脚本+文档记录生成方式。
- 自动化优先：CLI → 复用已有 API → Playwright 无头 → 独立 Windows 虚拟机 → 最后才考虑接管桌面；接管前先说明操作与预计占用时间。
- 验收标准是「不打断用户」：用户能持续打字用鼠标、当前窗口不丢焦点。
- 每次开发新软件前先问两个问题（对新功能同样适用）：是否需要支持其他 AI Agent 操作？是否需要在用户继续用 Windows 时完成调试？
- 界面文案：中文、直白、别写自我说明式的废话（见本轮目标 1）。
- 交付时必须给一条可复现命令 + 在哪看结果/失败日志。

【环境限制（本机已验证）】
- 本会话 spawn 的 Electron 浏览器进程起不来（最小应用也 0xC0000405/0xC0000005）；真实窗口走查必须用户双击，或在隔离 Windows VM 跑。
- NSIS 静默安装（/S）不落文件；安装器必须在交互桌面执行。
- Node 版本分裂：pnpm build / next dev 用 22.22.2（C:/Users/14011/.workbuddy/binaries/node/versions/22.22.2-6），
  electron-builder 必须用 22.12.0（22.22.2 的 fs.cpSync 会 0xC0000409）。
- 数据库是 WAL 模式，主文件常只有 4KB，复制库必须 VACUUM INTO 或连 -wal 一起复制。
- dev 服务不能与 next build 同时跑；同一时刻只能有一个 dev 实例；SQLITE_PATH 必须写 C:/… 绝对路径；
  TMPDIR/TEMP/TMP 三个都设成同一个已存在的绝对目录，否则 PDF 渲染报 Failed to launch the browser process。

【本轮目标（按优先级）】
1. 清理明面上的废话与无意义入口：
   a. 母简历页「备份与恢复」下方那段说明（「母简历只存在这台机器上…模型密钥、岗位稿、已定稿的投递件不在备份里。」）删掉或压到一句；
   b. 母简历页标题下那行「第 N 次修订 · 时间 · 导入/整理说明 · 共 74 段（已确认 51，暂用待核准 23，待核实 0）」按用户要求去掉（可保留状态摘要到别处或极简为空）；
   c. 左上角 Electron 默认菜单栏 File / Edit / View / Window（用户已截图指出）——没有任何产品功能，应移除或换成有实际作用的中文菜单；
   d. 顶部导航「岗位简历 / 工作台 / 模板 / 面试模拟 / 招聘」逐项判断：与个人求职主流程无关的入口要么收进二级菜单，要么说明保留理由（用户问过「这些按钮存在的意义」）。
2. 工作经历一键优化描述：对某段经历或某条职责提供「一键优化」，给出多种风格（如：结果导向、业务导向、简洁要点、STAR 结构、数据强化），按所选风格改写；
   硬要求：不能像 AI 写的（禁止「赋能/闭环/抓手/深度赋能/在…方面」这类套话与排比），保留原句中的数字与事实，不得新增事实；
   实现上复用既有保护：改写必须过 rewriteIsHonest（数字/否定/范围/交付状态 + 概念保真），不通过就不采用并说明原因。
3. 导出能力：支持「整份简历一键导出」以及「多选小节/段落导出」（勾选后导出选中内容，保留原排版与层级；导出格式与现有 Word/PDF 管线一致）。
4. 以上改动都要保持排版美观：不破坏现有两页中文紧凑版式、小节标题不孤行、正文对比度 ≥ 4.5:1。

【动手方式】
- 先复现问题（跑起来、看现有行为），再改；每处改动补回归测试（vitest）或 HTTP 级验收脚本（scripts/career/acceptance/）。
- 质量门：npx tsc --noEmit、npx vitest run、改动范围 eslint（与基线 60dcfe6 对比，不得新增）。
- 打包：pnpm build（22.22.2）→ pnpm build:electron → PATH=22.12.0:22.22.2:data/m1/bin pnpm exec electron-builder --config config/electron-builder.config.cjs --win -c.directories.output=release-next
  （每次打包前必须重新 pnpm build，否则 .next/standalone 里会带入 .git）。
- 交付：新目录 交付/<本轮名称>_<版本>/，含 00_交付索引.md、SHA256SUMS.txt、安装包与构建清单、逐项证据、可移机复验脚本。

【回复格式】
先给「我读到了什么 + 我准备怎么改」，再动手；结束时给：改动清单、质量门结果、候选 EXE 路径与 sha256、仍未验证的项。
```

---

## B. 事实与命令附录（AI 需要细节时看这段）

### B1. 仓库与版本

| 项 | 值 |
|---|---|
| 仓库 | `C:/Users/14011/Desktop/岗位简历工作台` |
| 分支 | `codex/career-workbench` |
| HEAD | `198ddc0`（工作区干净） |
| 版本 | `package.json` 0.1.4 |
| 功能提交 | `90eb9ae`（其后仅文档） |
| 未推送 | 是（7 个提交待用户决定是否推） |

### B2. 关键路径

| 用途 | 路径 |
|---|---|
| 应用数据库 | `%APPDATA%\CareerWorkbench\jade.db`（WAL，用 `VACUUM INTO` 复制） |
| 原库备份 | `%APPDATA%\CareerWorkbench\_bak-automaster-20261127\` |
| 整理版母稿 | `交付\母简历_整理版_20261127.json`（可「备份与恢复」一键还原） |
| 候选安装包 | `release-next\CareerWorkbench-0.1.4-win-x64-setup.exe` |
| 第五轮交付 | `交付\工单01-06_第五轮返工_0.1.4\` |
| 使用手册 | `docs\career\使用说明_功能与联动.md` |
| 母简历指北 | `docs\career\使用指南_完成母简历.md` |
| 技术路线/验收 | `docs\career\交付_技术路线与验收记录.md` |
| 窗口验收清单 | `docs\career\交付_窗口验收清单.md` |
| 验收脚本 | `scripts\career\acceptance\`（23 个） |

### B3. 起服务（隔离实例）

```bash
# dev（Node 22.22.2）
SQLITE_PATH="C:/…/data/qa/x/jade.db" JADE_RUNTIME=desktop AUTH_SECRET=$(node -e "console.log(crypto.randomUUID())") \
TMPDIR="C:/…/tmp" TEMP="C:/…/tmp" TMP="C:/…/tmp" PORT=30690 \
node node_modules/next/dist/bin/next dev -p 30690

# 打包版（不占 .next，可与 dev 并行）
ELECTRON_RUN_AS_NODE=1 NODE_ENV=production JADE_RUNTIME=desktop \
SQLITE_PATH="C:/…/jade.db" JADE_MIGRATIONS_DIR="<win-unpacked>/resources/drizzle/migrations" \
AUTH_SECRET=… TMPDIR/TEMP/TMP=… PORT=30691 \
<win-unpacked>/CareerWorkbench.exe --require="<resources>/next-title-guard.js" server.js
```

常用接口：`GET/PUT /api/career/master`、`POST /api/career/master/{preview,import,resolve,restore}`、`GET /api/career/master/export`、`POST /api/career/jobs`、`POST /api/career/jobs/<id>/{research,drafts}`、`GET/PUT /api/career/drafts/<id>`、`POST /api/career/drafts/<id>/final`、`GET /api/career/finals`、`GET /api/career/finals/<id>/{download?format=docx|pdf,check}`、`POST /api/career/finals/<id>/interview`、`POST /api/interview/<sid>/chat`。

### B4. 质量门与基线

- `npx tsc --noEmit` → 0
- `npx vitest run` → 487 passed / 1 skipped（当前基线）
- 改动范围 eslint 对比 `60dcfe6`：基线 3 errors / 4 warnings，不得新增
- 打包门禁：`node scripts/career/acceptance/ticket06-gates.mjs`（20 工况，0/1/2 三态）

### B5. 仍未验证（写进任何交付的「未验证」栏）

1. 安装版真实窗口全流程（导入→生成→两入口编辑→定稿→双下载→重开→面试）——本会话 Electron 起不来，需用户双击或独立 VM。
2. 两种旧安装（每用户 / 每机）覆盖升级——缺隔离 Windows 环境。

---

## C. 使用说明

- **整段替换「本轮目标」**即可复用；其余部分（仓库、产品、数据状态、约定、环境限制、动手方式、回复格式）通常不用改。
- 若只是问一个小问题，可只发 A 段的「仓库 + 先读这几份 + 产品是什么」三小节。
- B 段不必给 AI，除非它要自己跑命令；但它**必须知道** B5 的两项未验证，否则会误报「全部完成」。
- 用户侧提醒：告诉 AI「先复述你读到的现状再动手」，能显著减少它凭想象改代码。
