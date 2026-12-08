/**
 * Run against a packaged resources/standalone directory with Node 22:
 * node scripts/career/acceptance/optimizer-navigation.mjs <standalone-dir> <chromium-executable>
 * Uses a disposable database, browser profile, and controlled AI responses.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';

const [directory, executablePath] = process.argv.slice(2);
if (!directory || !executablePath) throw new Error('Expected standalone directory and Chromium executable');
const standalone = resolve(directory);
const workspace = await mkdtemp(join(tmpdir(), 'cw-optimizer-test-'));
const listener = net.createServer().listen(0, '127.0.0.1');
await once(listener, 'listening');
const port = listener.address().port;
await new Promise((done) => listener.close(done));
const origin = 'http://127.0.0.1:' + port;
const server = spawn(process.execPath, ['server.js'], {
  cwd: standalone, windowsHide: true, stdio: 'ignore',
  env: { ...process.env, NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: String(port),
    JADE_RUNTIME: 'desktop', DB_TYPE: 'sqlite', SQLITE_PATH: join(workspace, 'fixture.db'),
    JADE_MIGRATIONS_DIR: join(standalone, 'drizzle', 'migrations'), AUTH_SECRET: randomUUID() },
});
const exited = once(server, 'exit');
let browser;
const original = '核对合成流程中的异常记录。';
const replacement = '完成合成流程的异常复核。';
const group = '合成项目组';
const fact = { id: 'fixture-point', kind: 'bullet', text: original, section: '工作经历', group, block: group,
  confirmed: true, provisional: false, archived: false, tags: [], numbers: [], sources: [], delivery: 'unknown' };

async function api(path, method = 'GET', body) {
  const res = await fetch(origin + '/api/career/' + path, { method, headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body) });
  assert.ok(res.ok, path + ' returned ' + res.status);
  return res.json();
}

async function clickText(page, selector, text) {
  const handle = await page.waitForFunction((selector, text) => [...document.querySelectorAll(selector)]
    .find((el) => el.textContent.trim() === text && el.getClientRects().length && !el.disabled),
  { polling: 'raf' }, selector, text);
  await handle.asElement().click();
  await handle.dispose();
}

async function exerciseDiscoveryNavigation() {
  const page = await browser.newPage();
  try {
    await page.setRequestInterception(true);
    page.on('request', async (req) => {
      const url = new URL(req.url());
      if (url.origin !== origin && !['data:', 'blob:'].includes(url.protocol)) {
        await req.abort().catch(() => {});
        return;
      }
      // Allow time for the discovery filter to render while the next route is loading.
      if (url.pathname.endsWith('/career/master') && req.headers().rsc === '1') await delay(500);
      await req.continue().catch(() => {});
    });
    await page.goto(origin + '/zh/career/discover', { waitUntil: 'networkidle2' });
    const search = 'input[placeholder^="筛选公司"]';
    await page.type(search, 'test');
    await page.type(search, 'ing');
    await page.click('nav a[href$="/career/master"]');
    await page.waitForFunction(() => location.pathname.endsWith('/career/master') &&
      document.querySelector('[data-fact-id="fixture-point"]')?.getClientRects().length, { timeout: 6000 });
    assert.ok(new URL(page.url()).pathname.endsWith('/career/master'));
    console.log('PASS a user can switch away immediately after filtering jobs');
  } finally {
    await page.close();
  }
}

async function exercise(mode, scenario, materialId) {
  const changeMaterial = scenario === 'changed source';
  // The successful single-point case traverses the real optimize API and SDK. Hold only the model reply.
  const provider = mode === 'single' && scenario === 'success' ? createServer() : null;
  const page = await browser.newPage();
  try {
    if (provider) {
      provider.listen(0, '127.0.0.1');
      await once(provider, 'listening');
    }
    await page.evaluateOnNewDocument(() => {
      localStorage.setItem('jade_api_key', 'fixture-only');
      localStorage.setItem('cw_onboarding_dismissed', '1');
    });
    await page.setRequestInterception(true);
    let pending, calls = 0;
    const reads = [];
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (req.method() === 'GET') reads.push(url.pathname);
      if (url.origin === origin && url.pathname === '/api/career/master/optimize' && req.method() === 'POST') {
        calls++;
        pending = req;
        if (provider) void req.continue({ headers: {
          ...req.headers(), 'x-provider': 'openai', 'x-model': 'fixture',
          'x-base-url': 'http://127.0.0.1:' + provider.address().port + '/v1',
        } }).catch(() => {});
      } else if (url.origin === origin || ['blob:', 'data:'].includes(url.protocol)) {
        void req.continue().catch(() => {});
      } else {
        void req.abort().catch(() => {});
      }
    });
    await page.goto(origin + '/zh/career/master', { waitUntil: 'networkidle2' });
    await clickText(page, mode === 'group' ? 'button' : '[data-fact-id="fixture-point"] button', mode === 'group' ? '整段 AI 优化' : 'AI 优化');
    const issued = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/career/master/optimize', { timeout: 5000 });
    const providerCall = provider ? once(provider, 'request', { signal: AbortSignal.timeout(10000) }) : null;
    await clickText(page, 'button', '开始生成');
    await issued;
    assert.ok(pending, 'expected a held optimization request');
    assert.equal(JSON.parse(pending.postData()).mode, mode);
    let modelReply;
    if (providerCall) {
      const [incoming, reply] = await providerCall;
      assert.equal(incoming.url, '/v1/chat/completions');
      let body = '';
      for await (const chunk of incoming) body += chunk;
      assert.ok(body.includes(original), 'the model received the original experience');
      modelReply = reply;
    }
    reads.length = 0;
    const tab = await page.$('nav a[href$="/career/jobs"]');
    await tab.scrollIntoView();
    assert.ok(await tab.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }), 'the global header must not cover the career tab after scrolling down to a resume point');
    await tab.click();
    await page.waitForFunction(() => location.pathname.endsWith('/career/jobs') &&
      [...document.querySelectorAll('h1')].some((h) => h.textContent.includes('AI 简历定制')), { timeout: 6000 });
    await page.waitForNetworkIdle({ idleTime: 100, concurrency: 1 });
    assert.ok(!reads.includes('/api/career/master') && !reads.includes('/api/career/delivery'),
      'switching to jobs must not fetch the master or the delivery queue');
    const masterLink = 'nav a[href$="/career/master"]';
    if (mode === 'group') {
      await page.click(masterLink);
      await waitForPending(page);
      await page.click('nav a[href$="/career/discover"]');
      await page.waitForFunction(() => [...document.querySelectorAll('h1')].some((h) => h.textContent.includes('意向采岗')));
    }
    if (changeMaterial) await api('materials/' + materialId, 'PATCH', { positioning: 'domain_study', linkedGroups: [] });
    const usedMaterials = [{ id: materialId, title: '合成资料', positioning: 'verified_work' }];
    const item = { id: fact.id, original, suggested: replacement, reason: '测试', changed: true, riskFlags: [] };
    const response = mode === 'single' ? { ...item, usedMaterials } : { summary: replacement, items: [item], usedMaterials };
    if (scenario === 'model error') {
      await pending.respond({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '合成模型暂时不可用' }) });
      await page.click(masterLink);
      await page.waitForFunction(() => document.body.innerText.includes('合成模型暂时不可用'));
      assert.equal(calls, 1);
      console.log('PASS', mode, 'background failure visible on return');
      return;
    }
    if (modelReply) {
      modelReply.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        id: 'fixture-response', object: 'chat.completion', created: 1, model: 'fixture',
        choices: [{ index: 0, finish_reason: 'stop', message: {
          role: 'assistant', content: JSON.stringify({ text: replacement, reason: '合成测试' }),
        } }],
      }));
    } else {
      await pending.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(response) });
    }
    await page.click(masterLink);
    const button = await page.waitForFunction((mode, stale, text) => {
      const buttons = [...document.querySelectorAll('button')];
      const apply = buttons.find((b) => b.getClientRects().length && (mode === 'group'
        ? b.textContent.includes('采用已勾选的') : b.textContent.trim() === '采用这句话'));
      const warned = document.body.innerText.includes('引用素材已更新');
      return document.body.innerText.includes(text) && apply && warned === stale && apply.disabled === stale;
    }, { polling: 'raf' }, mode, changeMaterial, replacement);
    await button.dispose();
    assert.equal(calls, 1);
    assert.equal((await api('master')).facts[0].text, original);
    if (mode === 'single' && !changeMaterial) {
      reads.length = 0;
      const written = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/career/master' &&
        res.request().method() === 'PUT' && res.ok());
      await clickText(page, 'button', '采用这句话');
      await written;
      await page.waitForNetworkIdle({ idleTime: 200 });
      const saved = await api('master');
      assert.equal(saved.facts[0].text, replacement);
      assert.equal(reads.filter((path) => path === '/api/career/master').length, 1, 'read the saved revision once');
      await api('master', 'PUT', { baseRevision: saved.revision, facts: [fact], note: '重置合成样本' });
      console.log('PASS manual acceptance saves the suggestion and reads back one revision');
    }
    console.log('PASS', mode, changeMaterial ? 'changed material requires regeneration' : 'result available for manual review');
  } finally {
    if (provider?.listening) {
      provider.closeAllConnections();
      await new Promise((done) => provider.close(done));
    }
    await page.close();
  }
}

async function exerciseStudio() {
  const { draftId } = await api('jobs/quick-tailor', 'POST', {
    company: '合成工作室', title: '流程复核', jd: '核对异常流程与需求记录。',
  });
  const page = await browser.newPage();
  const path = '/api/career/drafts/' + draftId + '/compose';
  const holds = [];
  try {
    await page.evaluateOnNewDocument(() => localStorage.setItem('jade_api_key', 'fixture-only'));
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.origin === origin && url.pathname === path && req.method() === 'POST') holds.push(req);
      else if (url.origin === origin || ['data:', 'blob:'].includes(url.protocol)) void req.continue().catch(() => {});
      else void req.abort().catch(() => {});
    });
    const openFromHub = async () => {
      await page.click('nav a[href$="/career/jobs"]');
      const link = 'a[href$="/career/jobs/' + draftId + '"]';
      await page.waitForSelector(link, { visible: true });
      await page.click(link);
      await page.waitForFunction(() => [...document.querySelectorAll('h1')].some((h) =>
        h.getClientRects().length && h.textContent.includes('合成工作室')));
    };
    const issued = page.waitForRequest((req) => new URL(req.url()).pathname === path, { timeout: 12000 });
    await page.goto(origin + '/zh/career/jobs/' + draftId, { waitUntil: 'domcontentloaded' });
    await issued;
    await page.click('nav a[href$="/career/discover"]');
    await page.waitForFunction(() => location.pathname.endsWith('/career/discover'));
    await openFromHub();
    await page.waitForFunction(() => document.body.innerText.includes('AI 通盘重写中'));
    assert.equal(holds.length, 1, 'returning to the draft must not launch a second composition');
    await page.click('nav a[href$="/career/master"]');
    await page.waitForSelector('[data-fact-id="fixture-point"]', { visible: true });
    // Save a deterministic draft through the actual compose service, then deliver the held response.
    const payload = JSON.parse(holds[0].postData());
    const result = await api('drafts/' + draftId + '/compose', 'POST', { ...payload, allowLocalFallback: true });
    await holds[0].respond({ status: 200, contentType: 'application/json', body: JSON.stringify(result) });
    await page.waitForNetworkIdle({ idleTime: 150 });
    await openFromHub();
    await page.waitForFunction((strategy) => document.body.innerText.includes(strategy), {}, result.holisticPlan.strategySummary[0]);
    assert.equal(holds.length, 1);
    assert.equal((await api('master')).facts[0].text, original);
    console.log('PASS reopen the same composing draft, show the saved plan, and send exactly one compose request');
    const retry = page.waitForRequest((req) => new URL(req.url()).pathname === path);
    await clickText(page, 'button', '重新让 AI 通盘定制');
    await retry;
    await page.click('nav a[href$="/career/discover"]');
    await page.waitForFunction(() => location.pathname.endsWith('/career/discover'));
    await holds[1].respond({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '合成工作室服务暂时不可用' }) });
    await page.waitForNetworkIdle({ idleTime: 150 });
    await openFromHub();
    await page.waitForFunction(() => document.body.innerText.includes('合成工作室服务暂时不可用'));
    assert.equal(holds.length, 2);
    console.log('PASS a failed background recomposition remains visible when the draft is reopened');
  } finally {
    await page.close();
  }
}

async function waitForPending(page) {
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) =>
    b.getClientRects().length && b.disabled && b.textContent.trim() === '生成中…'));
}

try {
  let ready = false;
  for (let attempt = 0; attempt < 100 && server.exitCode === null; attempt++) {
    ready = await fetch(origin + '/api/career/master').then((r) => r.ok).catch(() => false);
    if (ready) break;
    await delay(100);
  }
  assert.ok(ready, 'standalone server did not start with the fixture database');
  await api('master', 'PUT', { baseRevision: 0, facts: [fact], note: '合成回归样本' });
  const material = await api('materials', 'POST', { title: '合成资料', summary: '流程复核参考' });
  await api('materials/' + material.id, 'PATCH', { positioning: 'verified_work', linkedGroups: [group] });
  browser = await puppeteer.launch({ executablePath, headless: true, userDataDir: join(workspace, 'browser'),
    args: ['--disable-background-networking', '--disable-sync', '--no-first-run'] });
  await exerciseStudio();
  await exerciseDiscoveryNavigation();
  await exercise('single', 'success', material.id);
  await exercise('group', 'success', material.id);
  await exercise('single', 'model error', material.id);
  await exercise('single', 'changed source', material.id);
} finally {
  await browser?.close();
  if (server.exitCode === null) server.kill();
  await exited;
  await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
}
