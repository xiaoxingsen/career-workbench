// A stand-in for the model service, OpenAI-compatible. For checking the model
// path without a key and without sending anything anywhere. Not part of the app.
//   node scripts/career/fake-model.mjs mixed      one honest, one altered-figure, one invented suggestion
//   node scripts/career/fake-model.mjs honest     only suggestions that keep the claim
//   node scripts/career/fake-model.mjs garbage    an answer that is not JSON
//   node scripts/career/fake-model.mjs down       the service is unreachable (HTTP 500)
import http from 'node:http';

let mode = process.argv[2] ?? 'mixed';
const PORT = Number(process.env.FAKE_MODEL_PORT ?? 3099);
let requests = 0;

function section(prompt, start, end) {
  const from = prompt.indexOf(start);
  const to = end ? prompt.indexOf(end, from) : -1;
  if (from < 0) return [];
  try {
    return JSON.parse(prompt.slice(from + start.length, to < 0 ? undefined : to));
  } catch {
    return [];
  }
}

// An honest rewrite: verbs swapped, every figure and claim as written.
const reword = (text) => text.replace(/负责/g, '承担').replace(/主导/g, '牵头').replace(/输出/g, '产出');

function answer(prompt) {
  const requirements = section(prompt, '招聘要求：', '\n\n简历段落：');
  const paragraphs = section(prompt, '简历段落：');
  if (mode === 'garbage') return '抱歉，我无法处理这个请求。';
  if (mode === 'honest') {
    return JSON.stringify(paragraphs.slice(0, 2).map((item, index) => ({
      factId: item.id,
      requirementId: requirements[index % Math.max(requirements.length, 1)]?.id,
      text: reword(item.text),
      reason: '与该句要求直接对应',
    })));
  }
  return JSON.stringify(paragraphs.slice(0, 3).map((item, index) => {
    const requirementId = requirements[0]?.id;
    if (index === 0) return { factId: item.id, requirementId, text: reword(item.text), reason: '与该句要求直接对应' };
    if (index === 1) return { factId: item.id, requirementId, text: item.text.replace(/\d/, (digit) => String((Number(digit) + 1) % 10)), reason: '把数字改大了' };
    return { factId: item.id, requirementId, text: '主导智能制造产线的全面数字化升级，年降本 3000 万元', reason: '凭空增加' };
  }));
}

http
  .createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      // The walkthrough switches the stand-in's behaviour while it runs: POST /__mode {"mode":"garbage"}
      if (request.url === '/__mode') {
        const next = JSON.parse(body || '{}').mode;
        if (['mixed', 'honest', 'garbage', 'down'].includes(next)) mode = next;
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ mode }));
        return;
      }
      requests += 1;
      const content = body ? JSON.parse(body) : {};
      const prompt = String(content.messages?.[0]?.content ?? '');
      console.log(`[fake-model] ${mode} request ${requests}: ${prompt.length} chars, company lines: ${(prompt.match(/公司/g) ?? []).length}`);
      if (mode === 'down') {
        response.writeHead(500, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'upstream unavailable' } }));
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          id: 'fake-1',
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: content.model ?? 'fake',
          choices: [{ index: 0, message: { role: 'assistant', content: answer(prompt) }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        }),
      );
    });
  })
  .listen(PORT, '127.0.0.1', () => console.log(`[fake-model] listening on http://127.0.0.1:${PORT} mode=${mode}`));
