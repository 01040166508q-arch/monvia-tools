// 문법 검사: 모든 JS 파일을 node --check (ESM) 로 검증
import { execFileSync } from 'node:child_process';
import { readdirSync, statSync, copyFileSync, mkdtempSync } from 'node:fs';
import { join, extname } from 'node:path';
import { tmpdir } from 'node:os';

const roots = ['client/src', 'client/vite.config.js', 'server/src', 'scripts'];
const files = [];
function walk(p) {
  const st = statSync(p);
  if (st.isDirectory()) for (const name of readdirSync(p)) walk(join(p, name));
  else if (['.js', '.mjs'].includes(extname(p))) files.push(p);
}
for (const r of roots) walk(r);

const tmp = mkdtempSync(join(tmpdir(), 'um-check-'));
let failed = 0;
for (const file of files) {
  const tmpFile = join(tmp, file.replaceAll('/', '_') + '.mjs');
  copyFileSync(file, tmpFile);
  try {
    execFileSync(process.execPath, ['--check', tmpFile], { stdio: 'pipe' });
    console.log(`OK   ${file}`);
  } catch (e) {
    failed++;
    console.error(`FAIL ${file}\n${e.stderr?.toString() || e.message}`);
  }
}
if (failed) { console.error(`\n${failed}개 파일 문법 오류`); process.exit(1); }
console.log(`\n전체 ${files.length}개 파일 문법 검사 통과`);
