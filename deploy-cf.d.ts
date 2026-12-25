import type { CorsProxyConfig } from "./config.js";
import type { DeployResult } from "./deploy-lambda.js";
export declare function resolveAccountId(apiToken: string, config?: CorsProxyConfig): Promise<string>;
/**
 * FNV-1a hash of the worker name: a stable rate-limit namespace per proxy, so proxies on one
 * account don't share counters. Kept within 1..2^31-1: Cloudflare only says "a positive integer".
 */
export declare function rateLimitNamespaceId(workerName: string): string;
/** Upload metadata for the worker script, including its rate-limit binding. */
export declare function workerMetadata(config: CorsProxyConfig, workerName: string): {
    main_module: string;
    compatibility_date: string;
    compatibility_flags: string[];
    bindings: {
        type: string;
        name: string;
        namespace_id: string;
        simple: {
            limit: number;
            period: number;
        };
    }[];
};
export declare function deployCf(config: CorsProxyConfig): Promise<DeployResult>;
export declare function destroyCf(config: CorsProxyConfig): Promise<void>;
export declare function destroyCfByName(name: string, config?: CorsProxyConfig): Promise<void>;
export interface CfWorkerInfo {
    name: string;
    endpoint: string;
}
export declare function listCfWorkers(accountId: string, apiToken: string): Promise<CfWorkerInfo[]>;
