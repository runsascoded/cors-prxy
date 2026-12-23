export declare class LRUCache<T> {
    private map;
    private maxSize;
    private ttlMs;
    constructor(maxSize: number, ttlSeconds: number);
    get(key: string): T | undefined;
    set(key: string, value: T): void;
    has(key: string): boolean;
    get size(): number;
}
export interface CachedResponse {
    status: number;
    headers: Record<string, string>;
    body: Uint8Array<ArrayBuffer>;
}
/** Where the handler keeps upstream responses; each entry lives for the cache's TTL. */
export interface ResponseCache {
    get(key: string): Promise<CachedResponse | undefined>;
    set(key: string, value: CachedResponse): Promise<void>;
}
/** LRU in this process's memory: per Lambda container / Worker isolate. */
export declare function memoryCache(maxSize: number, ttlSeconds: number): ResponseCache;
