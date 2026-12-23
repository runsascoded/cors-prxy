/** Decides whether one more request under `key` is allowed. */
export interface RateLimiter {
  limit(key: string): Promise<boolean>
}

interface Window {
  count: number
  resetTime: number
}

/** Fixed-window counter in this process's memory: per Lambda container / Worker isolate, not global. */
export function memoryRateLimiter(perKey: number, windowMs: number): RateLimiter {
  const windows = new Map<string, Window>()
  return {
    async limit(key) {
      const now = Date.now()
      const entry = windows.get(key)
      if (!entry || now > entry.resetTime) {
        windows.set(key, { count: 1, resetTime: now + windowMs })
        return true
      }
      entry.count++
      return entry.count <= perKey
    },
  }
}
