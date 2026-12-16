const LOCAL_SUFFIX = /\.(localhost|local)$/i

function ipv4Local(host: string): boolean {
  const parts = host.split('.')
  if (parts.length !== 4 || parts.some((p) => !/^\d+$/.test(p))) return false
  const nums = parts.map((p) => Number(p))
  if (nums.some((n) => n > 255)) return false
  const [a, b, c, d] = nums
  if (a === 127) return true
  if (a === 0 && b === 0 && c === 0 && d === 0) return true
  if (a === 10) return true
  if (a === 192 && b === 168) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 169 && b === 254) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a >= 224) return true
  return false
}

function mappedIpv4Local(host: string): boolean {
  const m = /^::ffff:(.+)$/i.exec(host)
  if (!m) return false
  const rest = m[1]
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(rest)) return ipv4Local(rest)
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(rest)
  if (!hex) return false
  const hi = parseInt(hex[1], 16)
  const lo = parseInt(hex[2], 16)
  return ipv4Local(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`)
}

export function isLocalHost(raw: string): boolean {
  const host = String(raw ?? '').replace(/^\[|\]$/g, '').split('%')[0].replace(/\.+$/, '')
  if (host === '::1' || /^localhost$/i.test(host)) return true
  if (ipv4Local(host)) return true
  if (/^f[cd][0-9a-f]{2}:/i.test(host)) return true
  if (/^fe[89ab][0-9a-f]:/i.test(host)) return true
  if (mappedIpv4Local(host)) return true
  return LOCAL_SUFFIX.test(host)
}

export function isLocalBaseUrl(raw: string): boolean {
  try {
    const u = new URL(String(raw ?? '').trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    return isLocalHost(u.hostname)
  } catch {
    return false
  }
}

export function isLocalUrl(raw: string): boolean {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (u.protocol === 'file:') return true
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  return isLocalHost(u.hostname)
}
