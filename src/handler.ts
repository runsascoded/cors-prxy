import { isAllowed } from "./allowlist.js"
import { memoryCache } from "./cache.js"
import type { CachedResponse, ResponseCache } from "./cache.js"
import { CREDENTIAL_HEADERS, parseWindow } from "./config.js"
import type { CorsProxyConfig } from "./config.js"
import { memoryRateLimiter } from "./rate-limit.js"
import type { RateLimiter } from "./rate-limit.js"
import picomatch from "picomatch"

const MAX_RESPONSE_SIZE = 5 * 1024 * 1024 // 5MB
const FETCH_TIMEOUT_MS = 10_000
const MAX_REDIRECTS = 5
const REDIRECT_STATUSES = [301, 302, 303, 307, 308]
/**
 * On every response: upstream content must not run as a page on the proxy's origin (a browser
 * navigating to a proxied HTML page gets an inert document; `fetch` callers are unaffected).
 */
const HARDENING_HEADERS = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "sandbox; default-src 'none'",
}
/** Dropped when a redirect turns the request into a bodiless GET, as the Fetch spec does. */
const BODY_HEADERS = ["content-type", "content-encoding", "content-language", "content-location"]

export interface ProxyRequest {
  method: string
  url: string
  origin?: string
  ip?: string
  body?: string | Uint8Array | ReadableStream | null
  headers?: Record<string, string>
}

export interface ProxyResponse {
  status: number
  headers: Record<string, string>
  /** Upstream bytes for proxied responses; JSON text for the proxy's own errors. */
  body: string | Uint8Array
}

export type ProxyHandler = (req: ProxyRequest) => Promise<ProxyResponse>

/** Per-runtime state; defaults to this process's memory. */
export interface ProxyDeps {
  cache?: ResponseCache
  rateLimiter?: RateLimiter
}

function matchOrigin(requestOrigin: string, patterns: string[]): boolean {
  for (const pattern of patterns) {
    if (pattern === "*") return true
    if (picomatch.isMatch(requestOrigin, pattern)) return true
  }
  return false
}

function corsHeaders(config: CorsProxyConfig, requestOrigin?: string): Record<string, string> {
  const allowedOrigin = requestOrigin && matchOrigin(requestOrigin, config.cors.origins)
    ? requestOrigin
    : config.cors.origins.includes("*") ? "*" : ""

  if (!allowedOrigin) return {}

  const methods = config.methods ?? ["GET", "HEAD"]
  const methodStr = methods[0] === "*"
    ? "GET, HEAD, POST, PUT, DELETE, PATCH, OPTIONS"
    : [...methods, "OPTIONS"].join(", ")

  const hdrs: Record<string, string> = {
    "access-control-allow-origin": allowedOrigin,
    "access-control-allow-methods": methodStr,
    "access-control-max-age": String(config.cors.maxAge),
    "x-cors-prxy": config.name,
  }

  if (config.forwardHeaders?.length) {
    hdrs["access-control-allow-headers"] = config.forwardHeaders.join(", ")
    hdrs["access-control-expose-headers"] = "*"
  }

  return hdrs
}

interface UpstreamRequest {
  method: string
  body?: BodyInit
  headers?: Record<string, string>
}

type UpstreamResult =
  | { response: Response }
  | { status: number, error: Record<string, string> }

/**
 * Fetch `targetUrl`, following redirects only to URLs the allowlist accepts. Like the Fetch spec,
 * 303 (and 301/302 after a POST) become a bodiless GET, and credentials are dropped when a
 * redirect leaves the current origin.
 */
async function fetchUpstream(targetUrl: string, init: UpstreamRequest, config: CorsProxyConfig): Promise<UpstreamResult> {
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS)
  let url = targetUrl
  let { method, body } = init
  const headers = init.headers && { ...init.headers }
  for (let redirects = 0; ; redirects++) {
    const response = await fetch(url, { method, body, headers, redirect: "manual", signal })
    const location = response.headers.get("location")
    if (!REDIRECT_STATUSES.includes(response.status) || location === null) return { response }
    await response.body?.cancel()

    if (redirects === MAX_REDIRECTS) {
      return { status: 502, error: { error: `Too many redirects (max ${MAX_REDIRECTS})` } }
    }
    let next: URL
    try {
      next = new URL(location, url)
    } catch {
      return { status: 502, error: { error: "Invalid redirect location" } }
    }
    if (!isAllowed(next.href, config.allow)) {
      return { status: 403, error: { error: "Redirect target not allowed", host: next.hostname } }
    }

    const toGet = (response.status === 303 && method !== "HEAD")
      || ((response.status === 301 || response.status === 302) && method === "POST")
    if (toGet) {
      method = "GET"
      body = undefined
    }
    if (headers) {
      if (toGet) for (const name of BODY_HEADERS) delete headers[name]
      if (next.origin !== new URL(url).origin) for (const name of CREDENTIAL_HEADERS) delete headers[name]
      headers["host"] = next.host
    }
    url = next.href
  }
}

/** Read a body, giving up (and cancelling the stream) once it passes `limit` bytes. */
async function readLimited(response: Response, limit: number): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (!response.body) return new Uint8Array()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      return undefined
    }
    chunks.push(value)
  }
  const body = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return body
}

function isMethodAllowed(method: string, config: CorsProxyConfig): boolean {
  const methods = config.methods ?? ["GET", "HEAD"]
  return methods[0] === "*" || methods.includes(method)
}

function isCacheable(method: string): boolean {
  return method === "GET" || method === "HEAD"
}

/** Configured headers present on the request, to send upstream. */
function forwardedHeaders(req: ProxyRequest, config: CorsProxyConfig): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const name of config.forwardHeaders ?? []) {
    const value = req.headers?.[name]
    if (value) headers[name] = value
  }
  return headers
}

/**
 * Shared-cache key for a request, or undefined if its response must not be shared: caching is off,
 * the method isn't GET/HEAD, or it forwards a header not listed in `cache.varyHeaders` (which
 * includes any credential header).
 */
function cacheKey(method: string, targetUrl: string, forwarded: Record<string, string>, config: CorsProxyConfig): string | undefined {
  if (!isCacheable(method) || config.cache.ttl <= 0 || config.cache.maxSize <= 0) return undefined
  const vary = config.cache.varyHeaders ?? []
  if (Object.keys(forwarded).some(name => !vary.includes(name) || CREDENTIAL_HEADERS.includes(name))) return undefined
  return [method, targetUrl, ...vary.map(name => `${name}: ${forwarded[name] ?? ""}`)].join("\n")
}

/**
 * Whether an upstream response may be shared between callers (whose requests, by `cacheKey`, were
 * identical and carried no credentials). `private` and `Set-Cookie` don't block it: upstream saw
 * the same anonymous request from each caller, and cookies are never relayed or stored. `no-store`
 * does, e.g. for a one-time value handed out on an anonymous GET. `cache.ttl` overrides freshness
 * (`max-age`, `no-cache`).
 */
function isShareable(response: Response): boolean {
  const cacheControl = response.headers.get("cache-control")?.toLowerCase() ?? ""
  return response.ok && !/(^|[\s,])no-store\b/.test(cacheControl)
}

function parseTargetUrl(reqUrl: string, config: CorsProxyConfig): string {
  const urlMode = config.urlMode ?? "query"

  if (urlMode === "query") {
    try {
      const parsed = new URL(reqUrl, "http://localhost")
      return parsed.searchParams.get("url") ?? ""
    } catch {
      return ""
    }
  }

  // Path mode: /<host>/<path>?search
  try {
    const parsed = new URL(reqUrl, "http://localhost")
    const match = parsed.pathname.match(/^\/([^/]+)(\/.*)?$/)
    if (!match) return ""
    const host = match[1]
    const path = match[2] || "/"
    return `https://${host}${path}${parsed.search}`
  } catch {
    return ""
  }
}

export function createProxyHandler(config: CorsProxyConfig, deps: ProxyDeps = {}): ProxyHandler {
  const cache = deps.cache ?? memoryCache(config.cache.maxSize, config.cache.ttl)
  const rateLimiter = deps.rateLimiter ?? memoryRateLimiter(config.rateLimit.perIp, parseWindow(config.rateLimit.window))
  return async req => {
    const res = await handleProxyRequest(req, config, cache, rateLimiter)
    return { ...res, headers: { ...res.headers, ...HARDENING_HEADERS } }
  }
}

async function handleProxyRequest(
  req: ProxyRequest,
  config: CorsProxyConfig,
  responseCache: ResponseCache,
  rateLimiter: RateLimiter,
): Promise<ProxyResponse> {
  const cors = corsHeaders(config, req.origin)

  // OPTIONS preflight
  if (req.method === "OPTIONS") {
    return { status: 204, headers: cors, body: "" }
  }

  // Method check
  if (!isMethodAllowed(req.method, config)) {
    const methods = config.methods ?? ["GET", "HEAD"]
    const allowed = methods[0] === "*" ? "any method" : [...methods, "OPTIONS"].join(", ")
    return {
      status: 405,
      headers: { ...cors, "content-type": "application/json" },
      body: JSON.stringify({ error: `Method not allowed. Supported: ${allowed}` }),
    }
  }

  // Parse target URL
  const targetUrl = parseTargetUrl(req.url, config)

  if (!targetUrl) {
    const hint = (config.urlMode ?? "query") === "query"
      ? "Missing ?url= parameter"
      : "Invalid path — expected /<host>/<path>"
    return {
      status: 400,
      headers: { ...cors, "content-type": "application/json" },
      body: JSON.stringify({ error: hint }),
    }
  }

  // Allowlist check
  if (!isAllowed(targetUrl, config.allow)) {
    return {
      status: 403,
      headers: { ...cors, "content-type": "application/json" },
      body: JSON.stringify({
        error: "Domain not allowed",
        allowed: config.allow.map(r => typeof r === "string" ? r : r.domain),
      }),
    }
  }

  // Rate limit
  if (req.ip && !await rateLimiter.limit(req.ip)) {
    return {
      status: 429,
      headers: { ...cors, "content-type": "application/json", "retry-after": String(Math.ceil(parseWindow(config.rateLimit.window) / 1000)) },
      body: JSON.stringify({ error: "Rate limit exceeded" }),
    }
  }

  const forwarded = forwardedHeaders(req, config)
  const key = cacheKey(req.method, targetUrl, forwarded, config)

  if (key !== undefined) {
    const cached = await responseCache.get(key)
    if (cached) {
      return {
        status: cached.status,
        headers: {
          ...cached.headers,
          ...cors,
          "x-cors-prxy-cache": "hit",
          "cache-control": `public, max-age=${config.cache.ttl}`,
        },
        body: req.method === "HEAD" ? "" : cached.body,
      }
    }
  }

  const upstreamReq: UpstreamRequest = { method: req.method }

  // Forward body for non-GET/HEAD; a stream is read up front so a 307/308 can re-send it
  if (!isCacheable(req.method) && req.body) {
    upstreamReq.body = req.body instanceof ReadableStream
      ? new Uint8Array(await new Response(req.body).arrayBuffer())
      : req.body as BodyInit
  }

  // Forward configured headers
  if (config.forwardHeaders?.length && req.headers) {
    const headers = { ...forwarded }
    // Always set Host to target, strip Origin
    const targetHost = new URL(targetUrl).host
    headers["host"] = targetHost
    delete headers["origin"]
    upstreamReq.headers = headers
  }

  // Fetch upstream
  let response: Response
  try {
    const result = await fetchUpstream(targetUrl, upstreamReq, config)
    if (!("response" in result)) {
      return {
        status: result.status,
        headers: { ...cors, "content-type": "application/json" },
        body: JSON.stringify(result.error),
      }
    }
    response = result.response
  } catch (err) {
    const message = err instanceof Error ? err.message : "Upstream fetch failed"
    return {
      status: 502,
      headers: { ...cors, "content-type": "application/json" },
      body: JSON.stringify({ error: message }),
    }
  }

  // Size check
  const contentLength = response.headers.get("content-length")
  if (contentLength && parseInt(contentLength, 10) > MAX_RESPONSE_SIZE) {
    return {
      status: 413,
      headers: { ...cors, "content-type": "application/json" },
      body: JSON.stringify({ error: "Response too large (>5MB)" }),
    }
  }

  const body = await readLimited(response, MAX_RESPONSE_SIZE)
  if (!body) {
    return {
      status: 413,
      headers: { ...cors, "content-type": "application/json" },
      body: JSON.stringify({ error: "Response too large (>5MB)" }),
    }
  }

  // Build response headers
  const upstreamContentType = response.headers.get("content-type") ?? "application/octet-stream"
  const shared = key !== undefined && isShareable(response)
  const responseHeaders: Record<string, string> = {
    ...cors,
    "content-type": upstreamContentType,
    "x-cors-prxy-cache": key === undefined ? "skip" : "miss",
    "cache-control": shared
      ? `public, max-age=${config.cache.ttl}`
      : response.headers.get("cache-control") ?? "no-store",
  }

  if (shared) {
    await responseCache.set(key, {
      status: response.status,
      headers: { "content-type": upstreamContentType },
      body,
    })
  }

  return {
    status: response.status,
    headers: responseHeaders,
    body: req.method === "HEAD" ? "" : body,
  }
}
