const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('auraBilling', {
    getSyncHostInfo: () => ipcRenderer.invoke('sync:get-host-info'),
    getSyncClientToken: () => ipcRenderer.invoke('sync:get-client-token'),
    generateQrCode: text => ipcRenderer.invoke('qr:generate', text),
    setSyncHostMode: enabled => ipcRenderer.invoke('sync:set-host-mode', enabled),
    storeSyncClientToken: token => ipcRenderer.invoke('sync:store-client-token', token)
});
