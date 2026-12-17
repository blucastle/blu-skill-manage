const { ipcRenderer } = require('electron')

if (location.protocol === 'http:' && location.hostname === '127.0.0.1') {
  const { theme, sidebar } = ipcRenderer.sendSync('display:read')
  if (theme) localStorage.setItem('blu-skill-manage-theme', theme)
  if (sidebar) localStorage.setItem('blu-skill-manage:sidebar', sidebar)
  window.addEventListener('blu-skill-manage:preferences', () => {
    ipcRenderer.send('display:save', localStorage.getItem('blu-skill-manage-theme'), localStorage.getItem('blu-skill-manage:sidebar'))
  })
}
