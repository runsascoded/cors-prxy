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
const allBytes = Uint8Array.from({ length: 256 }, (_, i) => i);
const MB = 1024 * 1024;
const CHUNK = 64 * 1024;
/** An upstream body of `total` bytes, served in CHUNK-sized pulls; `pulled()` counts chunks read. */
function chunkedBody(total) {
    let sent = 0;
    let pulls = 0;
    const stream = new ReadableStream({
        pull(controller) {
            if (sent >= total)
                return controller.close();
            const n = Math.min(CHUNK, total - sent);
            sent += n;
            pulls++;
            controller.enqueue(new Uint8Array(n));
        },
    }, { highWaterMark: 0 });
    return { stream, pulled: () => pulls };
}
describe("binary bodies", () => {
    afterEach(() => { vi.unstubAllGlobals(); });
    it("returns upstream bytes unchanged", async () => {
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(allBytes, {
            status: 200,
            headers: { "content-type": "application/octet-stream" },
        })));
        const res = await createProxyHandler(config)({
            method: "GET",
            url: "/?url=https://example.com/blob",
            origin: "https://app.example.com",
        });
        expect(res.status).toBe(200);
        expect(res.body).toEqual(allBytes);
    });
    it("serves cached bytes unchanged", async () => {
        const mockFetch = vi.fn().mockResolvedValue(new Response(allBytes, {
            status: 200,
            headers: { "content-type": "application/octet-stream" },
        }));
        vi.stubGlobal("fetch", mockFetch);
        const handle = createProxyHandler(config);
        const req = { method: "GET", url: "/?url=https://example.com/blob", origin: "https://app.example.com" };
        await handle(req);
        const res = await handle(req);
        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(res.headers["x-cors-prxy-cache"]).toBe("hit");
        expect(res.body).toEqual(allBytes);
    });
    it("stops reading an unsized upstream body once it passes 5MB", async () => {
        const { stream, pulled } = chunkedBody(8 * MB);
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream, {
            status: 200,
            headers: { "content-type": "application/octet-stream" },
        })));
        const res = await createProxyHandler(config)({
            method: "GET",
            url: "/?url=https://example.com/huge",
            origin: "https://app.example.com",
        });
        expect(res.status).toBe(413);
        expect(JSON.parse(res.body)).toEqual({ error: "Response too large (>5MB)" });
        // 5MB is 80 chunks; the 81st puts the body over the limit, and nothing after it is read.
        expect(pulled()).toBe(5 * MB / CHUNK + 1);
    });
});
describe("Lambda adapter", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        vi.resetModules();
    });
    async function lambdaHandler(cfg) {
        vi.stubEnv("CORS_PRXY_CONFIG", JSON.stringify(cfg));
        return (await import("../lambda.js")).handler;
    }
    function event(method, path, query, body, isBase64Encoded) {
        return {
            requestContext: { http: { method, path, sourceIp: "1.2.3.4" } },
            rawQueryString: query,
            headers: { origin: "https://app.example.com" },
            body,
            isBase64Encoded,
        };
    }
    it("base64-encodes binary response bodies", async () => {
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(allBytes, {
            status: 200,
            headers: { "content-type": "application/octet-stream" },
        })));
        const handler = await lambdaHandler(config);
        const res = await handler(event("GET", "/", "url=https://example.com/blob"));
        expect(res.isBase64Encoded).toBe(true);
        expect(Buffer.from(res.body, "base64")).toEqual(Buffer.from(allBytes));
    });
    it("forwards base64-encoded request bodies as the original bytes", async () => {
        const mockFetch = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));
        vi.stubGlobal("fetch", mockFetch);
        const handler = await lambdaHandler({ ...config, methods: ["POST"] });
        await handler(event("POST", "/", "url=https://example.com/upload", Buffer.from(allBytes).toString("base64"), true));
        const sent = mockFetch.mock.calls[0][1].body;
        expect(new Uint8Array(await new Response(sent).arrayBuffer())).toEqual(allBytes);
    });
});
//# sourceMappingURL=binary.test.js.map