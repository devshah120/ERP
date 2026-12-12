import { NextRequest } from "next/server";
import { Types } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import { verifyAccessToken, type AccessTokenPayload } from "@/lib/auth/tokens";
import { ACCESS_TOKEN_COOKIE } from "@/lib/auth/cookies";
import { normalizeProducts, productForPermission, PRODUCT_SHORT_LABELS, type Product } from "@/lib/products";
import { LICENCE_MODULE_LABELS, modulesForPermission, normalizeModules, type LicenceModule } from "@/lib/licence/modules";

export interface AuthContext {
  userId: Types.ObjectId;
  businessId: Types.ObjectId;
  roleId: Types.ObjectId;
  permissions: string[];
  branchIds: Types.ObjectId[];
  warehouseIds: Types.ObjectId[];
  /** Products the workspace has bought; gates whole modules regardless of role. */
  products: Product[];
  /** HRMS modules the licence includes; absent means all of them. */
  modules?: LicenceModule[];
  /** True only on routes that opted in with `allowPasswordChangePending`. */
  mustChangePassword?: boolean;
}

export const PASSWORD_CHANGE_REQUIRED = "PASSWORD_CHANGE_REQUIRED";

/** Builds the context from a verified token payload (shared with the Server Component variant). */
export function contextFromPayload(payload: AccessTokenPayload): AuthContext {
  return {
    userId: new Types.ObjectId(payload.sub),
    businessId: new Types.ObjectId(payload.businessId),
    roleId: new Types.ObjectId(payload.roleId),
    permissions: payload.permissions,
    branchIds: payload.branchIds.map((id) => new Types.ObjectId(id)),
    warehouseIds: payload.warehouseIds.map((id) => new Types.ObjectId(id)),
    products: normalizeProducts(payload.products),
    modules: normalizeModules(payload.modules),
    mustChangePassword: payload.mustChangePassword === true,
  };
}

/**
 * Reads and verifies the access token cookie. Throws 401 if missing/invalid/expired.
 *
 * A user who still has to replace a temporary password gets 403
 * PASSWORD_CHANGE_REQUIRED from every route, except the few that pass
 * `allowPasswordChangePending` (who am I, change password).
 */
export function getAuthContext(req: NextRequest, opts?: { allowPasswordChangePending?: boolean }): AuthContext {
  const token = req.cookies.get(ACCESS_TOKEN_COOKIE)?.value;
  if (!token) throw AppError.unauthorized();

  let ctx: AuthContext;
  try {
    ctx = contextFromPayload(verifyAccessToken(token));
  } catch {
    throw AppError.unauthorized("Session expired, please log in again", "SESSION_EXPIRED");
  }

  if (ctx.mustChangePassword && !opts?.allowPasswordChangePending) {
    throw AppError.forbidden("Change your temporary password to continue.", PASSWORD_CHANGE_REQUIRED);
  }
  return ctx;
}

/**
 * Throws 403 if the auth context lacks the given permission. "*" grants
 * everything (Owner role) — but only within the products the workspace has
 * bought, so an HRMS-only customer's owner cannot reach ERP APIs and vice versa.
 */
export function requirePermission(ctx: AuthContext, permission: string): void {
  requireProductFor(ctx, permission);
  if (ctx.permissions.includes("*") || ctx.permissions.includes(permission)) return;
  throw AppError.forbidden(`Missing required permission: ${permission}`);
}

/**
 * Throws 403 unless the context holds at least one of the permissions — for
 * data that two screens show (the stock report on its own menu entry and
 * inside Stock on Hand). The first key is the one named in the error.
 */
export function requireAnyPermission(ctx: AuthContext, permissions: readonly string[]): void {
  if (permissions.some((p) => hasPermission(ctx, p))) return;
  requirePermission(ctx, permissions[0]);
}

/** Throws 403 when the permission's module belongs to a product this workspace has not bought. */
export function requireProductFor(ctx: AuthContext, permission: string): void {
  const product = productForPermission(permission);
  if (product && !ctx.products.includes(product)) {
    throw AppError.forbidden(`Your subscription does not include ${PRODUCT_SHORT_LABELS[product]}`, "PRODUCT_NOT_ENABLED");
  }
  const missing = unlicensedModules(ctx, permission);
  if (missing.length > 0) {
    throw AppError.forbidden(`Your licence does not include ${missing.map((m) => LICENCE_MODULE_LABELS[m]).join(" and ")}`, "MODULE_NOT_LICENSED");
  }
}

/** The licence modules a permission needs that this workspace has not bought. */
function unlicensedModules(ctx: AuthContext, permission: string): LicenceModule[] {
  if (!ctx.modules) return [];
  return modulesForPermission(permission).filter((m) => !ctx.modules!.includes(m));
}

/** True when the context holds the permission, without throwing. */
export function hasPermission(ctx: AuthContext, permission: string): boolean {
  const product = productForPermission(permission);
  if (product && !ctx.products.includes(product)) return false;
  if (unlicensedModules(ctx, permission).length > 0) return false;
  return ctx.permissions.includes("*") || ctx.permissions.includes(permission);
}
