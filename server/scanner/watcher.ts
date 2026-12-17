import chokidar from 'chokidar'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { allAgentGlobalAbsPaths } from './agents.js'

const homedir = os.homedir()

export type WatchCallback = (event: { type: string; path: string }) => void

let watcher: ReturnType<typeof chokidar.watch> | null = null
const watchedRoots = new Set<string>()

export function watchDiscoveredRoots(paths: string[]) {
  if (!watcher) return
  for (const root of paths) {
    if (watchedRoots.has(root)) continue
    watcher.add(root)
    watchedRoots.add(root)
  }
}

export function startWatcher(callback: WatchCallback): void {
  if (watcher) return

  const watchPaths = [
    ...allAgentGlobalAbsPaths(homedir).map((x) => x.path),
    path.join(homedir, '.newmax', 'skills'),
  ]

  // Only watch paths that exist
  const validPaths = watchPaths.filter((p) => {
    try {
      fs.statSync(p)
      return true
    } catch {
      return false
    }
  })

  watcher = chokidar.watch([], {
    depth: 2,
    ignoreInitial: true,
    persistent: true,
    followSymlinks: true,
  })

  watcher
    .on('error', (error) => console.warn('技能目录监听失败', error))
    .on('add', (p) => callback({ type: 'add', path: p }))
    .on('change', (p) => callback({ type: 'change', path: p }))
    .on('unlink', (p) => callback({ type: 'unlink', path: p }))
    .on('addDir', (p) => callback({ type: 'addDir', path: p }))
    .on('unlinkDir', (p) => {
      watchedRoots.delete(p)
      callback({ type: 'unlinkDir', path: p })
    })
  watchDiscoveredRoots(validPaths)
}

export function stopWatcher(): void {
  if (watcher) {
    watcher.close()
    watchedRoots.clear()
    watcher = null
  }
}
