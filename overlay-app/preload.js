// Exposes the minimal bridge spike/pose-viewer/overlay.js uses. Nothing else reaches the page.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlayBridge', {
  setInteractive: (on) => ipcRenderer.send('overlay:interactive', !!on),
  dragStart: () => ipcRenderer.send('overlay:drag-start'),
  dragEnd: () => ipcRenderer.send('overlay:drag-end'),
  minimize: () => ipcRenderer.send('overlay:minimize'),
  onVisibility: (callback) => ipcRenderer.on('overlay:visibility', (_event, shown) => callback(!!shown)),
  openAgent: (agentId) => ipcRenderer.send('overlay:open-agent', String(agentId)),
  saveCharacter: (id) => ipcRenderer.send('overlay:character', String(id)),
  getMute: () => ipcRenderer.invoke('overlay:get-mute'),
  onMute: (callback) => ipcRenderer.on('overlay:mute', (_event, muted) => callback(!!muted)),
  setPanelOpen: (open, expand = true) => ipcRenderer.invoke('overlay:panel-open', !!open, expand !== false),
  getOverlayMode: () => ipcRenderer.invoke('overlay:get-mode'),
  setOverlayMode: (mode) => ipcRenderer.send('overlay:set-mode', String(mode)),
  onOverlayMode: (callback) => ipcRenderer.on('overlay:mode', (_event, mode) => callback(String(mode))),
  listSessions: () => ipcRenderer.invoke('overlay:list-sessions'),
  getSessionMessages: (agentId) => ipcRenderer.invoke('overlay:get-messages', String(agentId)),
  sendSessionMessage: (agentId, text) => ipcRenderer.invoke('overlay:send-message', String(agentId), String(text)),
  subscribeSession: (agentId) => ipcRenderer.invoke('overlay:subscribe-session', String(agentId)),
  unsubscribeSession: () => ipcRenderer.send('overlay:unsubscribe-session'),
  onSessionEvent: (callback) => ipcRenderer.on('overlay:session-event', (_event, payload) => callback(payload)),
});
