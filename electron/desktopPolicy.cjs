/**
 * ZONI AI — Windows Desktop Security, Allowlist & Confirmation Policy Engine
 *
 * Pure CommonJS module (zero Electron runtime dependency) so it runs identically
 * in Electron main process, Node unit tests, and automated CI smoke tests.
 *
 * Security invariants:
 * - Strictly allowlisted desktop actions only (no arbitrary shell or script execution).
 * - Blocks automation on password managers, banking/payment pages, OTP/PIN/login dialogs, and UAC prompts.
 * - Requires explicit user confirmation for destructive or consequential actions (e.g., closing windows, Alt+F4).
 * - Validates permissions before any action runs.
 */

'use strict';

const ALLOWED_DESKTOP_ACTIONS = new Set([
  'launch_app',
  'mouse_click',
  'keyboard_type',
  'keyboard_shortcut',
  'scroll',
  'window_focus',
  'window_minimize',
  'window_maximize',
  'window_close',
  'list_windows',
  'capture_screen',
  'analyze_screen',
  'system_info',
  'volume_control',
  'open_url',
]);

const DEFAULT_DESKTOP_PERMISSIONS = Object.freeze({
  automationEnabled: true,
  screenCaptureAuthorized: false,
  appLaunchEnabled: true,
  windowManagementEnabled: true,
  inputControlEnabled: true,
  requireConfirmationForDestructive: true,
});

/**
 * Strictly allowlisted Windows applications (alias -> safe launch descriptor).
 * Arbitrary executable paths and shell interpreters (cmd, powershell, wscript, mshta) are excluded.
 */
const ALLOWED_WINDOWS_APPS = Object.freeze({
  notepad: { label: 'Notepad', target: 'notepad.exe', kind: 'exe' },
  'নোটপ্যাড': { label: 'Notepad', target: 'notepad.exe', kind: 'exe' },
  calculator: { label: 'Calculator', target: 'calc.exe', kind: 'exe' },
  calc: { label: 'Calculator', target: 'calc.exe', kind: 'exe' },
  'ক্যালকুলেটর': { label: 'Calculator', target: 'calc.exe', kind: 'exe' },
  paint: { label: 'Paint', target: 'mspaint.exe', kind: 'exe' },
  explorer: { label: 'File Explorer', target: 'explorer.exe', kind: 'exe' },
  'file explorer': { label: 'File Explorer', target: 'explorer.exe', kind: 'exe' },
  files: { label: 'File Explorer', target: 'explorer.exe', kind: 'exe' },
  chrome: { label: 'Google Chrome', target: 'chrome', kind: 'app' },
  'google chrome': { label: 'Google Chrome', target: 'chrome', kind: 'app' },
  'ক্রোম': { label: 'Google Chrome', target: 'chrome', kind: 'app' },
  edge: { label: 'Microsoft Edge', target: 'msedge', kind: 'app' },
  'microsoft edge': { label: 'Microsoft Edge', target: 'msedge', kind: 'app' },
  firefox: { label: 'Mozilla Firefox', target: 'firefox', kind: 'app' },
  vscode: { label: 'Visual Studio Code', target: 'code', kind: 'app' },
  'vs code': { label: 'Visual Studio Code', target: 'code', kind: 'app' },
  'visual studio code': { label: 'Visual Studio Code', target: 'code', kind: 'app' },
  settings: { label: 'Windows Settings', target: 'ms-settings:', kind: 'uri' },
  'সেটিংস': { label: 'Windows Settings', target: 'ms-settings:', kind: 'uri' },
  spotify: { label: 'Spotify', target: 'spotify:', kind: 'uri' },
  whatsapp: { label: 'WhatsApp', target: 'whatsapp:', kind: 'uri' },
  'হোয়াটসঅ্যাপ': { label: 'WhatsApp', target: 'whatsapp:', kind: 'uri' },
  telegram: { label: 'Telegram', target: 'tg:', kind: 'uri' },
  discord: { label: 'Discord', target: 'discord:', kind: 'uri' },
  youtube: { label: 'YouTube', target: 'https://www.youtube.com', kind: 'url' },
  'ইউটিউব': { label: 'YouTube', target: 'https://www.youtube.com', kind: 'url' },
  gmail: { label: 'Gmail', target: 'https://mail.google.com', kind: 'url' },
  google: { label: 'Google', target: 'https://www.google.com', kind: 'url' },
  word: { label: 'Microsoft Word', target: 'winword', kind: 'app' },
  excel: { label: 'Microsoft Excel', target: 'excel', kind: 'app' },
  powerpoint: { label: 'Microsoft PowerPoint', target: 'powerpnt', kind: 'app' },
  outlook: { label: 'Microsoft Outlook', target: 'outlook', kind: 'app' },
  'task manager': { label: 'Task Manager', target: 'taskmgr.exe', kind: 'exe' },
});

const ALLOWED_SHORTCUTS = Object.freeze({
  'ctrl+c': { sendKeys: '^c', destructive: false },
  'ctrl+v': { sendKeys: '^v', destructive: false },
  'ctrl+x': { sendKeys: '^x', destructive: false },
  'ctrl+a': { sendKeys: '^a', destructive: false },
  'ctrl+z': { sendKeys: '^z', destructive: false },
  'ctrl+y': { sendKeys: '^y', destructive: false },
  'ctrl+s': { sendKeys: '^s', destructive: false },
  'ctrl+f': { sendKeys: '^f', destructive: false },
  'ctrl+t': { sendKeys: '^t', destructive: false },
  'ctrl+w': { sendKeys: '^w', destructive: true },
  'alt+tab': { sendKeys: '%{TAB}', destructive: false },
  'alt+f4': { sendKeys: '%{F4}', destructive: true },
  enter: { sendKeys: '{ENTER}', destructive: false },
  escape: { sendKeys: '{ESC}', destructive: false },
  tab: { sendKeys: '{TAB}', destructive: false },
  pageup: { sendKeys: '{PGUP}', destructive: false },
  pagedown: { sendKeys: '{PGDN}', destructive: false },
});

const SENSITIVE_PROCESS_PATTERNS = [
  /1password/i,
  /bitwarden/i,
  /keepass/i,
  /lastpass/i,
  /dashlane/i,
  /roboform/i,
  /consent/i, // Windows UAC consent.exe
  /credentialuibroker/i,
  /logonui/i,
];

const SENSITIVE_TEXT_PATTERNS = [
  /\b(?:password|passcode|passphrase|pin\s*code|enter\s*pin|cvv|cvc)\b/i,
  /\b(?:otp|one[\s-]*time[\s-]*password|2fa|two[\s-]*factor|mfa|verification\s*code|authenticator)\b/i,
  /\b(?:netbanking|internet\s*banking|online\s*banking|bank\s*login|banking|hdfc|icici|sbi\s*online|axis\s*bank|kotak|paypal|razorpay|stripe\s*checkout|paytm|phonepe|gpay|upi\s*pin)\b/i,
  /\b(?:credit\s*card|debit\s*card|card\s*number|wire\s*transfer|fund\s*transfer|checkout\s*payment)\b/i,
  /\b(?:user\s*account\s*control|windows\s*security|credential\s*manager|sign\s*in\s*to\s*your\s*account)\b/i,
];

const FORBIDDEN_PAYLOAD_PATTERNS = [
  /\b(?:rm\s+-rf|del\s+\/f|format\s+[a-z]:|reg\s+delete|shutdown\s+\/|bcdedit|cipher\s+\/w|diskpart)\b/i,
  /\b(?:powershell|pwsh|cmd\.exe|wscript|cscript|mshta|certutil|bitsadmin|rundll32|regsvr32)\b/i,
  /(?:&&|\|\||;\s*(?:rm|del|curl|wget|powershell|cmd)|`|\$\(|javascript:|file:\/\/\/)/i,
];

function sanitizeString(value, maxLen = 500) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, maxLen);
}

function hasForbiddenPayload(value) {
  const clean = sanitizeString(String(value || ''), 1000);
  if (!clean) return false;
  return FORBIDDEN_PAYLOAD_PATTERNS.some((pattern) => pattern.test(clean));
}

/**
 * Inspects active window context or action target to strictly block sensitive,
 * password, OTP, banking, credential, or UAC automation.
 */
function evaluateSensitiveContext(context = {}) {
  const processName = sanitizeString(context.processName || '', 120);
  const windowTitle = sanitizeString(context.windowTitle || '', 300);
  const targetHint = sanitizeString(context.targetHint || '', 200);
  const textToType = sanitizeString(context.textToType || '', 500);

  for (const procPattern of SENSITIVE_PROCESS_PATTERNS) {
    if (processName && procPattern.test(processName)) {
      return {
        blocked: true,
        category: 'sensitive_process',
        reason: `Desktop automation is strictly blocked on protected security or password manager process "${processName}".`,
      };
    }
  }

  const combinedContext = `${windowTitle} ${targetHint}`.trim();
  for (const textPattern of SENSITIVE_TEXT_PATTERNS) {
    if (combinedContext && textPattern.test(combinedContext)) {
      return {
        blocked: true,
        category: 'sensitive_screen',
        reason: 'Desktop automation and screen capture are strictly blocked on password, OTP, banking, payment, or system security screens.',
      };
    }
  }

  // Never auto-type strings explicitly labeled as OTP/password/PIN/CVV prompts
  if (textToType && /\b(?:otp|pin|cvv|password)\s*[:=]/i.test(textToType)) {
    return {
      blocked: true,
      category: 'sensitive_input',
      reason: 'Refused to automate entry of credentials, passwords, PINs, or OTP values.',
    };
  }

  return { blocked: false, category: null, reason: null };
}

function resolveAllowedWindowsApp(rawQuery) {
  const clean = sanitizeString(rawQuery || '', 120)
    .toLowerCase()
    .replace(/\s+(?:app|application|program|software)$/i, '')
    .trim();
  if (!clean) return null;
  if (Object.prototype.hasOwnProperty.call(ALLOWED_WINDOWS_APPS, clean)) {
    return ALLOWED_WINDOWS_APPS[clean];
  }
  for (const [alias, descriptor] of Object.entries(ALLOWED_WINDOWS_APPS)) {
    if (clean === alias || clean.includes(alias)) {
      return descriptor;
    }
  }
  return null;
}

function validateSafeExternalUrl(rawUrl) {
  const clean = sanitizeString(rawUrl || '', 1000);
  if (!clean) return { valid: false, reason: 'URL is required.' };
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return {
        valid: false,
        reason: `Blocked unsupported URL protocol "${parsed.protocol}". Only http:// and https:// URLs are allowed.`,
      };
    }
    return { valid: true, url: parsed.toString() };
  } catch {
    return { valid: false, reason: 'Invalid URL format.' };
  }
}

function checkPermissionForAction(actionType, permissions = DEFAULT_DESKTOP_PERMISSIONS) {
  const perms = { ...DEFAULT_DESKTOP_PERMISSIONS, ...(permissions || {}) };

  if (actionType === 'system_info' || actionType === 'list_windows') {
    return { allowed: true, missingPermission: null };
  }

  if (actionType === 'capture_screen' || actionType === 'analyze_screen') {
    if (!perms.screenCaptureAuthorized) {
      return {
        allowed: false,
        missingPermission: 'SCREEN_CAPTURE_AUTHORIZATION',
        message: 'Screen capture requires explicit user authorization in ZONI AI Desktop Permissions before capturing.',
      };
    }
    return { allowed: true, missingPermission: null };
  }

  if (!perms.automationEnabled) {
    return {
      allowed: false,
      missingPermission: 'DESKTOP_AUTOMATION',
      message: 'Desktop automation is currently paused. Enable Desktop Automation in ZONI AI permissions first.',
    };
  }

  if ((actionType === 'launch_app' || actionType === 'open_url') && !perms.appLaunchEnabled) {
    return {
      allowed: false,
      missingPermission: 'DESKTOP_APP_LAUNCH',
      message: 'App launching is disabled in ZONI AI Desktop Permissions.',
    };
  }

  if (
    (actionType === 'window_focus' ||
      actionType === 'window_minimize' ||
      actionType === 'window_maximize' ||
      actionType === 'window_close') &&
    !perms.windowManagementEnabled
  ) {
    return {
      allowed: false,
      missingPermission: 'DESKTOP_WINDOW_MANAGEMENT',
      message: 'Window management is disabled in ZONI AI Desktop Permissions.',
    };
  }

  if (
    (actionType === 'mouse_click' ||
      actionType === 'keyboard_type' ||
      actionType === 'keyboard_shortcut' ||
      actionType === 'scroll') &&
    !perms.inputControlEnabled
  ) {
    return {
      allowed: false,
      missingPermission: 'DESKTOP_INPUT_CONTROL',
      message: 'Mouse and keyboard control is disabled in ZONI AI Desktop Permissions.',
    };
  }

  return { allowed: true, missingPermission: null };
}

function requiresExplicitConfirmation(actionType, args = {}, permissions = DEFAULT_DESKTOP_PERMISSIONS) {
  const perms = { ...DEFAULT_DESKTOP_PERMISSIONS, ...(permissions || {}) };
  if (!perms.requireConfirmationForDestructive) {
    // Closing windows and Alt+F4 still always require confirmation for safety
    return actionType === 'window_close' || String(args.keys || '').toLowerCase() === 'alt+f4';
  }
  if (actionType === 'window_close') return true;
  if (actionType === 'keyboard_shortcut') {
    const keyCombo = sanitizeString(String(args.keys || ''), 40).toLowerCase();
    const spec = ALLOWED_SHORTCUTS[keyCombo];
    if (spec && spec.destructive) return true;
  }
  return false;
}

/**
 * Validates and normalizes an incoming renderer IPC desktop action request.
 */
function validateDesktopActionRequest(rawRequest, permissions = DEFAULT_DESKTOP_PERMISSIONS) {
  if (!rawRequest || typeof rawRequest !== 'object') {
    return { valid: false, status: 'invalid_request', reason: 'Desktop action request must be an object.' };
  }

  const actionId = sanitizeString(rawRequest.actionId || `desk_${Date.now()}`, 64);
  const actionType = sanitizeString(rawRequest.actionType || '', 64).toLowerCase();
  const args = rawRequest.args && typeof rawRequest.args === 'object' ? rawRequest.args : {};

  if (!ALLOWED_DESKTOP_ACTIONS.has(actionType)) {
    return {
      valid: false,
      status: 'blocked',
      reason: `Disallowed desktop action "${actionType || 'unknown'}". Only allowlisted ZONI AI desktop actions are permitted.`,
    };
  }

  // Check permissions
  const permCheck = checkPermissionForAction(actionType, permissions);
  if (!permCheck.allowed) {
    return {
      valid: false,
      status: 'permission_missing',
      missingPermission: permCheck.missingPermission,
      reason: permCheck.message,
    };
  }

  // Check every string argument for forbidden shell/command-injection payloads
  for (const [key, val] of Object.entries(args)) {
    if (typeof val === 'string' && hasForbiddenPayload(val)) {
      return {
        valid: false,
        status: 'blocked',
        reason: `Blocked unsafe command or shell payload in "${key}" by ZONI AI desktop security policy.`,
      };
    }
  }

  const normalizedArgs = {};

  switch (actionType) {
    case 'launch_app': {
      const appName = sanitizeString(args.appName || args.app_name || '', 120);
      const resolved = resolveAllowedWindowsApp(appName);
      if (!resolved) {
        return {
          valid: false,
          status: 'blocked',
          reason: `App "${appName || 'unknown'}" is not in the ZONI AI Windows allowlisted application registry.`,
        };
      }
      normalizedArgs.appName = resolved.label;
      normalizedArgs.target = resolved.target;
      normalizedArgs.kind = resolved.kind;
      break;
    }

    case 'open_url': {
      const urlCheck = validateSafeExternalUrl(args.url || '');
      if (!urlCheck.valid) {
        return { valid: false, status: 'blocked', reason: urlCheck.reason };
      }
      normalizedArgs.url = urlCheck.url;
      break;
    }

    case 'mouse_click': {
      const x = Number(args.x);
      const y = Number(args.y);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 16384 || y > 16384) {
        return { valid: false, status: 'invalid_request', reason: 'Valid screen coordinates (x, y) within 0..16384 are required.' };
      }
      const button = sanitizeString(String(args.button || 'left'), 16).toLowerCase();
      if (button !== 'left' && button !== 'right') {
        return { valid: false, status: 'invalid_request', reason: 'Mouse button must be "left" or "right".' };
      }
      normalizedArgs.x = Math.round(x);
      normalizedArgs.y = Math.round(y);
      normalizedArgs.button = button;
      normalizedArgs.doubleClick = Boolean(args.doubleClick);
      break;
    }

    case 'keyboard_type': {
      const text = sanitizeString(args.text || '', 600);
      if (!text) {
        return { valid: false, status: 'invalid_request', reason: 'Non-empty text is required for keyboard_type.' };
      }
      const sensitiveInput = evaluateSensitiveContext({ textToType: text, targetHint: args.targetHint || '' });
      if (sensitiveInput.blocked) {
        return { valid: false, status: 'blocked', reason: sensitiveInput.reason };
      }
      normalizedArgs.text = text;
      normalizedArgs.pressEnter = Boolean(args.pressEnter);
      break;
    }

    case 'keyboard_shortcut': {
      const keys = sanitizeString(String(args.keys || ''), 32).toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(ALLOWED_SHORTCUTS, keys)) {
        return {
          valid: false,
          status: 'blocked',
          reason: `Keyboard shortcut "${keys || 'unknown'}" is not in the allowlisted desktop shortcuts.`,
        };
      }
      normalizedArgs.keys = keys;
      normalizedArgs.sendKeys = ALLOWED_SHORTCUTS[keys].sendKeys;
      break;
    }

    case 'scroll': {
      const direction = sanitizeString(String(args.direction || 'down'), 16).toLowerCase();
      if (direction !== 'up' && direction !== 'down') {
        return { valid: false, status: 'invalid_request', reason: 'Scroll direction must be "up" or "down".' };
      }
      const amount = Number.isFinite(Number(args.amount)) ? Math.max(1, Math.min(20, Math.round(Number(args.amount)))) : 3;
      normalizedArgs.direction = direction;
      normalizedArgs.amount = amount;
      break;
    }

    case 'window_focus':
    case 'window_minimize':
    case 'window_maximize':
    case 'window_close': {
      const titleQuery = sanitizeString(args.titleQuery || args.title || args.appName || '', 120);
      if (!titleQuery) {
        return { valid: false, status: 'invalid_request', reason: `A target window title or app name is required for ${actionType}.` };
      }
      const sensTarget = evaluateSensitiveContext({ windowTitle: titleQuery });
      if (sensTarget.blocked) {
        return { valid: false, status: 'blocked', reason: sensTarget.reason };
      }
      normalizedArgs.titleQuery = titleQuery;
      break;
    }

    case 'volume_control': {
      const action = sanitizeString(String(args.action || 'status'), 16).toLowerCase();
      if (!['up', 'down', 'mute', 'unmute'].includes(action)) {
        return {
          valid: false,
          status: 'invalid_request',
          reason: 'Windows desktop volume_control supports: up, down, mute, or unmute.',
        };
      }
      normalizedArgs.action = action;
      break;
    }

    case 'list_windows':
    case 'capture_screen':
    case 'analyze_screen':
    case 'system_info': {
      if (typeof args.question === 'string') {
        normalizedArgs.question = sanitizeString(args.question, 300);
      }
      break;
    }

    default:
      break;
  }

  return {
    valid: true,
    request: {
      actionId,
      actionType,
      args: normalizedArgs,
      requiresConfirmation: requiresExplicitConfirmation(actionType, normalizedArgs, permissions),
    },
  };
}

module.exports = {
  ALLOWED_DESKTOP_ACTIONS,
  ALLOWED_WINDOWS_APPS,
  ALLOWED_SHORTCUTS,
  DEFAULT_DESKTOP_PERMISSIONS,
  sanitizeString,
  hasForbiddenPayload,
  evaluateSensitiveContext,
  resolveAllowedWindowsApp,
  validateSafeExternalUrl,
  checkPermissionForAction,
  requiresExplicitConfirmation,
  validateDesktopActionRequest,
};
