'use strict';
// Run every Factory Protocol test suite in order; fail loudly on the first
// suite that exits non-zero or prints a failure summary.
const { spawnSync } = require('child_process');
const path = require('path');

const suites = [
  // Simulation engine (pure Node, no DOM)
  'sim_smoke.js',
  'sim_audit.js',
  'sim_smoke_walls.js',
  'v2_sim_test.js',
  'v2_offline_boot_test.js',
  'batch2_sim_test.js',
  'batch3_sim_test.js',
  // UI layer (real index.html + sim.js + ui.js on a patched minimal DOM)
  'id_crosscheck.js',
  'api_probe.js',
  'dom_test.js',
  'wall_test.js',
  'v2_ui_test.js',
  'batch2_ui_test.js',
  'batch3_ui_test.js',
  'edge_test.js'
];

let failed = 0;
for (const suite of suites) {
  const res = spawnSync(process.execPath, [path.join(__dirname, suite)], {
    cwd: __dirname,
    encoding: 'utf8',
    timeout: 300000
  });
  const lastLine = (res.stdout || '').trim().split('\n').pop() || '(no output)';
  const ok = res.status === 0;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${suite.padEnd(28)} ${lastLine}`);
  if (!ok && res.stderr) console.log(res.stderr.split('\n').slice(0, 5).join('\n'));
}

console.log(failed === 0
  ? `\nALL ${suites.length} SUITES PASSED`
  : `\n${failed}/${suites.length} SUITES FAILED`);
process.exit(failed === 0 ? 0 : 1);