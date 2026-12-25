import { describe, it, expect, vi, afterEach } from "vitest";
import { createProxyHandler } from "../handler.js";
import { parseConfig } from "../config.js";
const config = {
    name: "test-proxy",
    region: "us-east-1",
    allow: ["example.com"],
    rateLimit: { perIp: 60, window: "1m" },
    cors: { origins: ["https://app.example.com"], maxAge: 86400 },
    cache: { ttl: 300, maxSize: 100 },
    tags: {},
    forwardHeaders: ["authorization", "cookie", "accept"],
};
const decode = (body) => typeof body === "string" ? body : new TextDecoder().decode(body);
/** Upstream mock answering with `body #<n>` (n counting calls from 1; no body for HEAD), plus any given headers. */
function upstream(headers = {}, status = 200) {
    let n = 0;
    const mock = vi.fn(async (_url, init) => {
        const body = `body #${++n}`;
        return new Response(init.method === "HEAD" ? null : body, { status, headers: { "content-type": "text/plain", ...headers } });
    });
    vi.stubGlobal("fetch", mock);
    return mock;
}
function get(headers = {}, method = "GET") {
    return { method, url: "/?url=https://example.com/me", origin: "https://app.example.com", headers };
}
/** Status, cache header and body of each response, in order. */
async function run(cfg, reqs) {
    const handle = createProxyHandler(cfg);
    const out = [];
    for (const req of reqs) {
        const res = await handle(req);
        out.push([res.status, res.headers["x-cors-prxy-cache"], decode(res.body)]);
    }
    return out;
}
describe("cache isolation", () => {
    afterEach(() => { vi.unstubAllGlobals(); });
    it("does not serve a credentialed response to a caller without credentials", async () => {
        const mock = upstream();
        expect(await run(config, [get({ authorization: "Bearer alice" }), get()])).toEqual([
            [200, "skip", "body #1"],
            [200, "miss", "body #2"],
        ]);
        expect(mock).toHaveBeenCalledTimes(2);
    });
    it("does not serve a cached anonymous response to a credentialed caller", async () => {
        upstream();
        expect(await run(config, [get(), get({ cookie: "session=bob" })])).toEqual([
            [200, "miss", "body #1"],
            [200, "skip", "body #2"],
        ]);
    });
    it("marks credentialed responses non-shareable", async () => {
        upstream();
        const res = await createProxyHandler(config)(get({ authorization: "Bearer alice" }));
        expect(res.headers["cache-control"]).toBe("no-store");
    });
    it("does not cache upstream responses marked no-store", async () => {
        for (const cc of ["no-store", "private, no-store, max-age=0"]) {
            upstream({ "cache-control": cc });
            expect(await run(config, [get(), get()])).toEqual([
                [200, "miss", "body #1"],
                [200, "miss", "body #2"],
            ]);
        }
    });
    // Callers sharing an entry sent upstream identical anonymous requests, so `private` (which
    // GitHub sends on logged-out pages) can't mark anything specific to one of them; `no-cache` is
    // freshness, which `cache.ttl` overrides; cookies are never relayed or stored.
    it("caches anonymous responses marked private or no-cache, or that set cookies", async () => {
        for (const headers of [
            { "cache-control": "max-age=0, private, must-revalidate" },
            { "cache-control": "no-cache" },
            { "set-cookie": "_gh_sess=xyz; path=/; secure; HttpOnly" },
        ]) {
            upstream(headers);
            expect(await run(config, [get(), get()])).toEqual([
                [200, "miss", "body #1"],
                [200, "hit", "body #1"],
            ]);
        }
    });
    it("does not cache upstream errors", async () => {
        upstream({}, 503);
        expect(await run(config, [get(), get()])).toEqual([
            [503, "miss", "body #1"],
            [503, "miss", "body #2"],
        ]);
    });
    it("keys on method: a HEAD does not leave an empty body for a later GET", async () => {
        upstream();
        expect(await run(config, [get({}, "HEAD"), get()])).toEqual([
            [200, "miss", ""],
            [200, "miss", "body #2"],
        ]);
    });
    it("caches per value of a header listed in cache.varyHeaders", async () => {
        upstream();
        const cfg = { ...config, cache: { ...config.cache, varyHeaders: ["accept"] } };
        expect(await run(cfg, [
            get({ accept: "text/html" }),
            get({ accept: "application/json" }),
            get({ accept: "text/html" }),
        ])).toEqual([
            [200, "miss", "body #1"],
            [200, "miss", "body #2"],
            [200, "hit", "body #1"],
        ]);
    });
    it("skips the cache for a forwarded header not listed in cache.varyHeaders", async () => {
        upstream();
        expect(await run(config, [get({ accept: "text/html" }), get({ accept: "text/html" })])).toEqual([
            [200, "skip", "body #1"],
            [200, "skip", "body #2"],
        ]);
    });
    it("does not cache when cache.ttl is 0", async () => {
        upstream();
        const cfg = { ...config, cache: { ttl: 0, maxSize: 100 } };
        expect(await run(cfg, [get(), get()])).toEqual([
            [200, "skip", "body #1"],
            [200, "skip", "body #2"],
        ]);
    });
});
describe("parseConfig: cache.varyHeaders", () => {
    const base = { name: "x", allow: ["example.com"], cors: { origins: ["https://app.example.com"] } };
    it("rejects credential headers", () => {
        expect(() => parseConfig({ ...base, cache: { varyHeaders: ["Authorization"] } })).toThrow(`cache.varyHeaders cannot include credential headers (authorization, cookie, proxy-authorization): requests carrying them are never cached`);
    });
    it("lowercases header names", () => {
        expect(parseConfig({ ...base, cache: { varyHeaders: ["Accept"] } }).cache).toEqual({
            ttl: 300,
            maxSize: 1000,
            varyHeaders: ["accept"],
        });
    });
});
//# sourceMappingURL=cache-isolation.test.js.map