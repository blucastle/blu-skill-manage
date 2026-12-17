const { app, ipcMain } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

// The desktop service uses a new origin each launch. Persist only display settings.
function registerPreferences() {
  const file = path.join(app.getPath('userData'), 'preferences.json')
  let current = {}
  try {
    current = JSON.parse(fs.readFileSync(file, 'utf8')) || {}
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('无法读取显示设置', error.message)
  }

  ipcMain.on('display:read', (event) => {
    event.returnValue = current
  })
  ipcMain.on('display:save', (_event, theme, sidebar) => {
    if (!['dark', 'light'].includes(theme) || !['open', 'closed'].includes(sidebar)) return
    if (current.theme === theme && current.sidebar === sidebar) return
    current = { theme, sidebar }
    try {
      fs.writeFileSync(file + '.tmp', JSON.stringify(current))
      fs.renameSync(file + '.tmp', file)
    } catch (error) {
      console.warn('无法保存显示设置', error.message)
    }
  })
}

module.exports = { registerPreferences }
