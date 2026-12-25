import { describe, it, expect, vi, afterEach } from "vitest";
import { createProxyHandler } from "../handler.js";
const config = {
    name: "test-proxy",
    region: "us-east-1",
    allow: ["example.com"],
    rateLimit: { perIp: 60, window: "1m" },
    cors: { origins: ["https://app.example.com"], maxAge: 86400 },
    cache: { ttl: 300, maxSize: 100 },
    tags: {},
};
const cors = {
    "access-control-allow-origin": "https://app.example.com",
    "access-control-allow-methods": "GET, HEAD, OPTIONS",
    "access-control-max-age": "86400",
    "x-cors-prxy": "test-proxy",
};
/** Proxied content must not run as a page on the proxy's origin. */
const hardening = {
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox; default-src 'none'",
};
const req = (url) => ({ method: "GET", url: `/?url=${encodeURIComponent(url)}`, origin: "https://app.example.com" });
describe("response headers", () => {
    afterEach(() => { vi.unstubAllGlobals(); });
    it("make proxied HTML inert, fresh and cached", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => new Response("<script>alert(1)</script>", {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
        })));
        const handle = createProxyHandler(config);
        const fresh = await handle(req("https://example.com/page"));
        const cached = await handle(req("https://example.com/page"));
        const expected = (cache) => ({
            ...cors,
            "content-type": "text/html; charset=utf-8",
            "x-cors-prxy-cache": cache,
            "cache-control": "public, max-age=300",
            ...hardening,
        });
        expect(fresh.headers).toEqual(expected("miss"));
        expect(cached.headers).toEqual(expected("hit"));
    });
    it("serve an anonymous `private` page that set a cookie as public, without the cookie", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>repo</html>", {
            status: 200,
            headers: {
                "content-type": "text/html; charset=utf-8",
                "cache-control": "max-age=0, private, must-revalidate",
                "set-cookie": "_gh_sess=xyz; path=/; secure; HttpOnly",
            },
        })));
        const handle = createProxyHandler(config);
        const fresh = await handle(req("https://example.com/repo"));
        const cached = await handle(req("https://example.com/repo"));
        const expected = (cache) => ({
            ...cors,
            "content-type": "text/html; charset=utf-8",
            "x-cors-prxy-cache": cache,
            "cache-control": "public, max-age=300",
            ...hardening,
        });
        expect(fresh.headers).toEqual(expected("miss"));
        expect(cached.headers).toEqual(expected("hit"));
    });
    it("pass upstream `cache-control` through for `no-store` responses", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => new Response("code: 1234", {
            status: 200,
            headers: { "content-type": "text/plain", "cache-control": "private, no-store" },
        })));
        const res = await createProxyHandler(config)(req("https://example.com/code"));
        expect(res.headers).toEqual({
            ...cors,
            "content-type": "text/plain",
            "x-cors-prxy-cache": "miss",
            "cache-control": "private, no-store",
            ...hardening,
        });
    });
    it("apply to the proxy's own error responses", async () => {
        const res = await createProxyHandler(config)(req("https://evil.test/"));
        expect(res.headers).toEqual({ ...cors, "content-type": "application/json", ...hardening });
    });
});
describe("rate limit response", () => {
    it("says to retry after the configured window", async () => {
        const handle = createProxyHandler({ ...config, rateLimit: { perIp: 1, window: "10s" } });
        vi.stubGlobal("fetch", vi.fn(async () => new Response("ok")));
        const r = { ...req("https://example.com/"), ip: "1.2.3.4" };
        await handle(r);
        const res = await handle(r);
        vi.unstubAllGlobals();
        expect([res.status, res.headers["retry-after"]]).toEqual([429, "10"]);
    });
});
//# sourceMappingURL=response-headers.test.js.map