import { z } from 'zod';
import {
  type GarageStatus,
  type SubscriptionPaymentMethod,
  GARAGE_STATUSES,
  SUBSCRIPTION_PAYMENT_METHODS,
} from './garages';
import { paginationQuerySchema } from './pagination';

// Admin monitoring and business view (flow.md 11.2, 11.5). Counts only: the admin never
// sees a garage's customers here (flow.md 12).

/** GET /admin/v1/monitoring/expiring: paid periods and trials ending soon (flow.md 11.2). */
export const expiringQuerySchema = z.object({
  /** paid garages whose period ends within this many days (about 3 weeks) */
  paidDays: z.coerce.number().int().min(1).max(365).default(21),
  /** trial garages whose trial ends within this many days */
  trialDays: z.coerce.number().int().min(1).max(90).default(7),
});
export type ExpiringQuery = z.infer<typeof expiringQuerySchema>;

/** Usage counts of one garage (flow.md 11.2). */
export interface GarageUsage {
  customers: number;
  vehicles: number;
  invoicesThisMonth: number;
  /** this month: automatic emails sent and failed, WhatsApp messages staff marked sent */
  emailsSent: number;
  emailsFailed: number;
  whatsappSent: number;
  lastLoginAt: string | null;
  /** the newest visit: daily use, even when nobody signs in again for weeks */
  lastVisitAt: string | null;
}

export interface MonitoredGarage {
  id: string;
  name: string;
  status: GarageStatus;
  isPaid: boolean;
  trialEndsAt: string | null;
  expiresAt: string | null;
  branchCount: number;
  usage: GarageUsage;
}

export interface ExpiringGarages {
  /** soonest first */
  paid: MonitoredGarage[];
  trials: MonitoredGarage[];
}

/** GET /admin/v1/monitoring/usage: every garage with its counts, paginated. */
export const usageQuerySchema = paginationQuerySchema.extend({
  /** matches the garage name, case-insensitive */
  q: z.string().trim().max(100).optional(),
  status: z.enum(GARAGE_STATUSES).optional(),
  paid: z.enum(['true', 'false']).optional(),
  /** only garages with no sign-in and no visit for this many days (flow.md 11.2) */
  inactiveDays: z.coerce.number().int().min(1).max(3650).optional(),
});
export type UsageQuery = z.infer<typeof usageQuerySchema>;

/** GET /admin/v1/monitoring/failures: messages that failed, newest first. */
export const failuresQuerySchema = paginationQuerySchema.extend({
  garageId: z.uuid().optional(),
});
export type FailuresQuery = z.infer<typeof failuresQuerySchema>;

/** A failed message, without its recipient or content: those belong to the garage. */
export interface FailedMessage {
  id: string;
  garage: { id: string; name: string };
  type: string;
  channel: string;
  error: string | null;
  createdAt: string;
}

/** The longest period the business view adds up at once: five years. */
export const BUSINESS_MAX_DAYS = 1830;

const businessFilters = z.object({
  /** UTC days, both included; the last 12 calendar months when left out */
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  method: z.enum(SUBSCRIPTION_PAYMENT_METHODS).optional(),
  /** matches the garage name, case-insensitive */
  q: z.string().trim().max(100).optional(),
  status: z.enum(GARAGE_STATUSES).optional(),
});

/** Both days or neither, in order, and not longer than BUSINESS_MAX_DAYS. */
const validPeriod = (v: { from?: string; to?: string }) => {
  if (!v.from && !v.to) return true;
  if (!v.from || !v.to) return false;
  const days = (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000;
  return days >= 0 && days < BUSINESS_MAX_DAYS;
};
const PERIOD_ERROR = { message: 'Send from and to, in order, at most five years', path: ['to'] };

/** GET /admin/v1/business (flow.md 11.5). */
export const businessQuerySchema = businessFilters.refine(validPeriod, PERIOD_ERROR);
export type BusinessQuery = z.infer<typeof businessQuerySchema>;

/** GET /admin/v1/business/payments: the payments behind the totals, newest first. */
export const businessPaymentsQuerySchema = paginationQuerySchema
  .extend(businessFilters.shape)
  .refine(validPeriod, PERIOD_ERROR);
export type BusinessPaymentsQuery = z.infer<typeof businessPaymentsQuerySchema>;

export interface BusinessAmount {
  revenueCents: number;
  payments: number;
}

/** Subscription revenue and growth of one period (flow.md 11.5). */
export interface BusinessView {
  /** the period shown, YYYY-MM-DD */
  from: string;
  to: string;
  totals: BusinessAmount & {
    /** garages that paid in the period */
    payingGarages: number;
    /** payments that were a garage's very first one; the others are renewals */
    firstPayments: number;
    renewals: number;
    newGarages: number;
    /** garages whose paid period or trial ended in the period and did not pay since */
    lostGarages: number;
  };
  /** the same number of days just before */
  previous: BusinessAmount & { from: string; to: string; newGarages: number };
  /** per day (up to two months) or per month, oldest first; key YYYY-MM-DD or YYYY-MM */
  series: (BusinessAmount & { key: string; newGarages: number })[];
  byMethod: Record<SubscriptionPaymentMethod, BusinessAmount>;
  /** who paid the most, at most 8 */
  topGarages: (BusinessAmount & { id: string; name: string; status: GarageStatus })[];
  /** every garage today, whatever the filters */
  now: {
    byStatus: Record<GarageStatus, number>;
    /** garages that have paid at least once, and those that never have */
    paid: number;
    unpaid: number;
    /** active paid garages whose period ends within 30 days */
    endingSoon: number;
    allTime: BusinessAmount;
  };
}

/** One subscription payment: who paid, how much, how, for which period, who recorded it. */
export interface BusinessPayment {
  id: string;
  garage: { id: string; name: string; status: GarageStatus };
  amountCents: number;
  method: SubscriptionPaymentMethod;
  paidOn: string;
  periodStart: string;
  newExpiryDate: string;
  extraBranches: number;
  note: string | null;
  recordedBy: string;
  /** the garage's very first payment */
  isFirst: boolean;
}
