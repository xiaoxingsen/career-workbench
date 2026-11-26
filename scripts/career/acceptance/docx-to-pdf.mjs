// Converts a .docx to PDF with Word and reports both the page count Word computes
// and the page count in the PDF it produced (two independent numbers, so a
// repagination quirk cannot fake a one-page layout).
//   node data/m1/docx-to-pdf.mjs <in.docx> [out.pdf]
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';

const input = process.argv[2];
const output = process.argv[3] ?? input.replace(/\.docx$/i, '.pdf');
if (!input) throw new Error('usage: node data/m1/docx-to-pdf.mjs <in.docx> [out.pdf]');

const ps = `
$ErrorActionPreference = 'Stop'
$word = New-Object -ComObject Word.Application
$word.Visible = $false
$doc = $word.Documents.Open('${input.replace(/\//g, '\\')}', $false, $true)
$doc.Repaginate()
Write-Output ("PAGES=" + $doc.ComputeStatistics(2))
$doc.ExportAsFixedFormat('${output.replace(/\//g, '\\')}', 17)
$doc.Close($false)
$word.Quit()
`;
const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 180000 });
const text = `${run.stdout ?? ''}${run.stderr ?? ''}`;
const wordPages = text.match(/PAGES=(\d+)/)?.[1] ?? `FAILED ${text.slice(0, 300)}`;
let pdfPages = 'n/a';
if (existsSync(output)) {
  const bytes = readFileSync(output);
  const counts = [...bytes.toString('latin1').matchAll(/\/Count\s+(\d+)/g)].map((m) => Number(m[1]));
  const typePages = (bytes.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  pdfPages = `maxCount=${counts.length ? Math.max(...counts) : 'none'} typePages=${typePages}`;
}
console.log(`wordPages=${wordPages} pdfPages=${pdfPages} pdf=${output}`);
