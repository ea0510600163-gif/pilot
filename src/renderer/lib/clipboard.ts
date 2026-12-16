export async function copyText(text: string): Promise<boolean> {
  if (!text) return false
  try {
    if (await window.nt.clipboard.writeText(text)) return true
  } catch {}
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}
