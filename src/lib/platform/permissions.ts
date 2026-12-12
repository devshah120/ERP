/**
 * Platform console permissions and the seeded administrator roles.
 *
 * Client-safe (no server imports): the sidebar, command palette and role
 * editor read the same catalog the APIs enforce. Every platform API checks a
 * key here on the server; the screens only hide what the server would refuse.
 */

export interface PlatformPermission {
  key: string;
  label: string;
  group: string;
  /** Catalog version that introduced the key: system roles created earlier receive their new defaults once. */
  since: number;
}

export const PLATFORM_CATALOG_VERSION = 1;

export const PLATFORM_PERMISSIONS: readonly PlatformPermission[] = [
  { key: "overview.view", label: "View the executive dashboard", group: "Overview", since: 1 },

  { key: "orgs.view", label: "View organizations", group: "Organizations", since: 1 },
  { key: "orgs.create", label: "Create organizations", group: "Organizations", since: 1 },
  { key: "orgs.edit", label: "Edit details, notes, tags and account manager", group: "Organizations", since: 1 },
  { key: "orgs.subscription", label: "Change products, plan, limits and expiry", group: "Organizations", since: 1 },
  { key: "orgs.suspend", label: "Suspend and activate organizations", group: "Organizations", since: 1 },
  { key: "orgs.owner-password", label: "Reset an owner's password", group: "Organizations", since: 1 },
  { key: "orgs.security", label: "View an organization's sign-in security", group: "Organizations", since: 1 },
  { key: "orgs.export", label: "Export organizations", group: "Organizations", since: 1 },

  { key: "admins.view", label: "View administrators", group: "Administrators", since: 1 },
  { key: "admins.manage", label: "Add, change and disable administrators", group: "Administrators", since: 1 },
  { key: "roles.manage", label: "Create and edit administrator roles (Platform Owner only)", group: "Administrators", since: 1 },

  { key: "security.view", label: "View sign-in history and sessions", group: "Security", since: 1 },
  { key: "security.manage", label: "End sessions and change security policy", group: "Security", since: 1 },

  { key: "audit.view", label: "View the administrative log", group: "Audit log", since: 1 },
  { key: "audit.export", label: "Export the administrative log", group: "Audit log", since: 1 },
];

export const PLATFORM_PERMISSION_KEYS = new Set(PLATFORM_PERMISSIONS.map((p) => p.key));

/** Keys only the Platform Owner holds, whatever a role says. */
export const OWNER_ONLY_PERMISSIONS = new Set(["roles.manage"]);

export const OWNER_ROLE_KEY = "PLATFORM_OWNER";

export interface SystemRoleDef {
  key: string;
  name: string;
  description: string;
  permissions: string[];
}

export const SYSTEM_ROLES: readonly SystemRoleDef[] = [
  {
    key: OWNER_ROLE_KEY,
    name: "Platform Owner",
    description: "Full control of the platform. Held by the account set on the server; can't be changed by anyone else.",
    permissions: ["*"],
  },
  {
    key: "SUPER_ADMIN",
    name: "Super Admin",
    description: "Everything except editing roles and the Platform Owner's account.",
    permissions: ["*"],
  },
  {
    key: "FINANCE_ADMIN",
    name: "Finance Admin",
    description: "Subscriptions, plans and limits; read access to organizations and the log.",
    permissions: ["overview.view", "orgs.view", "orgs.subscription", "orgs.export", "audit.view"],
  },
  {
    key: "CUSTOMER_SUPPORT",
    name: "Customer Support",
    description: "Organization details, notes and tags, owner password resets.",
    permissions: ["overview.view", "orgs.view", "orgs.edit", "orgs.owner-password", "orgs.security"],
  },
  {
    key: "TECH_OPS",
    name: "Technical Operations",
    description: "Suspensions, security and the administrative log.",
    permissions: ["overview.view", "orgs.view", "orgs.suspend", "orgs.security", "security.view", "audit.view"],
  },
  {
    key: "READ_ONLY",
    name: "Read Only Analyst",
    description: "Sees the dashboard, organizations and the log; changes nothing.",
    permissions: ["overview.view", "orgs.view", "audit.view"],
  },
];

/** Does a holder of `permissions` have `key`? Owner-only keys need `isOwner`. */
export function platformCan(permissions: readonly string[], isOwner: boolean, key: string): boolean {
  if (isOwner) return true;
  if (OWNER_ONLY_PERMISSIONS.has(key)) return false;
  return permissions.includes("*") || permissions.includes(key);
}

/** Keeps only catalog keys (and "*"), deduplicated. */
export function cleanPermissions(keys: readonly string[]): string[] {
  return [...new Set(keys.filter((k) => k === "*" || PLATFORM_PERMISSION_KEYS.has(k)))];
}
