/**
 * ZONI AI — Secure Electron Preload Bridge (`window.ZoniDesktop`)
 *
 * Enforces strict Electron security boundaries:
 * - contextIsolation: true
 * - nodeIntegration: false
 * - sandbox: true
 * - Exposes ONLY typed, allowlisted IPC channels via contextBridge.
 * - Never exposes raw ipcRenderer, Node.js fs, child_process, or process.env.
 */

'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const ZONI_DESKTOP_API = Object.freeze({
  isElectron: true,
  getPlatformInfo: () => ipcRenderer.invoke('zoni-desktop:get-platform-info'),
  getPermissions: () => ipcRenderer.invoke('zoni-desktop:get-permissions'),
  setPermissions: (partial) => ipcRenderer.invoke('zoni-desktop:set-permissions', partial),
  executeAction: (request) => ipcRenderer.invoke('zoni-desktop:execute-action', request),
  confirmPendingAction: (pendingActionId) =>
    ipcRenderer.invoke('zoni-desktop:confirm-pending-action', pendingActionId),
  cancelPendingAction: (pendingActionId) =>
    ipcRenderer.invoke('zoni-desktop:cancel-pending-action', pendingActionId),
  executeMultiStepTask: (steps) =>
    ipcRenderer.invoke('zoni-desktop:execute-multi-step-task', steps),
  captureAuthorizedScreen: () => ipcRenderer.invoke('zoni-desktop:capture-screen'),
  getActiveWindowContext: () => ipcRenderer.invoke('zoni-desktop:get-active-window'),
  getExecutionHistory: () => ipcRenderer.invoke('zoni-desktop:get-execution-history'),
});

contextBridge.exposeInMainWorld('ZoniDesktop', ZONI_DESKTOP_API);
