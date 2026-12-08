#!/usr/bin/env node
/**
 * ZONI AI — Windows Desktop Automated Smoke Test & Packaging Validator
 *
 * Runs locally on Linux/macOS/Windows and in GitHub Actions `windows-latest`:
 * 1. Verifies Electron main, preload, policy, automation, and electron-builder config exist & parse cleanly.
 * 2. Verifies BrowserWindow security flags (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`).
 * 3. Runs live policy assertions: sensitive banking/OTP/password blocking, shell-injection rejection,
 *    permission enforcement, and confirmation gating for destructive window actions.
 * 4. Verifies `dist/index.html` built output exists.
 * 5. When `--check-installer` is passed, validates the generated Windows x64 NSIS Setup EXE and Portable EXE
 *    (presence, non-empty size, valid Windows PE `MZ` header) and writes JSON + Markdown build reports.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = process.cwd();
const CHECK_INSTALLER = process.argv.includes('--check-installer');

const report = {
  timestampIso: new Date().toISOString(),
  hostPlatform: process.platform,
  nodeVersion: process.version,
  checks: [],
  artifacts: [],
  passed: true,
};

function runCheck(name, fn) {
  try {
    const detail = fn();
    report.checks.push({ name, status: 'PASSED', detail: detail || 'ok' });
    console.log(`[PASS] ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (err) {
    report.passed = false;
    report.checks.push({ name, status: 'FAILED', error: err.message });
    console.error(`[FAIL] ${name} — ${err.message}`);
  }
}

runCheck('Electron desktop files present', () => {
  const requiredFiles = [
    'electron/main.cjs',
    'electron/preload.cjs',
    'electron/desktopPolicy.cjs',
    'electron/windowsAutomation.cjs',
    'electron/electron-builder.yml',
    'public/pwa-512x512.png',
  ];
  for (const rel of requiredFiles) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing required file: ${rel}`);
  }
  return `${requiredFiles.length} core desktop files verified`;
});

runCheck('Electron BrowserWindow security hardening verified', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.match(mainSrc, /contextIsolation:\s*true/);
  assert.match(mainSrc, /nodeIntegration:\s*false/);
  assert.match(mainSrc, /sandbox:\s*true/);
  assert.match(mainSrc, /webSecurity:\s*true/);

  const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron/preload.cjs'), 'utf8');
  assert.match(preloadSrc, /contextBridge\.exposeInMainWorld\(['"]ZoniDesktop['"]/);
  assert.doesNotMatch(
    preloadSrc,
    /require\s*\(\s*['"](?:child_process|fs|os|net|http|https|vm)['"]\s*\)/,
    'preload must never import dangerous Node built-ins'
  );
  return 'contextIsolation=true, nodeIntegration=false, sandbox=true';
});

runCheck('Desktop security policy blocks sensitive screens, shell payloads, and gates destructive actions', () => {
  const policy = require(path.join(ROOT, 'electron/desktopPolicy.cjs'));

  // 1. Banking / password / OTP screen block
  const bankCheck = policy.evaluateSensitiveContext({
    windowTitle: 'HDFC NetBanking - Enter OTP',
    processName: 'msedge',
  });
  assert.equal(bankCheck.blocked, true);

  const pwdMgrCheck = policy.evaluateSensitiveContext({
    windowTitle: 'Vault',
    processName: 'Bitwarden',
  });
  assert.equal(pwdMgrCheck.blocked, true);

  // 2. Shell injection rejection
  const shellAttempt = policy.validateDesktopActionRequest({
    actionType: 'keyboard_type',
    args: { text: 'powershell -enc AAAA && rm -rf /' },
  });
  assert.equal(shellAttempt.valid, false);
  assert.equal(shellAttempt.status, 'blocked');

  // 3. Explicit screen capture consent enforcement
  const unauthScreen = policy.validateDesktopActionRequest(
    { actionType: 'capture_screen', args: {} },
    { ...policy.DEFAULT_DESKTOP_PERMISSIONS, screenCaptureAuthorized: false }
  );
  assert.equal(unauthScreen.valid, false);
  assert.equal(unauthScreen.status, 'permission_missing');

  // 4. Destructive action confirmation gate
  const closeWin = policy.validateDesktopActionRequest({
    actionType: 'window_close',
    args: { titleQuery: 'Notepad' },
  });
  assert.equal(closeWin.valid, true);
  assert.equal(closeWin.request.requiresConfirmation, true);

  // 5. Allowlisted app resolution & unallowlisted binary block
  const calc = policy.validateDesktopActionRequest({
    actionType: 'launch_app',
    args: { appName: 'Calculator' },
  });
  assert.equal(calc.valid, true);
  assert.equal(calc.request.args.target, 'calc.exe');

  const evilApp = policy.validateDesktopActionRequest({
    actionType: 'launch_app',
    args: { appName: 'cmd.exe' },
  });
  assert.equal(evilApp.valid, false);
  assert.equal(evilApp.status, 'blocked');

  return 'All 5 desktop policy invariants verified';
});

runCheck('Native Windows automation module loads and reports system info honestly', () => {
  const automation = require(path.join(ROOT, 'electron/windowsAutomation.cjs'));
  const sysInfo = automation.getSystemInfo();
  assert.ok(sysInfo.cpuCount >= 1);
  assert.ok(sysInfo.totalMemoryGb > 0);
  return `${sysInfo.osType} (${sysInfo.arch}), nativeWin=${sysInfo.nativeWindowsAutomationAvailable}`;
});

runCheck('Built frontend bundle dist/index.html exists', () => {
  const distIndex = path.join(ROOT, 'dist/index.html');
  assert.ok(fs.existsSync(distIndex), 'dist/index.html missing — run npm run build first');
  const html = fs.readFileSync(distIndex, 'utf8');
  assert.match(html, /<html/i);
  return `${fs.statSync(distIndex).size} bytes`;
});

if (CHECK_INSTALLER) {
  runCheck('Packaged Windows x64 Setup EXE and Portable EXE validated', () => {
    const outDir = path.join(ROOT, 'release/windows');
    assert.ok(fs.existsSync(outDir), `Missing output directory: ${outDir}`);
    const entries = fs.readdirSync(outDir);
    const setupExe = entries.find((f) => /^ZONI-AI-Setup-.*-x64\.exe$/i.test(f));
    const portableExe = entries.find((f) => /^ZONI-AI-Portable-.*-x64\.exe$/i.test(f));
    assert.ok(setupExe, `Setup EXE not found in ${outDir} (found: ${entries.join(', ')})`);
    assert.ok(portableExe, `Portable EXE not found in ${outDir} (found: ${entries.join(', ')})`);

    for (const exeName of [setupExe, portableExe]) {
      const fullPath = path.join(outDir, exeName);
      const stat = fs.statSync(fullPath);
      assert.ok(stat.size > 10 * 1024 * 1024, `${exeName} is unexpectedly small (${stat.size} bytes)`);
      const header = Buffer.alloc(2);
      const fd = fs.openSync(fullPath, 'r');
      try {
        fs.readSync(fd, header, 0, 2, 0);
      } finally {
        fs.closeSync(fd);
      }
      assert.equal(header.toString('ascii'), 'MZ', `${exeName} does not have a valid Windows PE MZ header`);
      report.artifacts.push({
        name: exeName,
        sizeBytes: stat.size,
        sizeMb: Number((stat.size / (1024 * 1024)).toFixed(2)),
        peHeaderValid: true,
      });
    }
    return `${setupExe} & ${portableExe} verified with valid PE headers`;
  });
}

// Write machine-readable and human-readable Desktop Build Report
const reportDir = path.join(ROOT, 'release/windows');
fs.mkdirSync(reportDir, { recursive: true });
fs.writeFileSync(
  path.join(reportDir, 'desktop-build-report.json'),
  JSON.stringify(report, null, 2),
  'utf8'
);

const mdLines = [
  '# ZONI AI — Windows Desktop Build & Smoke Test Report',
  '',
  `- **Timestamp**: ${report.timestampIso}`,
  `- **Host Platform**: ${report.hostPlatform}`,
  `- **Node Version**: ${report.nodeVersion}`,
  `- **Overall Result**: ${report.passed ? 'PASSED' : 'FAILED'}`,
  '',
  '## Smoke Checks',
  ...report.checks.map((c) => `- [${c.status}] **${c.name}**${c.detail ? `: ${c.detail}` : ''}${c.error ? `: ${c.error}` : ''}`),
];
if (report.artifacts.length > 0) {
  mdLines.push('', '## Validated Windows Artifacts');
  for (const a of report.artifacts) {
    mdLines.push(`- \`${a.name}\` — ${a.sizeMb} MB (PE MZ header valid: ${a.peHeaderValid})`);
  }
}
fs.writeFileSync(path.join(reportDir, 'desktop-build-report.md'), mdLines.join('\n') + '\n', 'utf8');

if (!report.passed) {
  process.exit(1);
}
console.log('ZONI AI Desktop smoke tests passed.');
