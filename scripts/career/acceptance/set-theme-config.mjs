// Sets the Word theme options on a résumé row, so layout experiments do not need a rebuild.
//   node data/m1/set-theme-config.mjs <resumeId|all-drafts> '<json>'
import Database from 'better-sqlite3';

const dbPath = 'C:/Users/14011/Desktop/岗位简历工作台/data/accept/jade.db';
const [target, json] = process.argv.slice(2);
if (!target || !json) throw new Error("usage: node data/m1/set-theme-config.mjs <resumeId|all-drafts> '<json>'");
JSON.parse(json);

const db = new Database(dbPath);
if (target === 'all-drafts') {
  const rows = db.prepare('select distinct resume_id as id from career_drafts').all();
  const update = db.prepare('update resumes set theme_config = ?, updated_at = ? where id = ?');
  for (const row of rows) {
    update.run(json, new Date().toISOString(), row.id);
    console.log('set', row.id);
  }
} else {
  const info = db.prepare('update resumes set theme_config = ?, updated_at = ? where id = ?').run(json, new Date().toISOString(), target);
  console.log('updated', info.changes, 'row(s)');
}
db.close();
