// Exposes the minimal bridge spike/pose-viewer/overlay.js uses. Nothing else reaches the page.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlayBridge', {
  setInteractive: (on) => ipcRenderer.send('overlay:interactive', !!on),
  dragStart: () => ipcRenderer.send('overlay:drag-start'),
  dragEnd: () => ipcRenderer.send('overlay:drag-end'),
  openAgent: (agentId) => ipcRenderer.send('overlay:open-agent', String(agentId)),
  saveCharacter: (id) => ipcRenderer.send('overlay:character', String(id)),
  getMute: () => ipcRenderer.invoke('overlay:get-mute'),
  onMute: (callback) => ipcRenderer.on('overlay:mute', (_event, muted) => callback(!!muted)),
});
