import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { join, resolve } from 'path'
import electronPkg from 'electron'
import { fetchAsset, insideRoot, type FetchedAsset, type Resolution } from './library'

interface TemplateManifest {
  name: string
  assets: Array<{ id: string; resolution?: Resolution }>
}

function appPath(): string | null {
  return (electronPkg as { app?: { getAppPath?: () => string } }).app?.getAppPath?.() ?? null
}

function firstExisting(candidates: Array<string | null>, what: string): string {
  for (const c of candidates) if (c && existsSync(c)) return c
  throw new Error(`${what} is missing from this installation (looked in ${candidates.filter(Boolean).join(', ')})`)
}

export function kitRoot(): string {
  const resourcesPath = (process as { resourcesPath?: string }).resourcesPath
  const app = appPath()
  return firstExisting([resourcesPath ? join(resourcesPath, 'game-kit') : null, app ? join(app, 'resources', 'game-kit') : null, join(process.cwd(), 'resources', 'game-kit')], 'the game kit')
}

function moduleDir(name: string): string {
  const app = appPath()
  return firstExisting([app ? join(app, 'node_modules', name) : null, join(process.cwd(), 'node_modules', name)], `the ${name} package`)
}

function copyTree(from: string, to: string, counter: { files: number; bytes: number }): void {
  mkdirSync(to, { recursive: true })
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, entry.name)
    const dst = join(to, entry.name)
    if (entry.isDirectory()) copyTree(src, dst, counter)
    else {
      const data = readFileSync(src)
      writeFileSync(dst, data)
      counter.files++
      counter.bytes += data.length
    }
  }
}

function copyFile(from: string, to: string, counter: { files: number; bytes: number }): void {
  const data = readFileSync(from)
  mkdirSync(join(to, '..'), { recursive: true })
  writeFileSync(to, data)
  counter.files++
  counter.bytes += data.length
}

export interface CreatedGame {
  root: string
  files: number
  bytes: number
  assets: FetchedAsset[]
  failed: Array<{ id: string; error: string }>
}

export async function createGame(opts: { cwd: string; dir: string; signal: AbortSignal }): Promise<CreatedGame> {
  const root = insideRoot(resolve(opts.cwd), opts.dir || '.')
  if (existsSync(join(root, 'index.html'))) throw new Error(`${join(root, 'index.html')} already exists; pick an empty dir for the new game or edit the existing one`)
  const kit = kitRoot()
  const manifest = JSON.parse(readFileSync(join(kit, 'template.json'), 'utf8')) as TemplateManifest
  const counter = { files: 0, bytes: 0 }
  copyTree(join(kit, 'template'), root, counter)
  copyTree(join(kit, 'engine'), join(root, 'engine'), counter)
  const three = moduleDir('three')
  for (const f of ['three.module.js', 'three.core.js']) copyFile(join(three, 'build', f), join(root, 'vendor', 'three', f), counter)
  copyFile(join(three, 'LICENSE'), join(root, 'vendor', 'three', 'LICENSE'), counter)
  copyTree(firstExisting([join(kit, 'three-addons'), join(three, 'examples', 'jsm')], 'the three.js addons'), join(root, 'vendor', 'three', 'addons'), counter)
  const rapier = moduleDir(join('@dimforge', 'rapier3d-compat'))
  copyFile(join(rapier, 'dist', 'rapier.mjs'), join(root, 'vendor', 'rapier', 'rapier.mjs'), counter)
  copyFile(join(rapier, 'LICENSE'), join(root, 'vendor', 'rapier', 'LICENSE'), counter)
  const assets: FetchedAsset[] = []
  const failed: Array<{ id: string; error: string }> = []
  for (const a of manifest.assets) {
    try {
      assets.push(await fetchAsset({ cwd: opts.cwd, gameDir: opts.dir, id: a.id, resolution: a.resolution ?? '1k', signal: opts.signal }))
    } catch (e) {
      if (opts.signal.aborted) throw e
      failed.push({ id: a.id, error: (e as Error).message })
    }
  }
  return { root, files: counter.files, bytes: counter.bytes, assets, failed }
}

export function isGameFolder(root: string): boolean {
  return existsSync(join(root, 'index.html')) && statSync(join(root, 'index.html')).isFile()
}
