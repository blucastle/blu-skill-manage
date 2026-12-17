const { ipcRenderer } = require('electron')

if (location.protocol === 'http:' && location.hostname === '127.0.0.1') {
  const { theme, sidebar } = ipcRenderer.sendSync('display:read')
  if (theme) localStorage.setItem('skill-hub-theme', theme)
  if (sidebar) localStorage.setItem('skill-hub:sidebar', sidebar)
  window.addEventListener('skill-hub:preferences', () => {
    ipcRenderer.send('display:save', localStorage.getItem('skill-hub-theme'), localStorage.getItem('skill-hub:sidebar'))
  })
}
