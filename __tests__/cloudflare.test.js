import { describe, it, expect, vi, afterEach } from "vitest";
import { cacheApiStore, tieredCache } from "../cache-cf.js";
import { memoryCache } from "../cache.js";
import { rateLimitNamespaceId, workerMetadata } from "../deploy-cf.js";
const config = {
    name: "my-app",
    region: "us-east-1",
    allow: ["example.com"],
    rateLimit: { perIp: 100, window: "1m" },
    cors: { origins: ["https://app.example.com"], maxAge: 86400 },
    cache: { ttl: 300, maxSize: 100 },
    tags: {},
};
describe("workerMetadata", () => {
    it("binds a Workers rate limiter from rateLimit", () => {
        expect(workerMetadata(config, "cors-prxy-my-app")).toEqual({
            main_module: "index.mjs",
            compatibility_date: "2024-01-01",
            compatibility_flags: ["nodejs_compat"],
            bindings: [{
                    type: "ratelimit",
                    name: "RATE_LIMITER",
                    namespace_id: rateLimitNamespaceId("cors-prxy-my-app"),
                    simple: { limit: 100, period: 60 },
                }],
        });
    });
    it("maps a 10s window", () => {
        const meta = workerMetadata({ ...config, rateLimit: { perIp: 20, window: "10s" } }, "w");
        expect(meta.bindings).toEqual([{
                type: "ratelimit",
                name: "RATE_LIMITER",
                namespace_id: rateLimitNamespaceId("w"),
                simple: { limit: 20, period: 10 },
            }]);
    });
    it("rejects windows Cloudflare doesn't support", () => {
        expect(() => workerMetadata({ ...config, rateLimit: { perIp: 1000, window: "1h" } }, "w")).toThrow(`Cloudflare rate limits support only 10s and 1m windows (rateLimit.window is "1h")`);
    });
});
describe("rateLimitNamespaceId", () => {
    it("is a stable positive 31-bit integer string per worker name", () => {
        const names = ["cors-prxy-a", "cors-prxy-b", "cors-prxy-og-crd", "cors-prxy-aws-static-sso"];
        const ids = names.map(rateLimitNamespaceId);
        expect(ids).toEqual(["290528217", "340861074", "558525609", "2010025038"]);
        expect(ids.map(id => /^[1-9]\d*$/.test(id) && Number(id) <= 2 ** 31 - 1)).toEqual([true, true, true, true]);
        expect(names.map(rateLimitNamespaceId)).toEqual(ids);
    });
});
/** A stand-in for `caches.default`: stores responses by URL, ignoring expiry. */
function fakeCache() {
    const store = new Map();
    return {
        store,
        async match(req) {
            return store.get(typeof req === "string" ? req : req.url)?.clone();
        },
        async put(req, res) {
            store.set(typeof req === "string" ? req : req.url, res);
        },
    };
}
const entry = {
    status: 200,
    headers: { "content-type": "image/png" },
    body: Uint8Array.from([0, 1, 2, 255]),
};
describe("cacheApiStore", () => {
    it("round-trips an entry under a URL on the worker's own origin", async () => {
        const cache = fakeCache();
        const store = cacheApiStore(cache, "https://cors-prxy-my-app.acct.workers.dev", 300);
        await store.set("GET\nhttps://example.com/a.png", entry);
        expect([...cache.store.keys()]).toEqual([
            "https://cors-prxy-my-app.acct.workers.dev/__cors-prxy-cache/GET%0Ahttps%3A%2F%2Fexample.com%2Fa.png",
        ]);
        const stored = [...cache.store.values()][0];
        expect(stored.headers.get("cache-control")).toBe("public, max-age=300");
        expect(await store.get("GET\nhttps://example.com/a.png")).toEqual(entry);
        expect(await store.get("GET\nhttps://example.com/other.png")).toBeUndefined();
    });
});
describe("tieredCache", () => {
    afterEach(() => { vi.restoreAllMocks(); });
    it("writes both tiers and refills the first from the second", async () => {
        const l1 = memoryCache(10, 300);
        const l2 = memoryCache(10, 300);
        const cache = tieredCache(l1, l2);
        await cache.set("k", entry);
        expect([await l1.get("k"), await l2.get("k")]).toEqual([entry, entry]);
        const other = memoryCache(10, 300);
        const refilled = tieredCache(other, l2);
        expect(await refilled.get("k")).toEqual(entry);
        expect(await other.get("k")).toEqual(entry);
    });
});
//# sourceMappingURL=cloudflare.test.js.map