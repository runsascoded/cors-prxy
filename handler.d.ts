import type { ResponseCache } from "./cache.js";
import type { CorsProxyConfig } from "./config.js";
import type { RateLimiter } from "./rate-limit.js";
export interface ProxyRequest {
    method: string;
    url: string;
    origin?: string;
    ip?: string;
    body?: string | Uint8Array | ReadableStream | null;
    headers?: Record<string, string>;
}
export interface ProxyResponse {
    status: number;
    headers: Record<string, string>;
    /** Upstream bytes for proxied responses; JSON text for the proxy's own errors. */
    body: string | Uint8Array;
}
export type ProxyHandler = (req: ProxyRequest) => Promise<ProxyResponse>;
/** Per-runtime state; defaults to this process's memory. */
export interface ProxyDeps {
    cache?: ResponseCache;
    rateLimiter?: RateLimiter;
}
export declare function createProxyHandler(config: CorsProxyConfig, deps?: ProxyDeps): ProxyHandler;
