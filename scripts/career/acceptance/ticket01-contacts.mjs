#!/usr/bin/env node
/**
 * Ticket 01: the contact details printed in the file are the ones the draft
 * shows — after a change, after a deletion, and after a restart.
 *
 * Runs in two phases against one server:
 *   --phase before   edit the address, freeze, download, start an interview
 *   (restart the server on the same database)
 *   --phase after    read the same things again and compare with the record
 *
 * Everything is synthetic: a made-up résumé, a made-up job, the `.invalid`
 * addresses that can never reach anybody. No model call happens; the interview
 * request is captured by a local stub.
 */
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    base: { type: 'string', default: 'http://127.0.0.1:30590' },
    phase: { type: 'string', default: 'before' },
    state: { type: 'string', default: 'data/qa/ticket01-state.json' },
    out: { type: 'string', default: 'data/qa/ticket01' },
  },
});
const BASE = values.base.replace(/\/$/, '');
const OUT = values.out;
const STATE = values.state;

let failures = 0;
const check = (ok, label, detail = '') => {
  if (ok) console.log(`✓ ${label}`);
  else {
    failures += 1;
    console.log(`✗ ${label}${detail ? ` — ${detail}` : ''}`);
  }
  return ok;
};

const call = async (path, init) => {
  const response = await fetch(`${BASE}${path}`, init);
  const type = response.headers.get('content-type') ?? '';
  if (!type.includes('application/json')) {
    const bytes = Buffer.from(await response.arrayBuffer());
    // Downloads and SSE answers are not JSON; keep both shapes so a check can
    // look at whichever one it asked for.
    return { status: response.status, bytes, text: bytes.toString('utf8'), headers: response.headers };
  }
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body, headers: response.headers };
};

const postJson = (path, payload) =>
  call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });

/** Text from a .docx, without a zip library: local headers plus zlib. */
const docxText = (buffer) => {
  const entries = readZip(buffer);
  const xml = entries.get('word/document.xml')?.toString('utf8') ?? '';
  return xml
    .replace(/<w:p\b[^>]*>/g, '\n')
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
};

function readZip(buffer) {
  const entries = new Map();
  let end = -1;
  for (let i = buffer.length - 22; i >= 0; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('not a zip archive');
  const count = buffer.readUInt16LE(end + 10);
  let cursor = buffer.readUInt32LE(end + 16);
  for (let index = 0; index < count; index += 1) {
    const method = buffer.readUInt16LE(cursor + 10);
    const compressed = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    cursor += 46 + nameLength + extraLength + commentLength;
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(start, start + compressed);
    entries.set(name, method === 0 ? raw : inflateRawSync(raw));
  }
  return entries;
}

const pdfText = async (buffer) => {
  const mupdf = await import('mupdf');
  const document = mupdf.Document.openDocument(buffer, 'application/pdf');
  const pages = [];
  for (let index = 0; index < document.countPages(); index += 1) {
    pages.push(document.loadPage(index).toStructuredText('preserve-whitespace').asText());
  }
  return pages.join('\n');
};

const SYNTHETIC_MASTER = `# 合成验收母稿

姓名：合成顾言
邮箱：old@example.invalid
电话：13100000001
住址：合成市示例区
求职意向：产品经理

## 工作经历

### 示例物流有限公司｜运营专员（2021.03-2023.06）

- 负责把每日运营数据整理成周报，跟进异常单的处理进度。
- 参与设计网点积分规则，并跟踪落地后的使用情况。

## 教育背景

- 合成大学 · 本科 · 信息管理（2017.09-2021.06）
`;

const SYNTHETIC_JD = `# 产品经理（合成岗位）

我们是一个合成出来的团队，用来验证联系方式是否真的印进了文件。

岗位职责
1. 负责运营数据看板的需求梳理与排期。
2. 与一线团队一起梳理异常单处理流程。

任职要求
1. 两年以上运营或产品相关经验。
2. 能把问题拆成可以执行的步骤。
`;

async function importMasterIfEmpty() {
  const master = await call('/api/career/master');
  check(master.status === 200, '读取母简历', String(master.status));
  const count = master.body?.facts?.length ?? 0;
  if (count > 0) {
    console.log(`  母简历已有 ${count} 段，沿用（合成数据）`);
    return true;
  }
  const form = new FormData();
  form.append('file', new Blob([SYNTHETIC_MASTER], { type: 'text/markdown' }), '合成验收母稿.md');
  // The synthetic master has no conflicts, so adopting it on import is exactly
  // what a user clicking 「采用」 does; nothing here is a real person's data.
  form.append('adopt', 'true');
  const imported = await call('/api/career/master/import', { method: 'POST', body: form });
  check(imported.status === 201 || imported.status === 200, '导入合成母稿', `${imported.status} ${JSON.stringify(imported.body).slice(0, 160)}`);
  return imported.status === 201 || imported.status === 200;
}

const emailOf = (sectionsPdfText) => {
  const match = sectionsPdfText.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  return match ? match[0] : '';
};

async function createDraft(existingJobId = null) {
  let jobId = existingJobId;
  if (!jobId) {
    const job = await postJson('/api/career/jobs', {
      company: '合成验证公司',
      title: '产品经理',
      jd: SYNTHETIC_JD,
    });
    check(job.status === 201, '新建合成岗位', `${job.status} ${JSON.stringify(job.body).slice(0, 160)}`);
    jobId = job.body?.id;
  }
  if (!jobId) return null;
  const draft = await postJson(`/api/career/jobs/${jobId}/drafts`, { pages: 0, allowModel: false, allowProvisional: true });
  check(draft.status === 201, '生成稿件（内容优先）', `${draft.status} ${JSON.stringify(draft.body).slice(0, 200)}`);
  return draft.body?.draft ?? null;
}

async function downloadText(finalId, format) {
  const file = await call(`/api/career/finals/${finalId}/download?format=${format}`);
  check(file.status === 200, `下载 ${format.toUpperCase()}`, String(file.status));
  if (file.status !== 200) return { bytes: Buffer.alloc(0), text: '' };
  const text = format === 'docx' ? docxText(file.bytes) : await pdfText(file.bytes);
  return { bytes: file.bytes, text };
}

const summarise = (text) => text.replace(/\s+/g, ' ').trim().slice(0, 120);

async function phaseBefore() {
  mkdirSync(OUT, { recursive: true });
  mkdirSync(dirname(STATE), { recursive: true });
  await importMasterIfEmpty();

  // --- 1. replace the only address ------------------------------------------
  const draft = await createDraft();
  if (!draft) return;
  const picks = draft.picks ?? [];
  const emailPick = picks.find((pick) => pick.text?.includes('@example.invalid'));
  check(Boolean(emailPick), '稿件里含一个合成邮箱', summarise(JSON.stringify(picks.map((pick) => pick.text))));

  const edited = await call(`/api/career/drafts/${draft.id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ edits: { [emailPick.factId]: '邮箱：new@example.invalid' } }),
  });
  check(edited.status === 200, '把邮箱改成新值', String(edited.status));

  const afterEdit = await call(`/api/career/drafts/${draft.id}`);
  const editedPick = (afterEdit.body?.picks ?? []).find((pick) => pick.factId === emailPick.factId);
  check(editedPick?.text === '邮箱：new@example.invalid', '编辑页显示新邮箱', editedPick?.text);
  const preview = afterEdit.body?.previewText ?? '';
  check(preview.includes('new@example.invalid') && !preview.includes('old@example.invalid'), '预览显示新邮箱', summarise(preview));

  const finalised = await postJson(`/api/career/drafts/${draft.id}/final`, {});
  check(finalised.status === 201, '定稿', `${finalised.status} ${JSON.stringify(finalised.body).slice(0, 200)}`);
  const finalId = finalised.body?.final?.id ?? finalised.body?.id;
  check(Boolean(finalId), '定稿 id 可读', JSON.stringify(finalised.body).slice(0, 200));
  if (!finalId) return;

  const docx = await downloadText(finalId, 'docx');
  const pdf = await downloadText(finalId, 'pdf');
  writeFileSync(`${OUT}/replace.docx`, docx.bytes);
  writeFileSync(`${OUT}/replace.pdf`, pdf.bytes);
  check(docx.text.includes('new@example.invalid'), 'DOCX 正文含新邮箱', summarise(docx.text));
  check(!docx.text.includes('old@example.invalid'), 'DOCX 正文不含旧邮箱', summarise(docx.text));
  check(pdf.text.includes('new@example.invalid'), 'PDF 正文含新邮箱', summarise(pdf.text));
  check(!pdf.text.includes('old@example.invalid'), 'PDF 正文不含旧邮箱', summarise(pdf.text));

  // --- 2. delete the address, on its own draft ------------------------------
  // A separate draft keeps the replace case intact for the restart comparison:
  // the user asked for both scenarios, not for one overwriting the other.
  const second = await createDraft(draft.jobId ?? null);
  check(Boolean(second?.id), '为删除场景另起一版', JSON.stringify(second ?? {}).slice(0, 120));
  const secondEmail = (second?.picks ?? []).find((pick) => pick.text?.includes('@example.invalid'));
  check(Boolean(secondEmail), '第二版里也含合成邮箱');
  const removed = await call(`/api/career/drafts/${second.id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ removed: [secondEmail.factId] }),
  });
  check(removed.status === 200, '删除邮箱条目', String(removed.status));
  const cleared = await postJson(`/api/career/drafts/${second.id}/final`, {});
  const clearedId = cleared.body?.final?.id ?? cleared.body?.id;
  check(Boolean(clearedId), '删除后仍能定稿', `${cleared.status} ${JSON.stringify(cleared.body).slice(0, 200)}`);
  let clearedDocx = { bytes: Buffer.alloc(0), text: '' };
  let clearedPdf = { bytes: Buffer.alloc(0), text: '' };
  if (clearedId) {
    clearedDocx = await downloadText(clearedId, 'docx');
    clearedPdf = await downloadText(clearedId, 'pdf');
    writeFileSync(`${OUT}/removed.docx`, clearedDocx.bytes);
    writeFileSync(`${OUT}/removed.pdf`, clearedPdf.bytes);
  }
  check(!clearedDocx.text.includes('@example.invalid'), '删除后 DOCX 里没有任何旧地址', summarise(clearedDocx.text));
  check(!clearedPdf.text.includes('@example.invalid'), '删除后 PDF 里没有任何旧地址', summarise(clearedPdf.text));
  check(!clearedDocx.text.includes('new@example.invalid'), '删除后 DOCX 里也没有新地址', summarise(clearedDocx.text));

  // --- 3. the interview reads the frozen version ---------------------------
  const started = await postJson(`/api/career/finals/${finalId}/interview`, {
    interviewers: [{ type: 'hr', name: '李雯' }],
    locale: 'zh',
  });
  check(started.status === 201, '从定稿发起模拟面试', `${started.status} ${JSON.stringify(started.body).slice(0, 200)}`);
  const sessionId = started.body?.sessionId ?? started.body?.session?.id;
  // The session itself carries the frozen snapshot the interviewer reads, and
  // its first round is the one the chat screen posts to.
  const detail = await call(`/api/interview/${sessionId}`);
  check(detail.status === 200, '读取面试会话', String(detail.status));
  const snapshot = JSON.stringify(detail.body?.session?.resumeSnapshot ?? []);
  check(snapshot.includes('new@example.invalid'), '面试会话冻结的正文是新邮箱', summarise(snapshot));
  check(!snapshot.includes('old@example.invalid'), '面试会话冻结的正文没有旧邮箱', summarise(snapshot));
  const roundId = (detail.body?.rounds ?? [])[0]?.id;
  check(Boolean(roundId), '面试第一轮存在', summarise(JSON.stringify(detail.body?.rounds ?? []).slice(0, 80)));

  let captured = '';
  const stub = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      captured += body;
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '合成回答' } }] })}\n\n`);
      response.write('data: [DONE]\n\n');
      response.end();
    });
  });
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
  const port = stub.address().port;
  try {
    const chat = await call(`/api/interview/${sessionId}/chat`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': 'sk-synthetic',
        'x-base-url': `http://127.0.0.1:${port}/v1`,
        'x-model': 'synthetic-model',
      },
      body: JSON.stringify({ roundId, messages: [{ role: 'user', parts: [{ type: 'text', text: '我准备好了。' }] }] }),
    });
    check(chat.status === 200, '面试回答请求', `${chat.status} ${(chat.text ?? JSON.stringify(chat.body) ?? '').slice(0, 200)}`);
    check((chat.text ?? '').includes('合成回答'), '回答按流式返回给页面', (chat.text ?? '').slice(0, 120));
  } finally {
    stub.close();
  }
  check(captured.includes('new@example.invalid'), '模型收到的定稿正文含新邮箱', summarise(captured));
  check(!captured.includes('old@example.invalid'), '模型收到的定稿正文不含旧邮箱', summarise(captured));
  check(captured.includes('任职要求') || captured.includes('岗位职责'), '模型收到的请求带上了 JD', summarise(captured));

  writeFileSync(
    STATE,
    JSON.stringify(
      {
        draftId: draft.id,
        deletedDraftId: second?.id ?? null,
        finalId,
        clearedFinalId: clearedId ?? null,
        sessionId,
        roundId,
        docxSha: sha(docx.bytes),
        pdfSha: sha(pdf.bytes),
        clearedDocxSha: sha(clearedDocx.bytes),
        clearedPdfSha: sha(clearedPdf.bytes),
        emailDocx: emailOf(docx.text),
        emailPdf: emailOf(pdf.text),
      },
      null,
      2,
    ),
  );
  console.log(`  记录：${STATE}`);
}

// Filled by the top-level await at the bottom: the report only needs a stable
// digest of each downloaded file, and importing at the top would make every
// helper in this file async for one call.
let hashModule = null;
const sha = (bytes) => hashModule.createHash('sha256').update(bytes).digest('hex');
async function phaseAfter() {
  const state = JSON.parse(readFileSync(STATE, 'utf8'));
  const draft = await call(`/api/career/drafts/${state.draftId}`);
  check(draft.status === 200, '重开后仍能读到这份稿件', String(draft.status));
  const pick = (draft.body?.picks ?? []).find((item) => item.text === '邮箱：new@example.invalid');
  check(Boolean(pick), '编辑页仍是新邮箱', JSON.stringify((draft.body?.picks ?? []).map((item) => item.text).slice(0, 4)));
  check((draft.body?.previewText ?? '').includes('new@example.invalid'), '预览仍是新邮箱', summarise(draft.body?.previewText ?? ''));
  if (state.deletedDraftId) {
    const deleted = await call(`/api/career/drafts/${state.deletedDraftId}`);
    check(deleted.status === 200, '重开后仍能读到删除场景的那一版');
    const texts = (deleted.body?.picks ?? []).map((item) => item.text ?? '').join('\n');
    check(!texts.includes('@example.invalid'), '删除场景重开后仍没有任何地址');
  }

  const docx = await downloadText(state.finalId, 'docx');
  const pdf = await downloadText(state.finalId, 'pdf');
  check(sha(docx.bytes) === state.docxSha, '重开后重下的 DOCX 与重开前同一份', `${sha(docx.bytes)} vs ${state.docxSha}`);
  check(sha(pdf.bytes) === state.pdfSha, '重开后重下的 PDF 与重开前同一份', `${sha(pdf.bytes)} vs ${state.pdfSha}`);
  check(docx.text.includes('new@example.invalid'), '重开后 DOCX 仍是新邮箱');
  check(!docx.text.includes('old@example.invalid'), '重开后 DOCX 仍无旧邮箱');
  check(pdf.text.includes('new@example.invalid'), '重开后 PDF 仍是新邮箱');
  check(emailOf(docx.text) === state.emailDocx && emailOf(pdf.text) === state.emailPdf, '两种格式读到的地址一致');

  if (state.clearedFinalId) {
    const clearedDocx = await downloadText(state.clearedFinalId, 'docx');
    check(sha(clearedDocx.bytes) === state.clearedDocxSha, '删除后的定稿重下仍是同一份');
    check(!clearedDocx.text.includes('@example.invalid'), '删除后的定稿仍然没有任何地址');
  }
}

hashModule = await import('node:crypto');
if (values.phase === 'after') await phaseAfter();
else await phaseBefore();
console.log(failures === 0 ? '\n全部通过' : `\n${failures} 项未通过`);
process.exit(failures === 0 ? 0 : 1);
