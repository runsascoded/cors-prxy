import { CF_RATE_LIMITER_BINDING } from "./rate-limit.js";
import type { RateLimitBinding } from "./rate-limit.js";
type Env = {
    [CF_RATE_LIMITER_BINDING]?: RateLimitBinding;
};
declare const _default: {
    fetch(request: Request, env: Env): Promise<Response>;
};
export default _default;
