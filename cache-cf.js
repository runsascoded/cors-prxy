/** Holds a cached entry's own headers, so headers Cloudflare adds on `match` don't leak in. */
const HEADERS_HEADER = "x-cors-prxy-headers";
/**
 * Cloudflare's Cache API (`caches.default`), keyed under the worker's own origin. Shared by all
 * isolates in a Cloudflare location, but Cloudflare only documents it working on custom domains
 * (on `workers.dev` it may do nothing), so pair it with an in-memory tier via `tieredCache`.
 */
export function cacheApiStore(cache, origin, ttlSeconds) {
    const url = (key) => `${origin}/__cors-prxy-cache/${encodeURIComponent(key)}`;
    return {
        async get(key) {
            const res = await cache.match(url(key));
            if (!res)
                return undefined;
            return {
                status: res.status,
                headers: JSON.parse(res.headers.get(HEADERS_HEADER) ?? "{}"),
                body: new Uint8Array(await res.arrayBuffer()),
            };
        },
        async set(key, value) {
            await cache.put(url(key), new Response(value.body, {
                status: value.status,
                headers: {
                    "cache-control": `public, max-age=${ttlSeconds}`,
                    [HEADERS_HEADER]: JSON.stringify(value.headers),
                },
            }));
        },
    };
}
/** Read `first`, then `second` (refilling `first` on a hit there); write both. */
export function tieredCache(first, second) {
    return {
        async get(key) {
            const hit = await first.get(key);
            if (hit)
                return hit;
            const fallback = await second.get(key);
            if (fallback)
                await first.set(key, fallback);
            return fallback;
        },
        async set(key, value) {
            await Promise.all([first.set(key, value), second.set(key, value)]);
        },
    };
}
//# sourceMappingURL=cache-cf.js.map