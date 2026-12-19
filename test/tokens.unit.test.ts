import { describe, it, expect, beforeAll } from "vitest";
import jwt from "jsonwebtoken";
import { ALL_PERMISSION_KEYS } from "@/lib/auth/permissionCatalog";
import { encodePermissions, decodePermissions, signAccessToken, verifyAccessToken } from "@/lib/auth/tokens";

const base = {
  sub: "6b02dbb7a773be76c11cf73f",
  businessId: "6b02dbb7a773be76c11cf73a",
  roleId: "6b02dbb7a773be76c11cf73b",
  branchIds: [],
  warehouseIds: [],
  products: ["HRMS"],
};

describe("access token permissions", () => {
  beforeAll(() => {
    process.env.JWT_ACCESS_SECRET ??= "test-access-secret-".repeat(4);
    process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret-".repeat(4);
    process.env.MONGODB_URI ??= "mongodb://127.0.0.1:27017/unused";
  });

  it("round-trips every catalog key, plus keys outside the catalog", () => {
    const perms = [...ALL_PERMISSION_KEYS, "*", "retired.key"];
    expect(decodePermissions(encodePermissions(perms)).sort()).toEqual([...new Set(perms)].sort());
  });

  it("keeps the token small even with every right (nginx 502 / 4 KB cookie limit)", () => {
    const token = signAccessToken({ ...base, permissions: [...ALL_PERMISSION_KEYS] });
    expect(token.length).toBeLessThan(1500);
    expect(verifyAccessToken(token).permissions.length).toBe(ALL_PERMISSION_KEYS.size);
  });

  it("refuses a token encoded against another catalog", () => {
    expect(() => decodePermissions({ ...encodePermissions(["hr-employees.view"]), pv: "stale" })).toThrow();
  });

  it("still reads tokens signed with the plain list", () => {
    const old = jwt.sign({ ...base, permissions: ["hr-employees.view"] }, process.env.JWT_ACCESS_SECRET!, { expiresIn: 60 });
    expect(verifyAccessToken(old).permissions).toEqual(["hr-employees.view"]);
  });
});
