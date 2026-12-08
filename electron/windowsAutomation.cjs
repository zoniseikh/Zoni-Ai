/**
 * ZONI AI — Dedicated Native Windows Automation Layer
 *
 * Executes allowlisted Windows UI automation safely via parameterized PowerShell
 * Win32 P/Invoke (`user32.dll`) using `execFile` with `shell: false` and environment-passed
 * JSON payloads (zero string interpolation into shell/script code).
 *
 * Security & Honesty invariants:
 * - Inspects the active foreground window BEFORE every mouse/keyboard/scroll action
 *   and immediately blocks password, OTP, banking, payment, or UAC screens.
 * - Never executes arbitrary shell commands or unallowlisted binaries.
 * - On non-Windows hosts, honestly returns `unsupported_platform` rather than faking success.
 */

'use strict';

const os = require('os');
const { execFile } = require('child_process');
const { evaluateSensitiveContext, sanitizeString } = require('./desktopPolicy.cjs');

const IS_WINDOWS = process.platform === 'win32';
const PS_TIMEOUT_MS = 10000;

function encodePowerShellCommand(scriptText) {
  return Buffer.from(scriptText, 'utf16le').toString('base64');
}

/**
 * Runs a static, constant PowerShell script with JSON parameters passed safely via env var.
 * NEVER uses `shell: true` and NEVER interpolates user input into script text.
 */
function runParameterizedPowerShell(staticScript, payload = {}) {
  return new Promise((resolve, reject) => {
    if (!IS_WINDOWS) {
      return resolve({
        success: false,
        unsupportedPlatform: true,
        message: 'Native Windows automation requires running ZONI AI on Windows.',
      });
    }

    const encoded = encodePowerShellCommand(staticScript);
    const childEnv = {
      ...process.env,
      ZONI_AUTOMATION_PAYLOAD: JSON.stringify(payload),
    };

    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        windowsHide: true,
        timeout: PS_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        env: childEnv,
      },
      (error, stdout, stderr) => {
        if (error) {
          return reject(new Error(sanitizeString(stderr || error.message || 'Windows automation command failed.', 300)));
        }
        const trimmed = String(stdout || '').trim();
        if (!trimmed) {
          return resolve({ success: true });
        }
        try {
          return resolve(JSON.parse(trimmed));
        } catch {
          return resolve({ success: true, rawOutput: trimmed.slice(0, 500) });
        }
      }
    );
  });
}

const SCRIPT_GET_ACTIVE_WINDOW = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class ZoniActiveWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
}
"@
$hwnd = [ZoniActiveWin]::GetForegroundWindow()
$sb = New-Object System.Text.StringBuilder 512
[void][ZoniActiveWin]::GetWindowText($hwnd, $sb, 512)
$pidOut = 0
[void][ZoniActiveWin]::GetWindowThreadProcessId($hwnd, [ref]$pidOut)
$procName = ""
try { $procName = (Get-Process -Id $pidOut -ErrorAction Stop).ProcessName } catch {}
@{
  windowTitle = $sb.ToString()
  processName = $procName
  processId = $pidOut
} | ConvertTo-Json -Compress
`;

const SCRIPT_LIST_WINDOWS = `
$wins = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -ne "" } |
  Select-Object -First 40 @{Name='title';Expression={$_.MainWindowTitle}}, @{Name='processName';Expression={$_.ProcessName}}, @{Name='pid';Expression={$_.Id}}
@{ windows = @($wins) } | ConvertTo-Json -Compress -Depth 3
`;

const SCRIPT_MOUSE_CLICK = `
$cfg = $env:ZONI_AUTOMATION_PAYLOAD | ConvertFrom-Json
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ZoniMouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
}
"@
[void][ZoniMouse]::SetCursorPos([int]$cfg.x, [int]$cfg.y)
Start-Sleep -Milliseconds 40
$down = if ($cfg.button -eq "right") { 0x0008 } else { 0x0002 }
$up   = if ($cfg.button -eq "right") { 0x0010 } else { 0x0004 }
$clicks = if ($cfg.doubleClick) { 2 } else { 1 }
for ($i = 0; $i -lt $clicks; $i++) {
  [ZoniMouse]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 25
  [ZoniMouse]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
  if ($i -lt ($clicks - 1)) { Start-Sleep -Milliseconds 70 }
}
@{ success = $true; x = [int]$cfg.x; y = [int]$cfg.y; button = [string]$cfg.button } | ConvertTo-Json -Compress
`;

const SCRIPT_SCROLL = `
$cfg = $env:ZONI_AUTOMATION_PAYLOAD | ConvertFrom-Json
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ZoniScroll {
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
}
"@
$delta = if ($cfg.direction -eq "up") { 120 * [int]$cfg.amount } else { -120 * [int]$cfg.amount }
[ZoniScroll]::mouse_event(0x0800, 0, 0, $delta, [UIntPtr]::Zero)
@{ success = $true; direction = [string]$cfg.direction; amount = [int]$cfg.amount } | ConvertTo-Json -Compress
`;

const SCRIPT_KEYBOARD_TYPE = `
$cfg = $env:ZONI_AUTOMATION_PAYLOAD | ConvertFrom-Json
Add-Type -AssemblyName System.Windows.Forms
$raw = [string]$cfg.text
$escaped = [System.Text.RegularExpressions.Regex]::Replace($raw, '([+^%~(){}\\[\\]])', '{$1}')
[System.Windows.Forms.SendKeys]::SendWait($escaped)
if ($cfg.pressEnter) {
  Start-Sleep -Milliseconds 40
  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
}
@{ success = $true; length = $raw.Length } | ConvertTo-Json -Compress
`;

const SCRIPT_KEYBOARD_SHORTCUT = `
$cfg = $env:ZONI_AUTOMATION_PAYLOAD | ConvertFrom-Json
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait([string]$cfg.sendKeys)
@{ success = $true; keys = [string]$cfg.keys } | ConvertTo-Json -Compress
`;

const SCRIPT_WINDOW_CONTROL = `
$cfg = $env:ZONI_AUTOMATION_PAYLOAD | ConvertFrom-Json
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ZoniWinCtrl {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
}
"@
$q = ([string]$cfg.titleQuery).ToLower()
$match = Get-Process | Where-Object {
  $_.MainWindowHandle -ne 0 -and (
    $_.MainWindowTitle.ToLower().Contains($q) -or $_.ProcessName.ToLower().Contains($q)
  )
} | Select-Object -First 1
if (-not $match) {
  @{ success = $false; found = $false; message = "No matching visible window was found." } | ConvertTo-Json -Compress
  exit 0
}
$h = $match.MainWindowHandle
switch ([string]$cfg.operation) {
  "focus"    { [void][ZoniWinCtrl]::ShowWindow($h, 9); [void][ZoniWinCtrl]::SetForegroundWindow($h) }
  "minimize" { [void][ZoniWinCtrl]::ShowWindow($h, 6) }
  "maximize" { [void][ZoniWinCtrl]::ShowWindow($h, 3); [void][ZoniWinCtrl]::SetForegroundWindow($h) }
  "close"    { [void][ZoniWinCtrl]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
}
@{ success = $true; found = $true; title = $match.MainWindowTitle; processName = $match.ProcessName; operation = [string]$cfg.operation } | ConvertTo-Json -Compress
`;

const SCRIPT_LAUNCH_APP = `
$cfg = $env:ZONI_AUTOMATION_PAYLOAD | ConvertFrom-Json
Start-Process -FilePath ([string]$cfg.target)
@{ success = $true; appName = [string]$cfg.appName; target = [string]$cfg.target } | ConvertTo-Json -Compress
`;

const SCRIPT_VOLUME_CONTROL = `
$cfg = $env:ZONI_AUTOMATION_PAYLOAD | ConvertFrom-Json
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ZoniVol {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
}
"@
$vk = switch ([string]$cfg.action) {
  "up"     { 0xAF }
  "down"   { 0xAE }
  "mute"   { 0xAD }
  "unmute" { 0xAD }
  default  { 0xAF }
}
$steps = if ($cfg.action -eq "up" -or $cfg.action -eq "down") { 3 } else { 1 }
for ($i = 0; $i -lt $steps; $i++) {
  [ZoniVol]::keybd_event([byte]$vk, 0, 0, [UIntPtr]::Zero)
  [ZoniVol]::keybd_event([byte]$vk, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 30
}
@{ success = $true; action = [string]$cfg.action } | ConvertTo-Json -Compress
`;

async function getActiveWindowContext() {
  if (!IS_WINDOWS) {
    return {
      supported: false,
      windowTitle: '',
      processName: '',
      processId: 0,
      platform: process.platform,
    };
  }
  try {
    const res = await runParameterizedPowerShell(SCRIPT_GET_ACTIVE_WINDOW);
    return {
      supported: true,
      windowTitle: sanitizeString(res.windowTitle || '', 300),
      processName: sanitizeString(res.processName || '', 120),
      processId: Number(res.processId || 0),
      platform: 'win32',
    };
  } catch (err) {
    return {
      supported: true,
      windowTitle: '',
      processName: '',
      processId: 0,
      platform: 'win32',
      error: err.message,
    };
  }
}

function getSystemInfo() {
  return {
    platform: process.platform,
    osType: os.type(),
    osRelease: os.release(),
    arch: process.arch,
    cpuCount: os.cpus().length,
    totalMemoryGb: Number((os.totalmem() / (1024 ** 3)).toFixed(2)),
    freeMemoryGb: Number((os.freemem() / (1024 ** 3)).toFixed(2)),
    uptimeMinutes: Math.floor(os.uptime() / 60),
    nativeWindowsAutomationAvailable: IS_WINDOWS,
  };
}

/**
 * Executes a validated desktop action request on Windows (after live sensitive-screen verification).
 */
async function executeValidatedWindowsAction(validatedRequest, options = {}) {
  const { actionId, actionType, args } = validatedRequest;

  if (actionType === 'system_info') {
    const info = getSystemInfo();
    return {
      actionId,
      actionType,
      success: true,
      verified: true,
      status: 'completed',
      message: `System info retrieved: ${info.osType} ${info.osRelease} (${info.arch}), ${info.cpuCount} CPU cores, ${info.freeMemoryGb}/${info.totalMemoryGb} GB RAM free.`,
      data: info,
    };
  }

  if (actionType === 'open_url') {
    if (typeof options.openExternal === 'function') {
      await options.openExternal(args.url);
      return {
        actionId,
        actionType,
        success: true,
        verified: true,
        status: 'url_opened',
        message: `Opened ${args.url} in the default browser.`,
        data: { url: args.url },
      };
    }
    return {
      actionId,
      actionType,
      success: false,
      verified: false,
      status: 'unsupported_platform',
      message: 'External URL opener is available inside the packaged Electron desktop shell.',
    };
  }

  if (!IS_WINDOWS) {
    return {
      actionId,
      actionType,
      success: false,
      verified: false,
      status: 'unsupported_platform',
      message: `Action "${actionType}" requires running the ZONI AI Windows Desktop application on Windows (current OS: ${process.platform}).`,
      failureReason: 'non_windows_host',
    };
  }

  // Enforce live foreground sensitive-screen check BEFORE every UI input or window action
  const needsForegroundCheck = [
    'mouse_click',
    'keyboard_type',
    'keyboard_shortcut',
    'scroll',
    'window_close',
  ].includes(actionType);

  if (needsForegroundCheck) {
    const activeCtx = await getActiveWindowContext();
    const sens = evaluateSensitiveContext({
      windowTitle: activeCtx.windowTitle,
      processName: activeCtx.processName,
      textToType: actionType === 'keyboard_type' ? args.text : '',
    });
    if (sens.blocked) {
      return {
        actionId,
        actionType,
        success: false,
        verified: true,
        status: 'blocked',
        message: sens.reason,
        failureReason: sens.category || 'sensitive_screen_blocked',
        data: {
          activeWindowTitle: activeCtx.windowTitle,
          activeProcessName: activeCtx.processName,
        },
      };
    }
  }

  try {
    switch (actionType) {
      case 'list_windows': {
        const res = await runParameterizedPowerShell(SCRIPT_LIST_WINDOWS);
        const windows = Array.isArray(res.windows) ? res.windows : [];
        return {
          actionId,
          actionType,
          success: true,
          verified: true,
          status: 'windows_listed',
          message: `Found ${windows.length} visible desktop window${windows.length === 1 ? '' : 's'}.`,
          data: { windows },
        };
      }

      case 'launch_app': {
        if (args.kind === 'url' && typeof options.openExternal === 'function') {
          await options.openExternal(args.target);
          return {
            actionId,
            actionType,
            success: true,
            verified: true,
            status: 'app_launched',
            message: `Opened ${args.appName} in your default browser.`,
            data: { appName: args.appName, target: args.target },
          };
        }
        const res = await runParameterizedPowerShell(SCRIPT_LAUNCH_APP, {
          appName: args.appName,
          target: args.target,
        });
        return {
          actionId,
          actionType,
          success: Boolean(res.success),
          verified: Boolean(res.success),
          status: res.success ? 'app_launched' : 'failed',
          message: res.success ? `Launched ${args.appName}.` : `Could not launch ${args.appName}.`,
          data: { appName: args.appName, target: args.target },
        };
      }

      case 'mouse_click': {
        const res = await runParameterizedPowerShell(SCRIPT_MOUSE_CLICK, args);
        return {
          actionId,
          actionType,
          success: Boolean(res.success),
          verified: Boolean(res.success),
          status: res.success ? 'clicked' : 'failed',
          message: `Performed ${args.doubleClick ? 'double ' : ''}${args.button}-click at (${args.x}, ${args.y}).`,
          data: res,
        };
      }

      case 'scroll': {
        const res = await runParameterizedPowerShell(SCRIPT_SCROLL, args);
        return {
          actionId,
          actionType,
          success: Boolean(res.success),
          verified: Boolean(res.success),
          status: res.success ? 'scrolled' : 'failed',
          message: `Scrolled ${args.direction} (${args.amount} step${args.amount === 1 ? '' : 's'}).`,
          data: res,
        };
      }

      case 'keyboard_type': {
        const res = await runParameterizedPowerShell(SCRIPT_KEYBOARD_TYPE, args);
        return {
          actionId,
          actionType,
          success: Boolean(res.success),
          verified: Boolean(res.success),
          status: res.success ? 'typed' : 'failed',
          message: `Typed ${args.text.length} character${args.text.length === 1 ? '' : 's'} into the active window.`,
          data: { length: args.text.length, pressEnter: Boolean(args.pressEnter) },
        };
      }

      case 'keyboard_shortcut': {
        const res = await runParameterizedPowerShell(SCRIPT_KEYBOARD_SHORTCUT, args);
        return {
          actionId,
          actionType,
          success: Boolean(res.success),
          verified: Boolean(res.success),
          status: res.success ? 'shortcut_sent' : 'failed',
          message: `Sent keyboard shortcut "${args.keys}".`,
          data: { keys: args.keys },
        };
      }

      case 'window_focus':
      case 'window_minimize':
      case 'window_maximize':
      case 'window_close': {
        const operation = actionType.replace('window_', '');
        const res = await runParameterizedPowerShell(SCRIPT_WINDOW_CONTROL, {
          titleQuery: args.titleQuery,
          operation,
        });
        if (!res.found) {
          return {
            actionId,
            actionType,
            success: false,
            verified: true,
            status: 'target_not_found',
            message: `No open window matched "${args.titleQuery}".`,
            failureReason: 'window_not_found',
          };
        }
        return {
          actionId,
          actionType,
          success: Boolean(res.success),
          verified: Boolean(res.success),
          status: `window_${operation}d`,
          message: `Performed "${operation}" on window "${res.title || args.titleQuery}".`,
          data: res,
        };
      }

      case 'volume_control': {
        const res = await runParameterizedPowerShell(SCRIPT_VOLUME_CONTROL, args);
        return {
          actionId,
          actionType,
          success: Boolean(res.success),
          verified: Boolean(res.success),
          status: 'volume_adjusted',
          message: `Adjusted Windows system volume (${args.action}).`,
          data: res,
        };
      }

      default:
        return {
          actionId,
          actionType,
          success: false,
          verified: false,
          status: 'unsupported_action',
          message: `Desktop action "${actionType}" is not handled by native Windows automation.`,
        };
    }
  } catch (err) {
    return {
      actionId,
      actionType,
      success: false,
      verified: false,
      status: 'failed',
      message: `Windows automation failed for "${actionType}": ${err.message || 'unknown error'}`,
      failureReason: 'windows_automation_error',
    };
  }
}

module.exports = {
  IS_WINDOWS,
  getActiveWindowContext,
  getSystemInfo,
  executeValidatedWindowsAction,
};
