// Brug tussen het venster en het programma: alleen wat de update-knop nodig heeft.
// Zie src/core/desktop.ts voor de afspraak.

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('irisDesktop', {
  version: ipcRenderer.sendSync('iris:version'),
  checkForUpdate: () => ipcRenderer.invoke('iris:update-check'),
  installUpdate: async (onProgress) => {
    const listener = (_e, fraction) => {
      try {
        onProgress(fraction)
      } catch {}
    }
    ipcRenderer.on('iris:update-progress', listener)
    try {
      return await ipcRenderer.invoke('iris:update-install')
    } finally {
      ipcRenderer.removeListener('iris:update-progress', listener)
    }
  },
})
