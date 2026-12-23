import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
/** Headers that identify the caller: requests carrying them are never cached. */
export const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"];
/** Resolve effective runtime: explicit > inferred from `region` > default "cloudflare" */
export function resolveRuntime(config) {
    if (config.runtime)
        return config.runtime;
    // If region was explicitly set (not just the default), assume lambda for BC
    return "cloudflare";
}
const DEFAULTS = {
    region: "us-east-1",
    rateLimit: { perIp: 60, window: "1m" },
    cors: { maxAge: 86400 },
    cache: { ttl: 300, maxSize: 1000 },
    tags: {},
};
export function parseWindow(s) {
    const match = s.match(/^(\d+)(ms|s|m|h)$/);
    if (!match)
        throw new Error(`Invalid window format: "${s}" (expected e.g. "1m", "30s", "500ms")`);
    const [, value, unit] = match;
    const n = parseInt(value, 10);
    switch (unit) {
        case "ms": return n;
        case "s": return n * 1000;
        case "m": return n * 60_000;
        case "h": return n * 3_600_000;
        default: throw new Error(`Unknown time unit: ${unit}`);
    }
}
export async function loadConfig(path) {
    const configPath = resolve(path ?? ".cors-prxy.json");
    let raw;
    try {
        raw = await readFile(configPath, "utf-8");
    }
    catch {
        throw new Error(`Config file not found: ${configPath}`);
    }
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch {
        throw new Error(`Invalid JSON in config file: ${configPath}`);
    }
    return parseConfig(parsed);
}
function lowercaseHeaderList(value, field) {
    if (value === undefined)
        return undefined;
    if (!Array.isArray(value) || !value.every(v => typeof v === "string")) {
        throw new Error(`"${field}" must be an array of header names`);
    }
    return value.map(v => v.toLowerCase());
}
/** Validate a parsed config file and fill in defaults. */
export function parseConfig(parsed) {
    if (!parsed.name || typeof parsed.name !== "string") {
        throw new Error(`Config requires a "name" string field`);
    }
    if (!Array.isArray(parsed.allow) || parsed.allow.length === 0) {
        throw new Error(`Config requires a non-empty "allow" array`);
    }
    for (const rule of parsed.allow) {
        if (typeof rule === "string")
            continue;
        if (typeof rule === "object" && rule !== null && "domain" in rule && "paths" in rule) {
            if (typeof rule.domain !== "string") {
                throw new Error(`AllowRule object requires a "domain" string`);
            }
            if (!Array.isArray(rule.paths)) {
                throw new Error(`AllowRule object requires a "paths" array`);
            }
            continue;
        }
        throw new Error(`Invalid allow rule: ${JSON.stringify(rule)}`);
    }
    const cors = { ...DEFAULTS.cors, ...parsed.cors };
    const { origins } = cors;
    if (!Array.isArray(origins) || origins.length === 0 || !origins.every(o => typeof o === "string")) {
        throw new Error(`Config requires "cors.origins": list the origins of the apps that use this proxy ` +
            `(e.g. ["https://my-app.example.com", "http://localhost:*"]), or ["*"] to let any website use it`);
    }
    const cache = { ...DEFAULTS.cache, ...parsed.cache };
    const varyHeaders = lowercaseHeaderList(cache.varyHeaders, "cache.varyHeaders");
    if (varyHeaders) {
        if (varyHeaders.some(h => CREDENTIAL_HEADERS.includes(h))) {
            throw new Error(`cache.varyHeaders cannot include credential headers (${CREDENTIAL_HEADERS.join(", ")}): requests carrying them are never cached`);
        }
        cache.varyHeaders = varyHeaders;
    }
    return {
        name: parsed.name,
        region: parsed.region ?? DEFAULTS.region,
        allow: parsed.allow,
        rateLimit: { ...DEFAULTS.rateLimit, ...parsed.rateLimit },
        cors: { ...cors, origins },
        cache,
        tags: { ...DEFAULTS.tags, ...parsed.tags },
        runtime: parsed.runtime,
        cloudflare: parsed.cloudflare,
        methods: parsed.methods,
        forwardHeaders: lowercaseHeaderList(parsed.forwardHeaders, "forwardHeaders"),
        urlMode: parsed.urlMode,
    };
}
/** Set when `cors.origins` lets any website use the proxy (allowed, but worth a reminder). */
export function wildcardOriginWarning(config) {
    if (!config.cors.origins.includes("*"))
        return undefined;
    return `Warning: cors.origins includes "*": any website can use this proxy from its visitors' browsers`;
}
//# sourceMappingURL=config.js.map