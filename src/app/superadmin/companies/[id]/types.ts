export interface OrgDetail {
  id: string;
  legalName: string;
  tradeName: string;
  businessType: string;
  domain: string;
  logoUrl: string | null;
  email: string;
  phone: string;
  country: string;
  state: string;
  city: string;
  address: string;
  gstin: string | null;
  registrationNumber: string | null;
  currency: string;
  timeZone: string;
  financialYearStartMonth: number;
  status: string;
  products: string[];
  plan: string | null;
  maxEmployees: number | null;
  subscriptionEndsAt: string | null;
  expired: boolean;
  daysLeft: number | null;
  provisionedBy: string;
  createdAt: string;
  updatedAt: string;
  ownerName: string | null;
  ownerEmail: string;
  userCount: number;
  employeeCount: number;
  lastActivityAt: string | null;
  tags: string[];
  accountManager: { id: string; name: string; email: string } | null;
  owner: { name: string; email: string; phone: string | null; status: string; lastLoginAt: string | null; emailVerified: boolean; mustChangePassword: boolean } | null;
}

export interface AuditRow {
  id: string;
  actorEmail: string;
  actorRole: string;
  action: string;
  targetLabel: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  success: boolean;
  message: string | null;
  ip: string | null;
  createdAt: string;
}
