// A tiny in-memory cache for free read routes. One per warm server instance.
// Concurrent misses share one load; a failed or empty (null) load is not kept.

export function ttlCache<T>(ttlMs: number, maxEntries = 500) {
  const entries = new Map<string, { at: number; value: Promise<T> }>()
  return async function get(key: string, load: () => Promise<T>): Promise<{ value: T; maxAgeSeconds: number }> {
    let entry = entries.get(key)
    if (!entry || Date.now() - entry.at >= ttlMs) {
      const value = load()
      entry = { at: Date.now(), value }
      entries.delete(key)
      entries.set(key, entry)
      if (entries.size > maxEntries) entries.delete(entries.keys().next().value!)
      const drop = () => { if (entries.get(key)?.value === value) entries.delete(key) }
      value.then(v => { if (v === null) drop() }, drop)
    }
    const value = await entry.value
    // What is left of this entry's life, so a CDN never stacks a second full TTL on it.
    return { value, maxAgeSeconds: Math.max(0, Math.floor((entry.at + ttlMs - Date.now()) / 1000)) }
  }
}
