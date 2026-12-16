import { z } from 'zod';
import type { GarageStatus, Locale } from './garages';
import { LOCALES } from './garages';
import { optionalPhoneSchema } from './phone';
import { type LinkMessage, LINK_CHANNELS, acceptEmail, signInIdentifierSchema } from './sign-in';

// Garage staff (V1): set password, login, branches and staff management.
// flow.md 1 (permission matrix), 2.1, 2.2, 2.5. Shared by the API and garage-web.

export const STAFF_ROLES = ['OWNER', 'MANAGER', 'MECHANIC', 'RECEPTIONIST'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

/** Roles the owner can give. The single OWNER is created by the admin (flow.md 2.1). */
export const INVITABLE_ROLES = ['MANAGER', 'MECHANIC', 'RECEPTIONIST'] as const;

/** Mechanics and receptionists work in one branch (flow.md 1). */
export const BRANCH_BOUND_ROLES: readonly StaffRole[] = ['MECHANIC', 'RECEPTIONIST'];

export const PASSWORD_MIN_LENGTH = 10;

const password = z.string().min(PASSWORD_MIN_LENGTH).max(200);

/** The set-password page, for both the invite link and a password-reset link. */
export const setPasswordSchema = z.object({
  token: z.string().min(20).max(200),
  password,
});
export type SetPasswordInput = z.infer<typeof setPasswordSchema>;

/** A phone number or an email (step 7.24), and the password. */
export const staffLoginSchema = z.preprocess(
  acceptEmail,
  z.object({ identifier: signInIdentifierSchema, password: z.string().min(1).max(200) }),
);
export type StaffLoginInput = z.infer<typeof staffLoginSchema>;

/** Why a garage is locked (flow.md 2.5); sent in `details.reason` with GARAGE_LOCKED. */
export type GarageLockReason = 'suspended' | 'expired' | 'trial_ended';

export interface StaffProfile {
  id: string;
  name: string;
  /** null for someone who signs in with their phone */
  email: string | null;
  role: StaffRole;
  locale: Locale;
  /** null = all branches */
  branchId: string | null;
  garage: {
    id: string;
    name: string;
    status: GarageStatus;
    defaultLocale: Locale;
    timezone: string;
  };
  /**
   * true for a Gearva admin's read-only "view as garage" session (flow.md 11.3): the app
   * shows a banner, and the API refuses every change with VIEW_ONLY.
   */
  viewOnly: boolean;
}

/** POST /v1/auth/view-as: the one-time code from the admin app's link (flow.md 11.3). */
export const viewAsSchema = z.object({ code: z.string().min(20).max(200) });
export type ViewAsInput = z.infer<typeof viewAsSchema>;

// Branches: Gearva (admin) adds them and switches them on or off; the OWNER edits the
// name, address and phone; OWNER and MANAGER can list (decision 2026-11-16).

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

export const createBranchSchema = z.object({
  name: z.string().trim().min(2).max(120),
  address: optionalText(200),
  phone: optionalPhoneSchema,
});
export type CreateBranchInput = z.infer<typeof createBranchSchema>;

export const updateBranchSchema = createBranchSchema.partial().extend({
  isActive: z.boolean().optional(),
});
export type UpdateBranchInput = z.infer<typeof updateBranchSchema>;

export interface BranchItem {
  id: string;
  name: string;
  /** BR1, BR2, ... used in invoice numbers; never changes */
  code: string;
  address: string | null;
  phone: string | null;
  isMain: boolean;
  isActive: boolean;
}

/** The admin's view of a garage's branch: also how many active staff work there. */
export interface AdminBranchItem extends BranchItem {
  activeStaff: number;
}

// Staff (OWNER only).

const branchRule = (v: { role?: StaffRole; branchId?: string | null }) =>
  v.role === undefined || !BRANCH_BOUND_ROLES.includes(v.role) || !!v.branchId;
const branchRuleMessage = {
  message: 'Mechanics and receptionists need a branch',
  path: ['branchId'],
};

const optionalStaffEmail = z
  .string()
  .trim()
  .toLowerCase()
  .transform((v) => (v === '' ? null : v))
  .pipe(z.email().max(254).nullable())
  .nullable()
  .optional();

/** A phone or an email, at least one; the link goes by the one chosen (step 7.24). */
export const inviteStaffSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    email: optionalStaffEmail,
    phone: optionalPhoneSchema,
    sendBy: z.enum(LINK_CHANNELS).optional(),
    role: z.enum(INVITABLE_ROLES),
    /** null = all branches (managers only) */
    branchId: z.uuid().nullable(),
    locale: z.enum(LOCALES),
  })
  .refine(branchRule, branchRuleMessage)
  .refine((v) => v.phone || v.email, {
    path: ['phone'],
    message: 'Enter a phone number or an email',
  })
  .refine((v) => v.sendBy !== 'EMAIL' || v.email, {
    path: ['email'],
    message: 'Enter the email to send the link to',
  })
  .refine((v) => v.sendBy !== 'WHATSAPP' || v.phone, {
    path: ['phone'],
    message: 'Enter the phone number to send the link to',
  });
export type InviteStaffInput = z.infer<typeof inviteStaffSchema>;

export const updateStaffSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    email: optionalStaffEmail,
    phone: optionalPhoneSchema,
    role: z.enum(INVITABLE_ROLES).optional(),
    branchId: z.uuid().nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .refine(branchRule, branchRuleMessage);
export type UpdateStaffInput = z.infer<typeof updateStaffSchema>;

export interface StaffItem {
  id: string;
  name: string;
  /** a phone, an email, or both: the person signs in with either (step 7.24) */
  email: string | null;
  /** E.164 */
  phone: string | null;
  role: StaffRole;
  locale: Locale;
  branchId: string | null;
  isActive: boolean;
  /** false until the invite link was used */
  hasPassword: boolean;
  linkExpiresAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
}

/** POST /v1/users, .../invite and .../password-reset: the person, and the WhatsApp message. */
export interface StaffLinkResponse extends StaffItem {
  whatsapp: LinkMessage | null;
}
