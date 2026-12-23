import { describe, it, expect, vi, afterEach } from "vitest";
import { createProxyHandler } from "../handler.js";
const config = {
    name: "test-proxy",
    region: "us-east-1",
    allow: ["example.com", "cdn.example.com", { domain: "docs.example.org", paths: ["/public/*"] }],
    rateLimit: { perIp: 60, window: "1m" },
    cors: { origins: ["https://app.example.com"], maxAge: 86400 },
    cache: { ttl: 0, maxSize: 0 },
    tags: {},
    methods: ["*"],
    forwardHeaders: ["authorization", "content-type"],
};
const redirect = (status, location) => () => new Response(null, { status, headers: { location } });
const ok = (body) => () => new Response(body, { status: 200, headers: { "content-type": "text/plain" } });
/** Upstream routed by URL. Like real `fetch`, it follows redirects itself unless `redirect: "manual"`. */
function upstream(routes) {
    const calls = [];
    vi.stubGlobal("fetch", vi.fn(async (url, init) => {
        for (let hops = 0;; hops++) {
            const route = routes[url];
            if (!route)
                throw new Error(`unexpected fetch: ${url}`);
            calls.push({
                url,
                method: init.method ?? "GET",
                body: init.body == null ? null : await new Response(init.body).text(),
                headers: { ...init.headers },
            });
            const res = route(init);
            const location = res.headers.get("location");
            if (init.redirect === "manual" || !location || hops === 20)
                return res;
            url = new URL(location, url).href;
        }
    }));
    return calls;
}
const decode = (body) => typeof body === "string" ? body : new TextDecoder().decode(body);
async function proxy(target, init = {}) {
    const res = await createProxyHandler(config)({
        method: "GET",
        url: `/?url=${encodeURIComponent(target)}`,
        origin: "https://app.example.com",
        ...init,
    });
    return { status: res.status, body: decode(res.body) };
}
describe("redirects", () => {
    afterEach(() => { vi.unstubAllGlobals(); });
    it("refuses a redirect to a host outside the allowlist, without fetching it", async () => {
        const calls = upstream({
            "https://example.com/go": redirect(302, "https://evil.test/steal"),
            "https://evil.test/steal": ok("evil"),
        });
        expect(await proxy("https://example.com/go")).toEqual({
            status: 403,
            body: JSON.stringify({ error: "Redirect target not allowed", host: "evil.test" }),
        });
        expect(calls.map(c => c.url)).toEqual(["https://example.com/go"]);
    });
    it("refuses a redirect to a path outside a domain's allowed paths", async () => {
        const calls = upstream({
            "https://docs.example.org/public/a": redirect(301, "/private/b"),
            "https://docs.example.org/private/b": ok("private"),
        });
        expect(await proxy("https://docs.example.org/public/a")).toEqual({
            status: 403,
            body: JSON.stringify({ error: "Redirect target not allowed", host: "docs.example.org" }),
        });
        expect(calls.map(c => c.url)).toEqual(["https://docs.example.org/public/a"]);
    });
    it("refuses a redirect to a non-HTTP URL", async () => {
        upstream({ "https://example.com/go": redirect(302, "file:///etc/passwd") });
        expect(await proxy("https://example.com/go")).toEqual({
            status: 403,
            body: JSON.stringify({ error: "Redirect target not allowed", host: "" }),
        });
    });
    it("follows allowed redirects, resolving relative locations", async () => {
        const calls = upstream({
            "https://example.com/a": redirect(301, "https://cdn.example.com/b"),
            "https://cdn.example.com/b": redirect(302, "../c?x=1"),
            "https://cdn.example.com/c?x=1": ok("final"),
        });
        expect(await proxy("https://example.com/a")).toEqual({ status: 200, body: "final" });
        expect(calls.map(c => c.url)).toEqual([
            "https://example.com/a",
            "https://cdn.example.com/b",
            "https://cdn.example.com/c?x=1",
        ]);
    });
    it("gives up after 5 redirects", async () => {
        const routes = {};
        for (let i = 0; i < 10; i++)
            routes[`https://example.com/${i}`] = redirect(302, `/${i + 1}`);
        const calls = upstream(routes);
        expect(await proxy("https://example.com/0")).toEqual({
            status: 502,
            body: JSON.stringify({ error: "Too many redirects (max 5)" }),
        });
        expect(calls.length).toBe(6);
    });
    it("turns a POST into a bodiless GET on 303", async () => {
        const calls = upstream({
            "https://example.com/form": redirect(303, "/done"),
            "https://example.com/done": ok("done"),
        });
        const res = await proxy("https://example.com/form", {
            method: "POST",
            body: "a=1",
            headers: { "content-type": "application/x-www-form-urlencoded" },
        });
        expect(res).toEqual({ status: 200, body: "done" });
        expect(calls.map(({ url, method, body, headers }) => [url, method, body, headers])).toEqual([
            ["https://example.com/form", "POST", "a=1", { "content-type": "application/x-www-form-urlencoded", host: "example.com" }],
            ["https://example.com/done", "GET", null, { host: "example.com" }],
        ]);
    });
    it("re-sends method and body on 307, including a streamed body", async () => {
        const calls = upstream({
            "https://example.com/upload": redirect(307, "https://cdn.example.com/upload"),
            "https://cdn.example.com/upload": ok("stored"),
        });
        const res = await proxy("https://example.com/upload", {
            method: "PUT",
            body: new Blob(["payload"]).stream(),
            headers: { "content-type": "text/plain" },
        });
        expect(res).toEqual({ status: 200, body: "stored" });
        expect(calls.map(({ url, method, body }) => [url, method, body])).toEqual([
            ["https://example.com/upload", "PUT", "payload"],
            ["https://cdn.example.com/upload", "PUT", "payload"],
        ]);
    });
    it("drops credentials when a redirect changes origin", async () => {
        const calls = upstream({
            "https://example.com/me": redirect(302, "/me/"),
            "https://example.com/me/": redirect(302, "https://cdn.example.com/me"),
            "https://cdn.example.com/me": ok("me"),
        });
        await proxy("https://example.com/me", { headers: { authorization: "Bearer alice" } });
        expect(calls.map(({ url, headers }) => [url, headers])).toEqual([
            ["https://example.com/me", { authorization: "Bearer alice", host: "example.com" }],
            ["https://example.com/me/", { authorization: "Bearer alice", host: "example.com" }],
            ["https://cdn.example.com/me", { host: "cdn.example.com" }],
        ]);
    });
});
//# sourceMappingURL=redirects.test.js.map