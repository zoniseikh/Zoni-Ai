#!/usr/bin/env node
/**
 * ZONI AI — Windows Desktop Automated Smoke Test & Packaging Validator
 *
 * Runs locally on Linux/macOS/Windows and in GitHub Actions `windows-latest`:
 * 1. Verifies Electron main, preload, policy, automation, package.json metadata, and electron-builder config.
 * 2. Verifies cross-platform package-lock.json includes Windows x64 + Linux x64 native optional binaries
 *    (@typescript/typescript-win32-x64, @rolldown/binding-win32-x64-msvc, @tailwindcss/oxide-win32-x64-msvc, lightningcss-win32-x64-msvc).
 * 3. Verifies BrowserWindow security flags (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`).
 * 4. Runs live policy assertions: sensitive banking/OTP/password blocking, shell-injection rejection,
 *    permission enforcement, and confirmation gating for destructive window actions.
 * 5. Verifies `dist/index.html` built output exists.
 * 6. When `--check-installer` is passed, validates `ZONI-AI-Windows-Setup-x64.exe` and
 *    `ZONI-AI-Windows-Portable-x64.exe` (presence, non-empty >10MB size, valid Windows PE `MZ` header).
 * 7. When `--launch-smoke` is passed on Windows, starts Electron in `ZONI_DESKTOP_SMOKE_TEST=1` mode
 *    to verify Main process startup, loopback HTTP asset serving, Renderer load, Preload bridge, and IPC round-trip.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = process.cwd();
const CHECK_INSTALLER = process.argv.includes('--check-installer');
const LAUNCH_SMOKE = process.argv.includes('--launch-smoke');
const VERIFY_PLATFORM_DEPS = process.argv.includes('--verify-platform-deps');

if (VERIFY_PLATFORM_DEPS) {
  const plat = process.platform;
  const arch = process.arch;
  const tsPkg = `node_modules/@typescript/typescript-${plat}-${arch}/package.json`;
  const requiredOnDisk = [tsPkg];
  if (plat === 'win32' && arch === 'x64') {
    requiredOnDisk.push(
      'node_modules/@rolldown/binding-win32-x64-msvc/package.json',
      'node_modules/@tailwindcss/oxide-win32-x64-msvc/package.json',
      'node_modules/lightningcss-win32-x64-msvc/package.json'
    );
  }
  for (const rel of requiredOnDisk) {
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), `Missing platform native package on disk: ${rel}`);
    console.log(`[PASS] Platform package present on disk: ${rel}`);
  }
  const { default: getExePath } = await import(
    new URL('../node_modules/typescript/lib/getExePath.js', import.meta.url).href
  );
  const resolvedExe = getExePath();
  assert.ok(fs.existsSync(resolvedExe), `Resolved TypeScript binary missing: ${resolvedExe}`);
  console.log(`[PASS] TypeScript native binary resolved: ${resolvedExe}`);
  process.exit(0);
}

const report = {
  timestampIso: new Date().toISOString(),
  hostPlatform: process.platform,
  hostArch: process.arch,
  nodeVersion: process.version,
  checks: [],
  artifacts: [],
  guiSmokeTest: null,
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

runCheck('Electron desktop files and package.json metadata valid', () => {
  const requiredFiles = [
    'electron/main.cjs',
    'electron/preload.cjs',
    'electron/desktopPolicy.cjs',
    'electron/windowsAutomation.cjs',
    'electron/electron-builder.yml',
    'public/pwa-192x192.png',
    'public/pwa-512x512.png',
  ];
  for (const rel of requiredFiles) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `Missing required file: ${rel}`);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.main, 'electron/main.cjs', 'package.json main must point to electron/main.cjs');
  assert.ok(pkg.version && pkg.version !== '0.0.0', 'package.json version must be set');
  return `${requiredFiles.length} desktop files verified, main=${pkg.main}, v${pkg.version}`;
});

runCheck('Cross-platform package-lock.json includes Windows x64 & Linux x64 native binaries', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const pkgs = lock.packages || {};
  const requiredNativeKeys = [
    'node_modules/@typescript/typescript-win32-x64',
    'node_modules/@typescript/typescript-linux-x64',
    'node_modules/@rolldown/binding-win32-x64-msvc',
    'node_modules/@tailwindcss/oxide-win32-x64-msvc',
    'node_modules/lightningcss-win32-x64-msvc',
    'node_modules/@esbuild/win32-x64',
  ];
  for (const key of requiredNativeKeys) {
    assert.ok(pkgs[key], `Missing cross-platform lockfile entry: ${key}`);
    assert.ok(pkgs[key].resolved, `Missing resolved URL in package-lock.json for ${key}`);
    assert.ok(pkgs[key].integrity, `Missing integrity hash in package-lock.json for ${key}`);
  }
  return `${requiredNativeKeys.length} critical cross-platform optional packages verified in package-lock.json`;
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

  const shellAttempt = policy.validateDesktopActionRequest({
    actionType: 'keyboard_type',
    args: { text: 'powershell -enc AAAA && rm -rf /' },
  });
  assert.equal(shellAttempt.valid, false);
  assert.equal(shellAttempt.status, 'blocked');

  const unauthScreen = policy.validateDesktopActionRequest(
    { actionType: 'capture_screen', args: {} },
    { ...policy.DEFAULT_DESKTOP_PERMISSIONS, screenCaptureAuthorized: false }
  );
  assert.equal(unauthScreen.valid, false);
  assert.equal(unauthScreen.status, 'permission_missing');

  const closeWin = policy.validateDesktopActionRequest({
    actionType: 'window_close',
    args: { titleQuery: 'Notepad' },
  });
  assert.equal(closeWin.valid, true);
  assert.equal(closeWin.request.requiresConfirmation, true);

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
    const expectedFiles = [
      'ZONI-AI-Windows-Setup-x64.exe',
      'ZONI-AI-Windows-Portable-x64.exe',
    ];

    for (const exeName of expectedFiles) {
      const fullPath = path.join(outDir, exeName);
      assert.ok(
        fs.existsSync(fullPath),
        `Expected Windows executable not found: ${fullPath} (present: ${fs.readdirSync(outDir).join(', ')})`
      );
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
    return `${expectedFiles.join(' & ')} verified with valid PE MZ headers`;
  });
}

if (LAUNCH_SMOKE) {
  if (process.platform === 'win32') {
    runCheck('Electron main process, renderer, preload bridge, and IPC startup smoke test', () => {
      const electronExe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
      assert.ok(fs.existsSync(electronExe), `Electron binary not found at ${electronExe}`);
      const stdout = execFileSync(electronExe, [ROOT, '--no-sandbox', '--disable-gpu'], {
        env: { ...process.env, ZONI_DESKTOP_SMOKE_TEST: '1' },
        encoding: 'utf8',
        timeout: 30000,
      });
      const markerLine = stdout
        .split(/\r?\n/)
        .find((line) => line.includes('ZONI_ELECTRON_SMOKE_OK:'));
      assert.ok(markerLine, `Electron smoke test did not emit OK marker. Output:\n${stdout}`);
      const jsonStr = markerLine.slice(markerLine.indexOf('ZONI_ELECTRON_SMOKE_OK:') + 'ZONI_ELECTRON_SMOKE_OK:'.length);
      const parsed = JSON.parse(jsonStr);
      assert.equal(parsed.ok, true);
      assert.equal(parsed.rootMounted, true);
      report.guiSmokeTest = { executed: true, ...parsed };
      return `Renderer loaded ("${parsed.title}"), ZoniDesktop IPC verified on Electron ${parsed.electronVersion}`;
    });
  } else {
    report.guiSmokeTest = {
      executed: false,
      reason: `Windows GUI Electron launch smoke test skipped on non-Windows host (${process.platform}). Runs on GitHub Actions windows-latest.`,
    };
    console.log(`[SKIP] Windows Electron GUI launch smoke test — host is ${process.platform}`);
  }
}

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
  `- **Host Platform**: ${report.hostPlatform} (${report.hostArch})`,
  `- **Node Version**: ${report.nodeVersion}`,
  `- **Overall Result**: ${report.passed ? 'PASSED' : 'FAILED'}`,
  '',
  '## Smoke & Packaging Checks',
  ...report.checks.map(
    (c) => `- [${c.status}] **${c.name}**${c.detail ? `: ${c.detail}` : ''}${c.error ? `: ${c.error}` : ''}`
  ),
];
if (report.guiSmokeTest) {
  mdLines.push('', '## Electron Runtime Startup Verification');
  if (report.guiSmokeTest.executed) {
    mdLines.push(
      `- **Main + Renderer + Preload Bridge + IPC**: PASSED (Electron ${report.guiSmokeTest.electronVersion}, title: "${report.guiSmokeTest.title}")`
    );
  } else {
    mdLines.push(`- **Status**: SKIPPED — ${report.guiSmokeTest.reason}`);
  }
}
if (report.artifacts.length > 0) {
  mdLines.push('', '## Validated Windows x64 Artifacts');
  for (const a of report.artifacts) {
    mdLines.push(`- \`${a.name}\` — ${a.sizeMb} MB (PE MZ header valid: ${a.peHeaderValid})`);
  }
}
fs.writeFileSync(path.join(reportDir, 'desktop-build-report.md'), mdLines.join('\n') + '\n', 'utf8');

if (!report.passed) {
  process.exit(1);
}
console.log('ZONI AI Desktop smoke tests passed.');
