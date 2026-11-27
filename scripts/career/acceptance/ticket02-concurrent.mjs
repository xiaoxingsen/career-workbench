#!/usr/bin/env node
/**
 * Two paragraph windows, the same revision, saved at the same instant.
 *
 * The old behaviour was two 200s and one silent loss: each request rewrote the
 * whole draft from its own copy of the picks. The token has to make exactly one
 * of them lose, and the loser has to be told so it can keep its text.
 */
const flag = process.argv.indexOf('--base');
const base = flag >= 0 ? process.argv[flag + 1] : (process.argv[2] ?? process.env.BASE_URL ?? 'http://127.0.0.1:30610');
let failures = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

async function json(path, init) {
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

const jobs = await fetch(`${base}/api/career/jobs`).then((r) => r.json());
const job = Array.isArray(jobs) ? jobs[0] : jobs.jobs?.[0];
const draft = await json(`/api/career/jobs/${job.id}/drafts`, {
  method: 'POST',
  body: JSON.stringify({ pages: 0, allowModel: false, allowProvisional: true }),
});
check('created a draft', draft.status === 201, `${draft.status}`);

const draftId = draft.body?.draft?.id ?? draft.body?.id;
const detail = await fetch(`${base}/api/career/drafts/${draftId}`).then((r) => r.json());
const resume = await fetch(`${base}/api/resume/${detail.resumeId}`).then((r) => r.json());
const work = (resume.sections ?? []).find((s) => s.type === 'work_experience' && s.visible !== false);
const bullets = work.content.items[0].highlights;
// The paragraph editor addresses facts, not <li> elements: picks carry the
// factId the override is keyed by.
const claimed = (detail.picks ?? []).filter((pick) => bullets.includes(pick.text)).slice(0, 2);
if (claimed.length < 2) {
  console.error('✗ this draft has fewer than two claimable paragraphs in the first job');
  process.exit(1);
}
const targets = claimed.map((pick) => ({ factId: pick.factId, text: pick.text }));
// The token belongs to the draft row: saving rewrites both rows, and the
// resume's timestamp is not the one the writer compares against.
const token = detail.updatedAt;

const send = (marker) =>
  json(`/api/career/drafts/${draftId}`, {
    method: 'PUT',
    body: JSON.stringify({
      edits: Object.fromEntries(targets.map((b) => [b.factId, `${marker}${b.text}`])),
      expectedUpdatedAt: token,
    }),
  });

const [first, second] = await Promise.all([send('甲'), send('乙')]);
const statuses = [first.status, second.status].sort();
check('one save wins, the other conflicts', statuses[0] === 200 && statuses[1] === 409, statuses.join('/'));
const conflict = [first, second].find((r) => r.status === 409);
check('the loser is told which revision it has', typeof conflict?.body?.serverRevision === 'string', conflict?.body?.serverRevision);

const after = await fetch(`${base}/api/resume/${detail.resumeId}`).then((r) => r.json());
const text = JSON.stringify((after.sections ?? []).find((s) => s.type === 'work_experience'));
const winner = first.status === 200 ? '甲' : '乙';
const loser = first.status === 200 ? '乙' : '甲';
const counts = { winner: (text.match(new RegExp(winner, 'g')) ?? []).length, loser: (text.match(new RegExp(loser, 'g')) ?? []).length };
check(
  'the stored draft has the winner, not a mix',
  counts.winner > 0 && counts.loser === 0,
  `${winner} ×${counts.winner}, ${loser} ×${counts.loser}`,
);
if (counts.loser > 0) console.log(text.slice(0, 600));

// A retry of the loser, with the revision it now sees, is a normal save.
const retry = await json(`/api/career/drafts/${draftId}`, {
  method: 'PUT',
  body: JSON.stringify({
    edits: Object.fromEntries(targets.slice(0, 1).map((b) => [b.factId, `${loser}${b.text}`])),
    expectedUpdatedAt: after.updatedAt,
  }),
});
check('the loser can retry once it refreshes', retry.status === 200, `${retry.status}`);

process.exit(failures === 0 ? 0 : 1);
