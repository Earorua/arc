import { z } from "zod";

export type AdminAccessEnvironment = {
  ARC_ADMIN_EMAILS?: string;
  ARC_RESEARCH_UNLIMITED_ADMIN?: string;
  ARC_AI_ADMIN_MONTHLY_BUDGET_MICROS?: string;
  ARC_AI_MONTHLY_BUDGET_SCOPE?: string;
};

export type PinnedAdmin = Readonly<{ userId: string; email: string }>;
export type UnlimitedResearchAdmin = PinnedAdmin;

export type AdminPolicy = {
  configured: boolean;
  allows(email: string): boolean;
};

const adminEmailSchema = z.string()
  .trim()
  .toLowerCase()
  .max(254)
  .email()
  .refine((email) => !email.includes("*"), "Admin emails must be exact addresses.");

export function readAdminPolicy(environment: AdminAccessEnvironment): AdminPolicy {
  const raw = environment.ARC_ADMIN_EMAILS;
  if (typeof raw !== "string" || !raw.trim()) return { configured: false, allows: () => false };
  const parsed = z.array(adminEmailSchema).min(1).max(32).safeParse(raw.split(","));
  if (!parsed.success) return { configured: false, allows: () => false };
  const allowlist = new Set(parsed.data);
  return {
    configured: true,
    allows(email: string) {
      const candidate = adminEmailSchema.safeParse(email);
      return candidate.success && allowlist.has(candidate.data);
    },
  };
}

const grantSchema = z.object({
  userId: z.string().min(1).max(160).regex(/^[A-Za-z0-9_-]+$/u),
  email: adminEmailSchema,
}).strict();

// A read-only admin never inherits a quota exception just by joining the allowlist.
// Keep this server-only grant separate from the public policy and job fingerprint.
export function readUnlimitedResearchAdmin(environment: AdminAccessEnvironment): UnlimitedResearchAdmin | null {
  return readPinnedAdmin(environment, environment.ARC_RESEARCH_UNLIMITED_ADMIN);
}

export function readPinnedAdmin(environment: AdminAccessEnvironment, raw: unknown): PinnedAdmin | null {
  if (typeof raw !== "string" || !raw || raw.length > 1024) return null;
  try {
    const grant = grantSchema.safeParse(JSON.parse(raw));
    return grant.success && readAdminPolicy(environment).allows(grant.data.email) ? grant.data : null;
  } catch {
    return null;
  }
}
