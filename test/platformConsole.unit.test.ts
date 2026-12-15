import { describe, it, expect } from "vitest";
import { base32Encode, hotp, totp, verifyTotp, normalizeRecoveryCode } from "@/lib/platform/totp";
import { ipAllowed, isValidAllowEntry } from "@/lib/platform/settings";
import { toCsv } from "@/lib/platform/query";
import { platformCan, cleanPermissions } from "@/lib/platform/permissions";

process.env.MONGODB_URI ??= "mongodb://localhost:27017/test";
process.env.JWT_ACCESS_SECRET ??= "a".repeat(32);
process.env.JWT_REFRESH_SECRET ??= "b".repeat(32);

// RFC 4226 / 6238 test secret "12345678901234567890".
const SECRET = base32Encode(Buffer.from("12345678901234567890"));

describe("TOTP", () => {
  it("matches the RFC 4226 HOTP vectors", () => {
    expect(["755224", "287082", "359152", "969429", "338314"]).toEqual([0, 1, 2, 3, 4].map((c) => hotp(SECRET, c)));
  });
  it("matches the RFC 6238 SHA-1 vectors (last six digits)", () => {
    expect(totp(SECRET, 59_000)).toBe("287082");
    expect(totp(SECRET, 1111111109_000)).toBe("081804");
    expect(totp(SECRET, 1234567890_000)).toBe("005924");
  });
  it("accepts one step of drift and nothing else", () => {
    const at = 1234567890_000;
    expect(verifyTotp(SECRET, totp(SECRET, at - 30_000), at)).not.toBeNull();
    expect(verifyTotp(SECRET, totp(SECRET, at - 90_000), at)).toBeNull();
    expect(verifyTotp(SECRET, "12345", at)).toBeNull();
  });
  it("normalizes recovery codes typed loosely", () => {
    expect(normalizeRecoveryCode(" ab3d-ef9h ")).toBe("AB3D-EF9H");
    expect(normalizeRecoveryCode("ab3def9h")).toBe("AB3D-EF9H");
  });
});

describe("IP allowlist", () => {
  it("allows everything when empty and matches exact addresses and IPv4 ranges", () => {
    expect(ipAllowed(undefined, [])).toBe(true);
    expect(ipAllowed("10.1.2.3", ["10.0.0.0/8"])).toBe(true);
    expect(ipAllowed("::ffff:10.1.2.3", ["10.0.0.0/8"])).toBe(true);
    expect(ipAllowed("11.1.2.3", ["10.0.0.0/8"])).toBe(false);
    expect(ipAllowed("192.168.1.5", ["192.168.1.5"])).toBe(true);
    expect(ipAllowed(undefined, ["192.168.1.5"])).toBe(false);
  });
  it("validates entries", () => {
    expect(isValidAllowEntry("10.0.0.0/8")).toBe(true);
    expect(isValidAllowEntry("300.0.0.1")).toBe(false);
    expect(isValidAllowEntry("10.0.0.0/40")).toBe(false);
    expect(isValidAllowEntry("2001:db8::1")).toBe(true);
  });
});

describe("CSV export", () => {
  it("neutralises spreadsheet formulas and quotes separators", () => {
    const csv = toCsv(["a", "b"], [["=HYPERLINK(1)", 'x,"y"']]);
    expect(csv).toContain(`'=HYPERLINK(1)`);
    expect(csv).toContain(`"x,""y"""`);
  });
});

describe("platform permissions", () => {
  it("keeps owner-only keys for the owner, even with a full-access role", () => {
    expect(platformCan(["*"], false, "orgs.view")).toBe(true);
    expect(platformCan(["*"], false, "roles.manage")).toBe(false);
    expect(platformCan([], true, "roles.manage")).toBe(true);
    expect(platformCan(["orgs.view"], false, "orgs.edit")).toBe(false);
  });
  it("drops unknown keys", () => {
    expect(cleanPermissions(["orgs.view", "nope", "orgs.view"])).toEqual(["orgs.view"]);
  });
});

describe("secret encryption", () => {
  it("round-trips and detects tampering", async () => {
    const { encryptSecret, decryptSecret } = await import("@/lib/platform/crypto");
    const sealed = encryptSecret("JBSWY3DPEHPK3PXP");
    expect(sealed).not.toContain("JBSWY3DPEHPK3PXP");
    expect(decryptSecret(sealed)).toBe("JBSWY3DPEHPK3PXP");
    const parts = sealed.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => decryptSecret(parts.join("."))).toThrow();
  });
});
