// Runs every *.test.mjs file here, or only the ones named: npm test labels alerts
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

const names = process.argv.slice(2), all = readdirSync(import.meta.dirname).filter(f => f.endsWith('.test.mjs'));
const files = names.length ? all.filter(f => names.includes(f.replace('.test.mjs', ''))) : all;
if (!files.length) { console.error(`No tests with that name. Choose from: ${all.map(f => f.replace('.test.mjs', '')).join(', ')}`); process.exit(1); }

const failed = files.filter(f => {
  console.log(`\n${f.replace('.test.mjs', '')}`);
  return spawnSync(process.execPath, [f], { cwd: import.meta.dirname, stdio: 'inherit' }).status !== 0;
});
console.log(failed.length ? `\nFailed: ${failed.join(', ')}` : '\nEverything passed.');
process.exit(failed.length ? 1 : 0);
