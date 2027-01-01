// The only thing the page can ask of the window (UI-10, UI-59): show what needs the person.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('towercab', {
  /** the whole list under Needs you, each time it is read */
  needsYou: (items) => ipcRenderer.send('needs-you', items),
  /** a notification was clicked: open its item */
  onOpen: (open) => ipcRenderer.on('open-item', (_e, key) => open(key)),
});
