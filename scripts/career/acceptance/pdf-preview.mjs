// Renders page 1 of a PDF to PNG using the locally installed Chrome, so the
// Word-produced pagination can be eyeballed without a desktop session.
//   node data/m1/pdf-preview.mjs <file.pdf> <out.png> [pageIndex]
import { createRequire } from 'node:module';
const require = createRequire('C:/Users/14011/Desktop/岗位简历工作台/package.json');
const puppeteer = require('puppeteer-core');

const pdf = process.argv[2];
const out = process.argv[3];
if (!pdf || !out) throw new Error('usage: node data/m1/pdf-preview.mjs <file.pdf> <out.png> [pageIndex]');

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--allow-file-access-from-files'],
});
const page = await browser.newPage();
await page.setViewport({ width: 900, height: 1280, deviceScaleFactor: 1.6 });
await page.goto(`file:///${pdf.replace(/\\/g, '/')}`, { waitUntil: 'networkidle2', timeout: 60000 });
await new Promise((resolve) => setTimeout(resolve, 2500));
await page.screenshot({ path: out, fullPage: false });
await browser.close();
console.log(`screenshot=${out}`);
