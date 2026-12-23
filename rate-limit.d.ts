/** Decides whether one more request under `key` is allowed. */
export interface RateLimiter {
    limit(key: string): Promise<boolean>;
}
/** Fixed-window counter in this process's memory: per Lambda container / Worker isolate, not global. */
export declare function memoryRateLimiter(perKey: number, windowMs: number): RateLimiter;
/** Name of the Workers rate-limit binding `deploy` attaches to a Cloudflare proxy. */
export declare const CF_RATE_LIMITER_BINDING = "RATE_LIMITER";
/** A Workers rate-limit binding (`env.RATE_LIMITER`). */
export interface RateLimitBinding {
    limit(options: {
        key: string;
    }): Promise<{
        success: boolean;
    }>;
}
/** Counts shared by all isolates in a Cloudflare location (approximate, not global). */
export declare function bindingRateLimiter(binding: RateLimitBinding): RateLimiter;
