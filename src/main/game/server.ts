import { createReadStream, statSync } from 'fs'
import { createServer, type Server } from 'http'
import { extname, join, relative, resolve, sep } from 'path'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.hdr': 'application/octet-stream',
  '.exr': 'application/octet-stream',
  '.ktx2': 'image/ktx2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '': 'text/plain; charset=utf-8'
}

const servers = new Map<string, { server: Server; port: number }>()

function resolveRequest(root: string, rawUrl: string): string | null {
  let pathname: string
  try {
    pathname = decodeURIComponent(new URL(rawUrl, 'http://127.0.0.1').pathname)
  } catch {
    return null
  }
  if (pathname.includes('\0')) return null
  const segments = pathname.split('/').filter(Boolean)
  if (segments.some((s) => s.startsWith('.'))) return null
  const abs = resolve(root, ...segments)
  const rel = relative(root, abs)
  if (rel === '..' || rel.startsWith(`..${sep}`) || resolve(rel) === rel) return null
  return abs
}

function handler(root: string) {
  return (req: import('http').IncomingMessage, res: import('http').ServerResponse): void => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }).end()
      return
    }
    let file = resolveRequest(root, req.url ?? '/')
    if (!file) {
      res.writeHead(403).end('forbidden')
      return
    }
    let st = statSync(file, { throwIfNoEntry: false })
    if (st?.isDirectory()) {
      file = join(file, 'index.html')
      st = statSync(file, { throwIfNoEntry: false })
    }
    if (!st?.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end(`not found: ${req.url}`)
      return
    }
    res.writeHead(200, {
      'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': st.size,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff'
    })
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    createReadStream(file).on('error', () => res.destroy()).pipe(res)
  }
}

export async function serveGame(root: string): Promise<string> {
  const key = resolve(root)
  const running = servers.get(key)
  if (running?.server.listening) return `http://127.0.0.1:${running.port}/`
  const server = createServer(handler(key))
  const port = await new Promise<number>((ok, fail) => {
    server.once('error', fail)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (addr && typeof addr === 'object') ok(addr.port)
      else fail(new Error('game server has no address'))
    })
  })
  servers.set(key, { server, port })
  return `http://127.0.0.1:${port}/`
}

export function stopGameServers(): void {
  for (const { server } of servers.values()) server.close()
  servers.clear()
}
