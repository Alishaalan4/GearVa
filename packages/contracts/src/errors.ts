// Error codes returned by the API (README section 5.6).
// Every error response has the shape { code, message, details }.
// Add codes here as features need them; never return a code that is not listed.
export const ERROR_CODES = {
  BAD_REQUEST: 'BAD_REQUEST',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  UNAUTHORIZED: 'UNAUTHORIZED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  INVALID_2FA_CODE: 'INVALID_2FA_CODE',
  TOTP_ALREADY_ENABLED: 'TOTP_ALREADY_ENABLED',
  TOTP_NOT_ENABLED: 'TOTP_NOT_ENABLED',
  TOTP_SETUP_REQUIRED: 'TOTP_SETUP_REQUIRED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  EMAIL_ALREADY_USED: 'EMAIL_ALREADY_USED',
  // staff (step 7.24): a phone belongs to one account, and a link needs somewhere to go
  PHONE_ALREADY_USED: 'PHONE_ALREADY_USED',
  STAFF_CONTACT_REQUIRED: 'STAFF_CONTACT_REQUIRED',
  LINK_CONTACT_MISSING: 'LINK_CONTACT_MISSING',
  OWNER_ALREADY_ACTIVE: 'OWNER_ALREADY_ACTIVE',
  OWNER_NOT_ACTIVATED: 'OWNER_NOT_ACTIVATED',
  /** The car owner already uses the app; this garage's cars already appear there (flow.md 2.4). */
  // the owner app's first sign-in and the garage's password reset (step 7.23)
  OWNER_NOT_FOUND: 'OWNER_NOT_FOUND',
  PASSWORD_ALREADY_SET: 'PASSWORD_ALREADY_SET',
  OWNER_HAS_NO_PASSWORD: 'OWNER_HAS_NO_PASSWORD',
  PASSWORD_RESET_NOT_ALLOWED: 'PASSWORD_RESET_NOT_ALLOWED',
  PHONE_NOT_AVAILABLE: 'PHONE_NOT_AVAILABLE',
  CUSTOMER_PHONE_REQUIRED: 'CUSTOMER_PHONE_REQUIRED',
  // the customer has no app account or no email (step 7.26)
  MESSAGE_CHANNEL_MISSING: 'MESSAGE_CHANNEL_MISSING',
  // an offer that is off, not started or ended cannot be sent (step 7.27)
  OFFER_NOT_ACTIVE: 'OFFER_NOT_ACTIVE',
  CUSTOMER_CONTACT_REQUIRED: 'CUSTOMER_CONTACT_REQUIRED',
  /** "Invite to the app" needs the customer's email first (flow.md 2.4). */
  GARAGE_ALREADY_SUSPENDED: 'GARAGE_ALREADY_SUSPENDED',
  GARAGE_NOT_SUSPENDED: 'GARAGE_NOT_SUSPENDED',
  /** A trial can be extended only while the garage has never paid (flow.md 11.1). */
  GARAGE_NOT_IN_TRIAL: 'GARAGE_NOT_IN_TRIAL',
  /** A default service type with this code already exists (flow.md 11.4). */
  SERVICE_TYPE_CODE_EXISTS: 'SERVICE_TYPE_CODE_EXISTS',
  // two services of one garage with the same name (step 7.28)
  SERVICE_TYPE_NAME_EXISTS: 'SERVICE_TYPE_NAME_EXISTS',
  /** The application was already approved or rejected (flow.md 11.6). */
  APPLICATION_ALREADY_REVIEWED: 'APPLICATION_ALREADY_REVIEWED',
  /** An admin viewing a garage cannot change anything (flow.md 11.3). */
  VIEW_ONLY: 'VIEW_ONLY',
  GARAGE_LOCKED: 'GARAGE_LOCKED',
  INVALID_LINK: 'INVALID_LINK',
  USER_ALREADY_ACTIVE: 'USER_ALREADY_ACTIVE',
  USER_NOT_ACTIVATED: 'USER_NOT_ACTIVATED',
  CANNOT_MODIFY_OWNER: 'CANNOT_MODIFY_OWNER',
  MAIN_BRANCH_REQUIRED: 'MAIN_BRANCH_REQUIRED',
  /** A car with this plate already exists in the garage; details.vehicle is that car. */
  VEHICLE_PLATE_EXISTS: 'VEHICLE_PLATE_EXISTS',
  // the plate belongs to a customer of another branch; says nothing about them (step 7.17)
  VEHICLE_PLATE_OTHER_BRANCH: 'VEHICLE_PLATE_OTHER_BRANCH',
  /** An odometer lower than the last one or a jump over 5,000 km/day must be confirmed. */
  ODOMETER_CONFIRMATION_REQUIRED: 'ODOMETER_CONFIRMATION_REQUIRED',
  VISIT_ALREADY_FINISHED: 'VISIT_ALREADY_FINISHED',
  VISIT_HAS_NO_RECORDS: 'VISIT_HAS_NO_RECORDS',
  /** A total of 0 must be confirmed as free work (flow.md 7.1). */
  INVOICE_TOTAL_ZERO: 'INVOICE_TOTAL_ZERO',
  INVOICE_CANCELLED: 'INVOICE_CANCELLED',
  PAYMENT_EXCEEDS_REMAINING: 'PAYMENT_EXCEEDS_REMAINING',
  INVOICE_TOTAL_BELOW_PAID: 'INVOICE_TOTAL_BELOW_PAID',
  /** After the day of issue only the owner can edit (flow.md 7.5). */
  INVOICE_EDIT_WINDOW_CLOSED: 'INVOICE_EDIT_WINDOW_CLOSED',
  INVOICE_NOT_CANCELLED: 'INVOICE_NOT_CANCELLED',
  INVOICE_ALREADY_REISSUED: 'INVOICE_ALREADY_REISSUED',
  INVOICE_PDF_NOT_READY: 'INVOICE_PDF_NOT_READY',
  /** The round is not the reminder's next one, or the reminder is closed (flow.md 9.5). */
  REMINDER_NOT_DUE: 'REMINDER_NOT_DUE',
  /** A branch with active staff cannot be deactivated; move or deactivate them first. */
  BRANCH_HAS_STAFF: 'BRANCH_HAS_STAFF',
  /** Adding a branch or switching one on or off is done by Gearva (decision 2026-11-16). */
  BRANCHES_MANAGED_BY_GEARVA: 'BRANCHES_MANAGED_BY_GEARVA',
  /** An admin cannot deactivate or demote themselves (step 5.9). */
  CANNOT_MODIFY_SELF: 'CANNOT_MODIFY_SELF',
  /** There must always be one active super admin (step 5.9). */
  LAST_SUPER_ADMIN: 'LAST_SUPER_ADMIN',
  /** A car owner without a login email cannot get a link or a password (step 5.9). */
  NO_LOGIN_EMAIL: 'NO_LOGIN_EMAIL',
  /** A message to garages whose audience matches no garage (step 5.10). */
  NO_GARAGES_MATCH: 'NO_GARAGES_MATCH',
  /** An active staff member cannot be placed in (or reactivated in) an inactive branch. */
  BRANCH_INACTIVE: 'BRANCH_INACTIVE',
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export interface ApiErrorBody {
  code: ErrorCode;
  message: string;
  details: Record<string, unknown>;
}
