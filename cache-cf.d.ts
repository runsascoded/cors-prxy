import type { ResponseCache } from "./cache.js";
/**
 * Cloudflare's Cache API (`caches.default`), keyed under the worker's own origin. Shared by all
 * isolates in a Cloudflare location, but Cloudflare only documents it working on custom domains
 * (on `workers.dev` it may do nothing), so pair it with an in-memory tier via `tieredCache`.
 */
export declare function cacheApiStore(cache: Cache, origin: string, ttlSeconds: number): ResponseCache;
/** Read `first`, then `second` (refilling `first` on a hit there); write both. */
export declare function tieredCache(first: ResponseCache, second: ResponseCache): ResponseCache;
