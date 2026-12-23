import { describe, it, expect } from "vitest";
import { parseConfig, parseWindow, wildcardOriginWarning } from "../config.js";
describe("parseWindow", () => {
    it("parses milliseconds", () => {
        expect(parseWindow("500ms")).toBe(500);
    });
    it("parses seconds", () => {
        expect(parseWindow("30s")).toBe(30_000);
    });
    it("parses minutes", () => {
        expect(parseWindow("1m")).toBe(60_000);
        expect(parseWindow("5m")).toBe(300_000);
    });
    it("parses hours", () => {
        expect(parseWindow("1h")).toBe(3_600_000);
    });
    it("throws on invalid format", () => {
        expect(() => parseWindow("abc")).toThrow("Invalid window format");
        expect(() => parseWindow("10d")).toThrow("Invalid window format");
        expect(() => parseWindow("")).toThrow("Invalid window format");
    });
});
describe("parseConfig: cors.origins", () => {
    const base = { name: "my-app", allow: ["example.com"] };
    const missing = `Config requires "cors.origins": list the origins of the apps that use this proxy (e.g. ["https://my-app.example.com", "http://localhost:*"]), or ["*"] to let any website use it`;
    it("is required", () => {
        expect(() => parseConfig(base)).toThrow(missing);
        expect(() => parseConfig({ ...base, cors: { maxAge: 60 } })).toThrow(missing);
    });
    it("must be non-empty", () => {
        expect(() => parseConfig({ ...base, cors: { origins: [] } })).toThrow(missing);
    });
    it("keeps maxAge's default", () => {
        expect(parseConfig({ ...base, cors: { origins: ["https://my-app.example.com"] } }).cors).toEqual({
            origins: ["https://my-app.example.com"],
            maxAge: 86400,
        });
    });
    it("accepts an explicit wildcard, with a warning", () => {
        const config = parseConfig({ ...base, cors: { origins: ["*"] } });
        expect(wildcardOriginWarning(config)).toBe(`Warning: cors.origins includes "*": any website can use this proxy from its visitors' browsers`);
    });
    it("has no warning for listed origins", () => {
        const config = parseConfig({ ...base, cors: { origins: ["https://my-app.example.com"] } });
        expect(wildcardOriginWarning(config)).toBeUndefined();
    });
});
//# sourceMappingURL=config.test.js.map