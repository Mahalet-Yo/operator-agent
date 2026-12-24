// Builds pkg/ (world.yaml + scenarios/<id>/*) and zips it to package.zip; prints base64 size.
// Usage: node pack.mjs [slug ...]   (default: every scenario dir)
import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const want = process.argv.slice(2);
rmSync('pkg', { recursive: true, force: true }); mkdirSync('pkg/scenarios', { recursive: true });
writeFileSync('pkg/world.yaml', JSON.stringify(JSON.parse(readFileSync('world.json', 'utf8'))));
for (const d of readdirSync('scenarios')) {
  if (!statSync(`scenarios/${d}`).isDirectory() || (want.length && !want.includes(d))) continue;
  mkdirSync(`pkg/scenarios/${d}`, { recursive: true });
  for (const f of ['scenario.yaml', 'sealed.yaml', 'rubric.yaml'])
    writeFileSync(`pkg/scenarios/${d}/${f}`, JSON.stringify(JSON.parse(readFileSync(`scenarios/${d}/${f}`, 'utf8'))));
}
rmSync('package.zip', { force: true });
execFileSync("C:/Windows/System32/tar.exe", ["-a", "-c", "-f", "../package.zip", ...(process.env.NOWORLD ? [] : ["world.yaml"]), "scenarios"], { cwd: "pkg" });
const b = readFileSync('package.zip').toString('base64');
writeFileSync('package.b64', b);
console.log('zip base64 bytes', b.length);
