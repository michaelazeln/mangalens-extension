// Bundles and runs the engine tests (pure pixel code, no browser). Usage: node test/engine/run.mjs [name]
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
mkdirSync('test/.out', { recursive: true });
const only = process.argv[2];
let failed = 0;
for (const name of ['missed-test', 'outlined-test', 'perf-test']) {
  if (only && name !== only) continue;
  await build({ entryPoints: [`test/engine/${name}.ts`], bundle: true, platform: 'node', format: 'esm', external: ['sharp'], outfile: `test/.out/${name}.mjs`, logLevel: 'warning' });
  console.log(`=== ${name}`);
  const r = spawnSync('node', [`test/.out/${name}.mjs`], { stdio: 'inherit' });
  if (r.status) failed++;
}
console.log(failed ? `${failed} engine test(s) failed` : 'engine tests passed');
process.exit(failed ? 1 : 0);
