'use strict';
// Run every Factory Protocol test suite in order; fail loudly on the first
// suite that exits non-zero or prints a failure summary. A suite file that
// does not exist yet is reported as SKIP (not a failure) so batches can land
// sim + UI halves independently.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// Preferred execution order (sim first for fast failure detection). Any
// other *_test.js file in this directory is AUTO-DISCOVERED and appended
// alphabetically, so new suites self-register without editing this file.
const preferred = [
  // Simulation engine (pure Node, no DOM)
  'sim_smoke.js',
  'sim_audit.js',
  'sim_smoke_walls.js',
  'v2_sim_test.js',
  'v2_offline_boot_test.js',
  'batch2_sim_test.js',
  'batch3_sim_test.js',
  'batch4_sim_test.js',
  'batch5_sim_test.js',
  // UI layer (real index.html + sim.js + ui.js on a patched minimal DOM)
  'id_crosscheck.js',
  'api_probe.js',
  'dom_test.js',
  'wall_test.js',
  'v2_ui_test.js',
  'batch2_ui_test.js',
  'batch3_ui_test.js',
  'batch4_ui_test.js',
  'batch5_ui_test.js',
  'edge_test.js'
];

const discovered = fs.readdirSync(__dirname)
  .filter((f) => f.endsWith('_test.js') && !preferred.includes(f))
  .sort();
const suites = [...preferred, ...discovered];
if (discovered.length > 0) {
  console.log(`(auto-discovered suites: ${discovered.join(', ')})`);
}

let failed = 0;
let skipped = 0;
for (const suite of suites) {
  const suitePath = path.join(__dirname, suite);
  if (!fs.existsSync(suitePath)) {
    skipped++;
    console.log(`SKIP  ${suite.padEnd(28)} (suite file not present)`);
    continue;
  }
  const res = spawnSync(process.execPath, [suitePath], {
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

const summary = failed === 0
  ? `\nALL ${suites.length - skipped} PRESENT SUITES PASSED${skipped > 0 ? ` (${skipped} SKIPPED)` : ''}`
  : `\n${failed}/${suites.length - skipped} PRESENT SUITES FAILED${skipped > 0 ? ` (${skipped} SKIPPED)` : ''}`;
console.log(summary);
process.exit(failed === 0 ? 0 : 1);