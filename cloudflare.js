import { memoryCache } from "./cache.js";
import { cacheApiStore, tieredCache } from "./cache-cf.js";
import { createProxyHandler } from "./handler.js";
import { bindingRateLimiter, CF_RATE_LIMITER_BINDING } from "./rate-limit.js";
const config = "__CORS_PRXY_CONFIG_PLACEHOLDER__";
let handle;
/** Built on the first request, when bindings and the worker's origin are known. */
function createHandler(env, origin) {
    const binding = env[CF_RATE_LIMITER_BINDING];
    const edgeCache = globalThis.caches?.default;
    return createProxyHandler(config, {
        rateLimiter: binding && bindingRateLimiter(binding),
        cache: edgeCache && tieredCache(memoryCache(config.cache.maxSize, config.cache.ttl), cacheApiStore(edgeCache, origin, config.cache.ttl)),
    });
}
export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        handle ??= createHandler(env, url.origin);
        const result = await handle({
            method: request.method,
            url: url.pathname + url.search,
            origin: request.headers.get("origin") ?? undefined,
            ip: request.headers.get("cf-connecting-ip") ?? undefined,
            body: request.body,
            headers: Object.fromEntries(request.headers.entries()),
        });
        return new Response(result.body, {
            status: result.status,
            headers: result.headers,
        });
    },
};
//# sourceMappingURL=cloudflare.js.map