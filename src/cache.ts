interface CacheEntry<T> {
  value: T
  expiry: number
}

export class LRUCache<T> {
  private map = new Map<string, CacheEntry<T>>()
  private maxSize: number
  private ttlMs: number

  constructor(maxSize: number, ttlSeconds: number) {
    this.maxSize = maxSize
    this.ttlMs = ttlSeconds * 1000
  }

  get(key: string): T | undefined {
    const entry = this.map.get(key)
    if (!entry) return undefined
    if (Date.now() > entry.expiry) {
      this.map.delete(key)
      return undefined
    }
    // Move to end (most recently used)
    this.map.delete(key)
    this.map.set(key, entry)
    return entry.value
  }

  set(key: string, value: T): void {
    if (this.maxSize <= 0) return
    this.map.delete(key)
    if (this.map.size >= this.maxSize) {
      // Evict oldest (first key)
      const oldest = this.map.keys().next().value
      if (oldest !== undefined) this.map.delete(oldest)
    }
    this.map.set(key, { value, expiry: Date.now() + this.ttlMs })
  }

  has(key: string): boolean {
    return this.get(key) !== undefined
  }

  get size(): number {
    return this.map.size
  }
}

export interface CachedResponse {
  status: number
  headers: Record<string, string>
  body: Uint8Array<ArrayBuffer>
}

/** Where the handler keeps upstream responses; each entry lives for the cache's TTL. */
export interface ResponseCache {
  get(key: string): Promise<CachedResponse | undefined>
  set(key: string, value: CachedResponse): Promise<void>
}

/** LRU in this process's memory: per Lambda container / Worker isolate. */
export function memoryCache(maxSize: number, ttlSeconds: number): ResponseCache {
  const lru = new LRUCache<CachedResponse>(maxSize, ttlSeconds)
  return {
    async get(key) { return lru.get(key) },
    async set(key, value) { lru.set(key, value) },
  }
}
