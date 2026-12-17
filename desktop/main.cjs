const { app, BrowserWindow, dialog, Menu, session, shell, utilityProcess } = require('electron')
const { randomBytes } = require('node:crypto')
const path = require('node:path')

const isMac = process.platform === 'darwin'
const externalOrigins = new Set(['https://github.com', 'https://x.com', 'https://web.okjike.com'])
let mainWindow

function installMenu() {
  const menu = [
    {
      label: isMac ? app.name : '文件',
      submenu: [
        { role: 'about', label: '关于 ' + app.name },
        { type: 'separator' },
        ...(isMac ? [
          { role: 'hide', label: '隐藏 ' + app.name },
          { role: 'hideOthers', label: '隐藏其他应用' },
          { role: 'unhide', label: '全部显示' },
          { type: 'separator' },
        ] : []),
        { role: 'quit', label: '退出 ' + app.name },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '显示',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { role: 'togglefullscreen', label: '切换全屏' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'close', label: '关闭窗口' },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu))
}

function startService(win) {
  const token = randomBytes(32).toString('hex')
  const { webRequest } = win.webContents.session
  const timeout = setTimeout(() => fail('本地服务在 30 秒内未能完成启动。'), 30_000)
  let child
  let stopped = false

  function stop() {
    stopped = true
    clearTimeout(timeout)
    win.removeListener('closed', stop)
    // Block pending requests to the old port while a replacement service starts.
    webRequest.onBeforeSendHeaders((_details, callback) => callback({ cancel: true }))
    child?.kill()
  }

  async function fail(detail) {
    if (stopped) return
    stop()
    const { response } = await dialog.showMessageBox({
      type: 'error',
      title: app.name,
      message: '无法连接 blu-skill-manage 本地服务',
      detail,
      buttons: ['重新启动服务', '退出'],
      defaultId: 0,
      cancelId: 1,
    })
    if (win.isDestroyed()) return
    if (response === 0) startService(win)
    else app.quit()
  }

  win.once('closed', stop)
  try {
    child = utilityProcess.fork(path.join(app.getAppPath(), 'dist/server/index.js'), [], {
      serviceName: 'blu-skill-manage',
      env: {
        ...process.env,
        PORT: '0',
        SKILL_HUB_NO_OPEN: '1',
        SKILL_HUB_DESKTOP_TOKEN: token,
      },
    })
  } catch (error) {
    return fail(error.message)
  }

  child.once('exit', code => {
    child = null
    fail('服务进程已退出，退出码为 ' + code + '。')
  })
  child.once('message', async message => {
    if (stopped) return
    const port = message?.port
    if (message?.type !== 'ready' || !Number.isInteger(port) || port < 1 || port > 65535) {
      return fail('本地服务返回了无效的启动信息。')
    }
    const origin = 'http://127.0.0.1:' + port
    const socket = 'ws://127.0.0.1:' + port + '/ws'
    // Add credentials in the network layer so renderer JavaScript never sees them.
    webRequest.onBeforeSendHeaders(({ url, requestHeaders }, callback) => {
      if (!url.startsWith(origin + '/') && url !== socket) return callback({ cancel: true })
      requestHeaders['x-skill-hub-token'] = token
      callback({ requestHeaders })
    })
    try {
      await win.loadURL(origin + '/')
      if (stopped) return
      clearTimeout(timeout)
      win.show()
    } catch (error) {
      fail('管理界面加载失败。' + error.message)
    }
  })
}

function showWindow() {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
    return
  }
  const isolated = session.fromPartition('blu-skill-manage')
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  isolated.setPermissionCheckHandler(() => false)
  mainWindow = new BrowserWindow({
    title: app.name,
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#020617',
    show: false,
    webPreferences: {
      session: isolated,
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  mainWindow.once('closed', () => { mainWindow = null })
  const contents = mainWindow.webContents
  contents.on('will-navigate', event => event.preventDefault())
  contents.on('will-redirect', event => event.preventDefault())
  contents.setWindowOpenHandler(({ url }) => {
    const target = URL.parse(url)
    if (target?.protocol === 'https:' && externalOrigins.has(target.origin) && !target.username && !target.password) {
      shell.openExternal(target.href).catch(() => dialog.showErrorBox(app.name, '无法在默认浏览器中打开链接。'))
    }
    return { action: 'deny' }
  })
  startService(mainWindow)
}

app.setName('blu-skill-manage')
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('window-all-closed', () => {
    if (!isMac) app.quit()
  })
  app.whenReady().then(() => {
    require('./preferences.cjs').registerPreferences()
    installMenu()
    app.on('second-instance', showWindow)
    app.on('activate', showWindow)
    showWindow()
  })
}
