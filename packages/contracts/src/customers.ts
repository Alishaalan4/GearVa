import { z } from 'zod';
import { DISTANCE_UNITS, type DistanceUnit } from './distance';
import { paginationQuerySchema } from './pagination';
import { optionalPhoneSchema, phoneSchema } from './phone';
import { normalizePlate } from './text-normalize';

// Customers, vehicles and search (flow.md 3). Shared by the API and garage-web.

const optionalNotes = z
  .string()
  .trim()
  .max(1000)
  .transform((v) => (v === '' ? null : v))
  .nullable()
  .optional();

// ---------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------

/**
 * The garage's own contact email for reminders (flow.md 9, decision 2026-11-05).
 * Optional; an empty field clears it.
 */
const optionalEmail = z
  .string()
  .trim()
  .toLowerCase()
  .transform((v) => (v === '' ? null : v))
  .pipe(z.email().max(254).nullable())
  .nullable()
  .optional();

/**
 * flow.md 3.1: a name, and a phone or an email (at least one, step 7.23). Both are how the
 * person signs in to the owner app. The phone is stored in E.164 on the global owner.
 */
export const createCustomerSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    phone: optionalPhoneSchema,
    notes: optionalNotes,
    email: optionalEmail,
    /**
     * Step 7.17: the branch the customer is added to. Only for staff of all branches (the
     * default is the main branch); staff of one branch always add to their own.
     */
    branchId: z.uuid().optional(),
  })
  .refine((v) => v.phone || v.email, {
    path: ['phone'],
    message: 'Enter a phone number or an email',
  });
export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;

/**
 * The garage's own data about the customer. A phone can be added to someone who has none;
 * once there, it is the person's identity and fixed.
 */
export const updateCustomerSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  phone: phoneSchema.optional(),
  notes: optionalNotes,
  email: optionalEmail,
  remindersOptOut: z.boolean().optional(),
  marketingOptOut: z.boolean().optional(),
});
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;

export interface CustomerSummary {
  id: string;
  /** the garage's own name for the customer */
  name: string;
  /** E.164; null when this garage only has their email (step 7.23) */
  phone: string | null;
  /** the garage's own contact email */
  email: string | null;
}

/** Whether the person uses the owner app: `ACTIVE` once they created a password (flow.md 2.4). */
export const OWNER_APP_STATUSES = ['NONE', 'ACTIVE'] as const;
export type OwnerAppStatus = (typeof OWNER_APP_STATUSES)[number];

/**
 * The branches a customer belongs to, the home branch first (flow.md 1.1). Only for people
 * of all branches in a garage with more than one; empty for everyone else.
 */
export type CustomerBranches = { id: string; code: string; name: string }[];

export interface CustomerDetail extends CustomerSummary {
  branches: CustomerBranches;
  notes: string | null;
  remindersOptOut: boolean;
  marketingOptOut: boolean;
  createdAt: string;
  vehicles: VehicleItem[];
  appStatus: OwnerAppStatus;
  /** when they created the app password they use now; null without one */
  appSince: string | null;
}

/**
 * GET /v1/customers: the garage's customers, newest first, paginated (README 5.4: no
 * export). `q` filters by name, or by the end of the phone when it has 4+ digits.
 */
export const customerListQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().max(60).optional(),
  /** only this branch's customers; for people of all branches (staff of one always get theirs) */
  branchId: z.uuid().optional(),
});
export type CustomerListQuery = z.infer<typeof customerListQuerySchema>;

export interface CustomerListItem extends CustomerSummary {
  branches: CustomerBranches;
  vehicleCount: number;
  createdAt: string;
  /** step 7.13: the plates of their cars, oldest car first */
  plates: string[];
  /** step 7.13: the most urgent status of their cars (CarStatus); NONE without a car */
  status: CarStatus;
}

/** POST /v1/customers: a phone this garage already has returns that customer (flow.md 13). */
export interface CreateCustomerResponse extends CustomerDetail {
  created: boolean;
}

// ---------------------------------------------------------------------------
// Vehicles
// ---------------------------------------------------------------------------

const CURRENT_YEAR = new Date().getFullYear();

const plate = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .refine((v) => normalizePlate(v).length > 0, { message: 'Enter a plate' });

/** Make and model are free text with autocomplete from suggestions (flow.md 4.3). */
const vehicleText = z.string().trim().min(1).max(60);

/** flow.md 3.2: the odometer is entered in the car's unit and stored in km. */
export const createVehicleSchema = z.object({
  plate,
  make: vehicleText,
  model: vehicleText,
  year: z
    .number()
    .int()
    .min(1950)
    .max(CURRENT_YEAR + 1)
    .nullable()
    .optional(),
  distanceUnit: z.enum(DISTANCE_UNITS),
  /** in distanceUnit */
  odometer: z.number().int().min(0).max(3_000_000),
  notes: optionalNotes,
});
export type CreateVehicleInput = z.infer<typeof createVehicleSchema>;

/** The odometer changes only through visits (step 2.4), never by editing the car. */
export const updateVehicleSchema = createVehicleSchema
  .omit({ odometer: true })
  .partial()
  .extend({ notes: optionalNotes });
export type UpdateVehicleInput = z.infer<typeof updateVehicleSchema>;

export interface VehicleItem {
  id: string;
  /** as typed */
  plate: string;
  make: string;
  model: string;
  year: number | null;
  distanceUnit: DistanceUnit;
  /** last recorded odometer, in km (convert with fromKm for display) */
  currentKm: number;
}

export interface VehicleDetail extends VehicleItem {
  notes: string | null;
  lastOdometerAt: string | null;
  /** km per day from the history, null until there are 2 readings */
  avgDailyKm: number | null;
  /** today's estimate in km (flow.md 5.2), for quick entry */
  estimatedKm: number;
  customer: CustomerSummary;
  createdAt: string;
}

/** details of 409 VEHICLE_PLATE_EXISTS: the car that already has this plate. */
export interface PlateExistsDetails {
  vehicle: VehicleItem;
  customer: CustomerSummary;
}

// ---------------------------------------------------------------------------
// Search (flow.md 3.3)
// ---------------------------------------------------------------------------

/** One box for a plate or a phone number. */
/** Step 7.12: empty lists every car of the garage (the search page opens with them). */
export const searchQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().max(40).default(''),
});
export type SearchQuery = z.infer<typeof searchQuerySchema>;

/**
 * One row per car. A phone match lists every car of that customer; a matching customer
 * without a car comes back once with `vehicle: null`, so staff can add one.
 */
export interface SearchResult {
  customer: CustomerSummary;
  vehicle: (VehicleItem & { status: CarStatus }) | null;
}

/**
 * Step 7.12 (flow.md 3.3): how a car stands with its next services, by the reminder
 * rule (nextServiceStatus, flow.md 9.1): the worst of its open service and recommended
 * reminders (a warranty end is not a service). NONE: no open reminder.
 */
export const CAR_STATUSES = ['OVERDUE', 'SOON', 'OK', 'NONE'] as const;
export type CarStatus = (typeof CAR_STATUSES)[number];
