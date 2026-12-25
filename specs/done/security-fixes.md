# Security fixes: cache isolation, redirect checks, safe defaults, shared rate limits, response hardening, binary bodies

An audit of `src/handler.ts` (2026-12-22, from the thrds session while designing a gist proxy) found six issues, most serious first. Each item says what goes wrong, a concrete failure, and the fix. Use TFFP for each: a test in `src/__tests__/` that fails on the current code, then the fix.

## Progress

- [x] Refactor: `createProxyHandler(config, { cache, rateLimiter })` replaces the module-level cache and rate-limit map, so runtimes can inject shared implementations and each test gets a fresh handler.
- [x] 6. Binary bodies: upstream bodies are read as bytes with a streaming 5MB limit; the Lambda adapter base64-encodes them; `dev` no longer decodes request bodies as UTF-8.
- [x] 1. Cache isolation: requests forwarding any header skip the cache unless it's listed in a new `cache.varyHeaders` (values join the key; credential headers can't be listed). Upstream non-2xx and `no-store` responses aren't cached, and get upstream `Cache-Control` (or `no-store`) instead of `public`. `private`, `no-cache` and `Set-Cookie` were also excluded at first, as the fix below says, but that stopped og-crd's proxy from caching GitHub pages (see Verify), and they guard nothing here: callers sharing an entry sent upstream identical anonymous requests, and cookies are never relayed or stored. Key includes the method: HEAD-then-GET was a real bug, not just fragile (the GET got the HEAD's empty body for the TTL). `ttl: 0` / `maxSize: 0` now disable caching (`LRUCache(0, …)` used to keep 1 entry). `forwardHeaders` are lowercased on load.
- [x] 2. Redirects: `redirect: "manual"`, each hop re-checked with `isAllowed` (which also rejects non-HTTP schemes); a disallowed hop is `403 {error: "Redirect target not allowed", host}`, more than 5 is `502`. Following the Fetch spec, 303 (and 301/302 after POST) become a bodiless GET (dropping `content-type` etc.), and credential headers are dropped when a hop changes origin. A streamed request body is read up front so 307/308 can re-send it. Checked against a real local server too, not just mocks: real `fetch` with `manual` returns the 3xx and its `Location`.
- [x] 5. Response hardening: `nosniff` + `sandbox; default-src 'none'` on every response (proxied, cached, and the proxy's own errors). Skipped the optional `Content-Disposition: attachment`: the sandbox already makes a navigated-to page inert.
- [x] 3. No default origins: `parseConfig` (so `loadConfig`, hence every command) throws without a non-empty `cors.origins`; `["*"]` still works when explicit, and `deploy`/`status` print a warning for it. Both live configs load: og-crd lists origins, aws-static-sso has an explicit `["*"]` (it now gets the warning).
- [x] 4. Shared rate limit / cache on Cloudflare:
  - `deploy` attaches a `ratelimit` binding (`RATE_LIMITER`, `simple: {limit: perIp, period}`) via the upload metadata (`workerMetadata`). `namespace_id` is an FNV-1a hash of the worker name, mod 2^31-1 (Cloudflare only says "a positive integer"; the raw 32-bit hash gave aws-static-sso 4157508685), so proxies on one account don't share counters. `rateLimit.window` must map to 10s or 60s, else `deploy` fails before any API call. The Worker uses the binding when present and falls back to memory otherwise (e.g. a worker deployed by an older version).
  - Cache: kept the in-memory LRU as a first tier and added the Cache API (`caches.default`) as a second (`tieredCache`), keyed under the worker's own origin (`/__cors-prxy-cache/<key>`), rather than replacing the LRU. Cloudflare only documents Cache API operations as working "on custom domains", and both live proxies are on `workers.dev`, where it may be a no-op.
  - Lambda: README says the limit is per container, best effort.
  - Also: the 429's `retry-after` was always `60`; it now follows `rateLimit.window`.
- [x] Verify on Cloudflare (2026-12-23: redeployed og-crd's and aws-static-sso's proxies with `db45b00`; checks used temporary debug builds on og-crd's Worker only):
  - The upload API accepts the `ratelimit` binding; the script settings show it, and the Worker gets `env.RATE_LIMITER`.
  - Rate limits barely bite. Inside one isolate the binding allows 61 calls for a key, then returns `success: false`. Counts didn't sync between isolates in EWR: a new isolate 2s later got a fresh 61, and 200 calls on one key over 42s (20 per request, spread over isolates) all succeeded. A 150-request burst from one IP spread over 13 isolates, and none got a 429. That's still no worse than the memory limiter, so the binding stays; README now describes the measured behavior.
  - The Cache API works on `workers.dev`: an entry stored by one isolate was read by five others in EWR. So the second tier is the one that shares responses across isolates.
  - aws-static-sso: same statuses and AWS bodies before and after (preflight 204, invalid OIDC `client/register` 400, portal 401); only the new hardening headers and `cache-control: no-store` / `x-cors-prxy-cache: skip` differ.
  - GitHub HTML pages send `cache-control: max-age=0, private, must-revalidate`, so item 1's original "don't cache `private`" rule stopped og-crd's proxy from caching anything (before, they were cached for `cache.ttl`). Item 1 now only excludes `no-store`.
  - 2026-12-25, redeployed both with `e3dc6e8`: og-crd's six demo repo pages return 200 with `og:image`, and a second pass hits the cache for all six (0.10–0.17s vs 0.56–0.98s). The namespace IDs are 558525609 (og-crd, unchanged) and 2010025038 (aws-static-sso, was 4157508685). aws-static-sso's probes match the previous deploy.

## 1. Cached responses leak between callers

The cache key is the target URL alone (`responseCache.get(targetUrl)`), and GET/HEAD caching is on by default (`cache.ttl` 300). With `forwardHeaders` including `authorization` (or `cookie`, or any header that changes the upstream response), caller A's authenticated response is cached and served to caller B, who sent no credentials. The README's "full proxy mode" example sets `cache.ttl: 0`, but nothing enforces it.

Fix:
- Never cache a request that forwarded a credential-bearing header (`authorization`, `cookie`, `proxy-authorization`, and any header named in a new `cache.varyHeaders`-style list). Simplest correct rule: if any forwarded header had a value, skip the cache unless that header is listed as safe to share.
- Never cache upstream responses with `Cache-Control: private` / `no-store`, or with `Set-Cookie`.
- Key on method too (HEAD and GET currently share an entry; harmless today but fragile).

## 2. Redirects bypass the allowlist

`fetch(targetUrl, { redirect: "follow" })` checks only the first URL against `allow`. Any open redirect on an allowlisted host (or a host that 30x's to a non-allowlisted one) makes the proxy fetch and return arbitrary URLs, including internal ones on Lambda (e.g. the instance metadata endpoint, if reachable).

Fix: `redirect: "manual"`; on 301/302/303/307/308, resolve `Location` against the current URL, re-run `isAllowed` (and the protocol check) on it, and follow up to a small cap (5). A disallowed hop returns 403 with the hop's host in the error.

## 3. The default CORS origin is `*`

With `cors.origins` unset, any website can use the proxy from its visitors' browsers: the default deploy is a public trampoline for the allowlisted domains.

Fix: no default origins. `deploy` refuses a config without `cors.origins` (error says to list the app's origins, or to write `["*"]` explicitly to opt in). Keep `["*"]` working when explicit, and have `deploy`/`status` print a warning when it's set.

## 4. Rate limit and cache live in per-instance memory

`rateLimitMap` and the LRU are module-level. Cloudflare runs many isolates of a Worker (per colo, recycled often) and Lambda many containers, so "60 requests per minute per IP" holds per instance, not per IP; a client spread across instances gets far more. The cache is similarly fragmented (that one's only a performance issue).

Fix:
- Cloudflare: use the Workers rate-limiting binding (`[[unsafe.bindings]]` / `ratelimits` in wrangler config, keyed by `cf-connecting-ip`), generated by `deploy-cf.ts` from `rateLimit`. Note its windows are 10s or 60s; map `rateLimit.window` onto one and reject others with a clear error.
- Cloudflare cache: use the Cache API (`caches.default`) instead of the in-memory LRU, honoring item 1's rules.
- Lambda: document that the limit is per container (best effort), or back it with something shared if it matters; at minimum, say so in the README.

## 5. Upstream content is served as-is on the proxy's origin

The upstream `Content-Type` passes through with no `X-Content-Type-Options` or CSP. If an allowlisted host serves HTML (or anything a browser will sniff as HTML), opening the proxy URL runs that page's scripts on the proxy's origin: a phishing or XSS foothold on your domain (`workers.dev` subdomain or custom route).

Fix: on every proxied response add `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox; default-src 'none'` (the page can still `fetch` it; a browser navigating to it gets an inert document). Optionally `Content-Disposition: attachment` for `text/html`.

## 6. Bodies are read as text, corrupting binary responses

`await response.text()` decodes every upstream body as UTF-8, so images, archives, protobuf, git packfiles etc. come back corrupted. The size check also happens after reading the whole body into memory.

Fix: read `arrayBuffer()` (or stream with a byte counter that aborts past `MAX_RESPONSE_SIZE`), store bytes in the cache, and return bytes. Request bodies on the CF path (`request.body`, a stream) already pass through; check the Lambda path does the same for binary (base64 `isBase64Encoded`).

## Tests

Exact-equality assertions (status, headers object, body bytes), e.g.:
- item 1: two requests to the same URL, the first with `authorization`, the second without; the second must be a cache miss reaching a mocked upstream (assert the upstream saw two requests).
- item 2: allowlisted host 302 → non-allowlisted host; assert 403 and that the upstream mock for the second host was never called.
- item 3: `loadConfig` of a config without `cors.origins` throws the expected message.
- item 5: response headers equal the expected object, including `x-content-type-options` and `content-security-policy`.
- item 6: a binary upstream body (bytes 0x00–0xFF) round-trips byte-identical.
