const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('playwey', {
  call: (name, arg) => ipcRenderer.invoke(name, arg),
  on: (name, fn) => ipcRenderer.on(name, (_e, data) => fn(data)),
  pathOf: file => webUtils.getPathForFile(file)
});
