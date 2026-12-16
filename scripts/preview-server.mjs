import { createServer } from 'node:http'
import { readFile, realpath } from 'node:fs/promises'
import { extname, join, normalize, resolve, sep } from 'node:path'

const root = resolve(process.argv[2] || '.')
const rootWithSep = root.endsWith(sep) ? root : root + sep
const realRoot = await realpath(root).catch(() => root)
const realRootWithSep = realRoot.endsWith(sep) ? realRoot : realRoot + sep
const portArg = Number(process.argv[3] || 4173)
const port = Number.isInteger(portArg) && portArg >= 1 && portArg <= 65535 ? portArg : 4173
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.ico': 'image/x-icon'
}

createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    if (p.endsWith('/')) p += 'index.html'
    const file = normalize(join(root, p))
    if (file !== root && !file.startsWith(rootWithSep)) {
      res.writeHead(403).end()
      return
    }
    const real = await realpath(file).catch(() => null)
    if (!real) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found')
      return
    }
    if (real !== realRoot && !real.startsWith(realRootWithSep)) {
      res.writeHead(403).end()
      return
    }
    const data = await readFile(real)
    res.writeHead(200, { 'content-type': types[extname(real).toLowerCase()] || 'application/octet-stream' })
    res.end(data)
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found')
  }
}).listen(port, '127.0.0.1', () => console.log(`serving ${root} on http://127.0.0.1:${port}`))
