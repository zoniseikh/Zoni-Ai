#!/usr/bin/env node
/**
 * ZONI AI — Windows Desktop Runtime Verification, Packaged App Inspector & Smoke Test Suite
 *
 * Modes:
 *   --verify-platform-deps    Verify host platform TypeScript & bundler native optional packages.
 *   --verify-electron-runtime Verify installed Electron runtime binary via official `require('electron')`
 *                             resolver, version match, and Windows x64 PE32+ (AMD64) architecture.
 *   --check-installer         Validate generated ZONI-AI-Windows-Setup-x64.exe,
 *                             ZONI-AI-Windows-Portable-x64.exe, and packaged win-unpacked ASAR contents.
 *   --launch-smoke            Launch BOTH unpackaged Electron runtime AND packaged `win-unpacked/ZONI AI.exe`
 *                             on Windows to verify Main process, BrowserWindow, Renderer (`dist/index.html`),
 *                             Preload bridge (`window.ZoniDesktop`), contextIsolation/nodeIntegration=false,
 *                             and live IPC communication.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = process.cwd();
const CHECK_INSTALLER = process.argv.includes('--check-installer');
const LAUNCH_SMOKE = process.argv.includes('--launch-smoke');
const VERIFY_PLATFORM_DEPS = process.argv.includes('--verify-platform-deps');
const VERIFY_ELECTRON_RUNTIME = process.argv.includes('--verify-electron-runtime');

function inspectWindowsPeHeader(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const dosHeader = Buffer.alloc(64);
    fs.readSync(fd, dosHeader, 0, 64, 0);
    const isMz = dosHeader.toString('ascii', 0, 2) === 'MZ';
    if (!isMz) {
      return { validPe: false, isMz: false, machineHex: null, arch: 'unknown' };
    }
    const peOffset = dosHeader.readUInt32LE(0x3c);
    const peHeader = Buffer.alloc(6);
    fs.readSync(fd, peHeader, 0, 6, peOffset);
    const isPe = peHeader.toString('ascii', 0, 4) === 'PE\0\0';
    if (!isPe) {
      return { validPe: false, isMz: true, machineHex: null, arch: 'unknown' };
    }
    const machine = peHeader.readUInt16LE(4);
    const archMap = {
      0x8664: 'x64',
      0x014c: 'x86',
      0xaa64: 'arm64',
    };
    return {
      validPe: true,
      isMz: true,
      machineHex: '0x' + machine.toString(16).padStart(4, '0'),
      arch: archMap[machine] || `other(0x${machine.toString(16)})`,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function readAsarFileIndex(asarPath) {
  const fd = fs.openSync(asarPath, 'r');
  try {
    const sizeHeader = Buffer.alloc(16);
    fs.readSync(fd, sizeHeader, 0, 16, 0);
    const jsonSize = sizeHeader.readUInt32LE(12);
    assert.ok(jsonSize > 0 && jsonSize < 32 * 1024 * 1024, `Invalid ASAR header size: ${jsonSize}`);
    const jsonBuf = Buffer.alloc(jsonSize);
    fs.readSync(fd, jsonBuf, 0, jsonSize, 16);
    return JSON.parse(jsonBuf.toString('utf8'));
  } finally {
    fs.closeSync(fd);
  }
}

function asarHasEntry(asarIndex, relPath) {
  const segments = relPath.split('/').filter(Boolean);
  let node = asarIndex;
  for (const seg of segments) {
    if (!node || !node.files || !Object.prototype.hasOwnProperty.call(node.files, seg)) {
      return false;
    }
    node = node.files[seg];
  }
  return Boolean(node);
}

function resolveElectronBinary() {
  const electronPkgPath = path.join(ROOT, 'node_modules', 'electron', 'package.json');
  assert.ok(fs.existsSync(electronPkgPath), 'electron package is not installed in node_modules/electron');
  const electronPkg = JSON.parse(fs.readFileSync(electronPkgPath, 'utf8'));

  // Official Electron resolver (reads path.txt / dist/electron.exe; never guesses wrong paths)
  const resolvedPath = require(path.join(ROOT, 'node_modules', 'electron'));
  assert.ok(typeof resolvedPath === 'string' && resolvedPath.length > 0, 'require("electron") returned empty path');
  assert.ok(fs.existsSync(resolvedPath), `Resolved Electron executable missing on disk: ${resolvedPath}`);

  const distVersionPath = path.join(path.dirname(resolvedPath), 'version');
  const distVersion = fs.existsSync(distVersionPath)
    ? fs.readFileSync(distVersionPath, 'utf8').trim().replace(/^v/, '')
    : '';

  return {
    executablePath: resolvedPath,
    expectedVersion: electronPkg.version,
    distVersion,
  };
}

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

if (VERIFY_ELECTRON_RUNTIME) {
  const runtime = resolveElectronBinary();
  const stat = fs.statSync(runtime.executablePath);
  assert.ok(stat.size > 5 * 1024 * 1024, `Electron executable unexpectedly small (${stat.size} bytes)`);
  if (runtime.distVersion) {
    assert.equal(
      runtime.distVersion,
      runtime.expectedVersion,
      `Electron dist version (${runtime.distVersion}) does not match package version (${runtime.expectedVersion})`
    );
  }
  if (process.platform === 'win32') {
    const pe = inspectWindowsPeHeader(runtime.executablePath);
    assert.equal(pe.validPe, true, `Electron executable is not a valid Windows PE binary: ${runtime.executablePath}`);
    assert.equal(pe.arch, 'x64', `Expected Windows x64 Electron binary, got ${pe.arch} (${pe.machineHex})`);
    console.log(
      `[PASS] Electron runtime verified: ${runtime.executablePath} (v${runtime.distVersion || runtime.expectedVersion}, Windows ${pe.arch}, ${(stat.size / (1024 * 1024)).toFixed(1)} MB)`
    );
  } else {
    console.log(
      `[PASS] Electron runtime verified: ${runtime.executablePath} (v${runtime.distVersion || runtime.expectedVersion}, ${process.platform}-${process.arch})`
    );
  }
  process.exit(0);
}

const report = {
  timestampIso: new Date().toISOString(),
  hostPlatform: process.platform,
  hostArch: process.arch,
  nodeVersion: process.version,
  checks: [],
  artifacts: [],
  packagedAppCheck: null,
  guiSmokeTests: [],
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

function runElectronSmokeBinary(label, binaryPath, args) {
  const resultFile = path.join(
    os.tmpdir(),
    `zoni-smoke-${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${Date.now()}.json`
  );
  if (fs.existsSync(resultFile)) {
    fs.unlinkSync(resultFile);
  }

  let stdout = '';
  try {
    stdout = execFileSync(binaryPath, [...args, '--no-sandbox', '--disable-gpu'], {
      env: {
        ...process.env,
        ZONI_DESKTOP_SMOKE_TEST: '1',
        ZONI_DESKTOP_SMOKE_RESULT_FILE: resultFile,
        ELECTRON_ENABLE_LOGGING: '1',
      },
      encoding: 'utf8',
      timeout: 35000,
    });
  } catch (err) {
    const fileDetail = fs.existsSync(resultFile) ? fs.readFileSync(resultFile, 'utf8') : '';
    throw new Error(
      `${label} failed (exit=${err.status ?? 'unknown'}): ${err.message}${fileDetail ? `\nResult file: ${fileDetail}` : ''}${err.stderr ? `\nStderr: ${err.stderr}` : ''}`
    );
  }

  let parsed = null;
  if (fs.existsSync(resultFile)) {
    parsed = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    try {
      fs.unlinkSync(resultFile);
    } catch {
      // ignore cleanup error
    }
  } else {
    const markerLine = String(stdout || '')
      .split(/\r?\n/)
      .find((line) => line.includes('ZONI_ELECTRON_SMOKE_OK:'));
    assert.ok(markerLine, `${label} exited 0 without producing smoke result JSON or stdout marker.`);
    parsed = JSON.parse(
      markerLine.slice(markerLine.indexOf('ZONI_ELECTRON_SMOKE_OK:') + 'ZONI_ELECTRON_SMOKE_OK:'.length)
    );
  }

  assert.equal(parsed.ok, true, `${label} reported ok=false: ${JSON.stringify(parsed)}`);
  assert.equal(parsed.rootMounted, true, `${label} renderer #root did not mount`);
  assert.equal(parsed.contextIsolationVerified, true, `${label} contextIsolation verification failed`);
  assert.equal(parsed.nodeIntegrationDisabled, true, `${label} nodeIntegration=false verification failed`);
  assert.equal(parsed.preloadBridgeLoaded, true, `${label} window.ZoniDesktop preload bridge missing`);
  assert.equal(parsed.ipcRoundTripVerified, true, `${label} live IPC round-trip failed`);
  assert.equal(parsed.securityPolicyEnforcedOverIpc, true, `${label} IPC security policy check failed`);

  report.guiSmokeTests.push({ label, executed: true, ...parsed });
  return `Electron v${parsed.electronVersion}, packaged=${parsed.packaged}, renderer="${parsed.title}", preload+IPC+security verified`;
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
  assert.match(preloadSrc, /isElectron:\s*true/, 'preload must expose isElectron: true on window.ZoniDesktop');
  assert.match(preloadSrc, /getPlatformInfo\s*:/);
  assert.match(preloadSrc, /getPermissions\s*:/);
  assert.match(preloadSrc, /executeAction\s*:/);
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
      const pe = inspectWindowsPeHeader(fullPath);
      assert.equal(pe.validPe, true, `${exeName} does not have a valid Windows PE header`);
      report.artifacts.push({
        name: exeName,
        sizeBytes: stat.size,
        sizeMb: Number((stat.size / (1024 * 1024)).toFixed(2)),
        peHeaderValid: pe.validPe,
        peStubArch: pe.arch,
      });
    }
    return `${expectedFiles.join(' & ')} verified with valid Windows PE headers`;
  });

  runCheck('Packaged win-unpacked Electron runtime and app.asar contents validated', () => {
    const unpackedDir = path.join(ROOT, 'release/windows/win-unpacked');
    const appExe = path.join(unpackedDir, 'ZONI AI.exe');
    const asarPath = path.join(unpackedDir, 'resources', 'app.asar');
    assert.ok(fs.existsSync(appExe), `Packaged app executable missing: ${appExe}`);
    assert.ok(fs.existsSync(asarPath), `Packaged app.asar missing: ${asarPath}`);

    const exePe = inspectWindowsPeHeader(appExe);
    assert.equal(exePe.validPe, true, 'Packaged ZONI AI.exe is not a valid PE executable');
    assert.equal(exePe.arch, 'x64', `Expected x64 packaged ZONI AI.exe, got ${exePe.arch}`);

    const asarIndex = readAsarFileIndex(asarPath);
    const requiredAsarFiles = [
      'package.json',
      'electron/main.cjs',
      'electron/preload.cjs',
      'electron/desktopPolicy.cjs',
      'electron/windowsAutomation.cjs',
      'dist/index.html',
      'public/pwa-192x192.png',
    ];
    for (const rel of requiredAsarFiles) {
      assert.ok(asarHasEntry(asarIndex, rel), `Required resource missing inside app.asar: ${rel}`);
    }

    report.packagedAppCheck = {
      appExe,
      arch: exePe.arch,
      asarSizeBytes: fs.statSync(asarPath).size,
      verifiedEntries: requiredAsarFiles,
    };
    return `ZONI AI.exe (${exePe.arch}) + app.asar (${requiredAsarFiles.length} core entries verified)`;
  });
}

if (LAUNCH_SMOKE) {
  if (process.platform === 'win32') {
    runCheck('Unpackaged Electron runtime startup, renderer, preload bridge, and IPC smoke test', () => {
      const runtime = resolveElectronBinary();
      const pe = inspectWindowsPeHeader(runtime.executablePath);
      assert.equal(pe.arch, 'x64', `Expected x64 electron.exe, got ${pe.arch}`);
      return runElectronSmokeBinary('electron-runtime', runtime.executablePath, [ROOT]);
    });

    const packagedAppExe = path.join(ROOT, 'release/windows/win-unpacked/ZONI AI.exe');
    if (CHECK_INSTALLER || fs.existsSync(packagedAppExe)) {
      runCheck('Packaged ZONI AI.exe startup, ASAR renderer, preload bridge, and IPC smoke test', () => {
        assert.ok(fs.existsSync(packagedAppExe), `Packaged ZONI AI.exe not found at ${packagedAppExe}`);
        return runElectronSmokeBinary('packaged-zoni-ai-exe', packagedAppExe, []);
      });
    }
  } else {
    report.guiSmokeTests.push({
      label: 'windows-electron-launch',
      executed: false,
      reason: `Windows Electron GUI launch smoke test skipped on non-Windows host (${process.platform}). Runs on GitHub Actions windows-latest.`,
    });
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
if (report.packagedAppCheck) {
  mdLines.push(
    '',
    '## Packaged Application Integrity (`win-unpacked`)',
    `- **Executable**: \`ZONI AI.exe\` (${report.packagedAppCheck.arch})`,
    `- **app.asar**: ${(report.packagedAppCheck.asarSizeBytes / (1024 * 1024)).toFixed(2)} MB`,
    `- **Verified Entries**: ${report.packagedAppCheck.verifiedEntries.map((e) => `\`${e}\``).join(', ')}`
  );
}
if (report.guiSmokeTests.length > 0) {
  mdLines.push('', '## Electron Runtime & Packaged App Startup Verification');
  for (const t of report.guiSmokeTests) {
    if (t.executed) {
      mdLines.push(
        `- **${t.label}**: PASSED (Electron v${t.electronVersion}, packaged=${t.packaged}, contextIsolation=${t.contextIsolationVerified}, nodeIntegrationDisabled=${t.nodeIntegrationDisabled}, preloadBridge=${t.preloadBridgeLoaded}, IPC=${t.ipcRoundTripVerified}, securityIPC=${t.securityPolicyEnforcedOverIpc})`
      );
    } else {
      mdLines.push(`- **${t.label}**: SKIPPED — ${t.reason}`);
    }
  }
}
if (report.artifacts.length > 0) {
  mdLines.push('', '## Validated Windows x64 Artifacts');
  for (const a of report.artifacts) {
    mdLines.push(`- \`${a.name}\` — ${a.sizeMb} MB (PE valid: ${a.peHeaderValid}, stub arch: ${a.peStubArch})`);
  }
}
fs.writeFileSync(path.join(reportDir, 'desktop-build-report.md'), mdLines.join('\n') + '\n', 'utf8');

if (!report.passed) {
  process.exit(1);
}
console.log('ZONI AI Desktop smoke tests passed.');
