import type {
  CustomerBranch,
  GarageCustomer,
  Owner,
  Prisma,
  TenantTx,
  Vehicle,
  VehicleBranch,
} from '@gearva/database';

/**
 * Who sees which customer, with which details (flow.md 1.1, steps 7.17 and 7.18).
 *
 * A customer belongs to the branches where they were added or visited
 * (`customer_branches`), and a car to the branches where it was added or visited
 * (`vehicle_branches`). Staff of one branch see only those. `branchId` is the acting
 * person's branch, null for the garage owner, managers of all branches, "view as" and
 * system jobs, who see everything.
 *
 * Each has one home branch, whose name, email and notes are the garage's own row. Any
 * other branch has its own file on the link, so no branch reads or changes another's.
 */
type BranchId = string | null | undefined;

export function customerInBranch(branchId: BranchId): Prisma.GarageCustomerWhereInput {
  return branchId ? { branches: { some: { branchId } } } : {};
}

export function carInBranch(branchId: BranchId): Prisma.VehicleWhereInput {
  return branchId ? { branches: { some: { branchId } } } : {};
}

/**
 * The customer with the name, email and notes of this branch's file, and the phone only if
 * it was entered here: someone added by email may be known elsewhere with a phone this
 * garage (or branch) never had (step 7.23).
 */
export function customerAt<
  T extends GarageCustomer & { branches: CustomerBranch[]; owner?: Owner },
>(customer: T, branchId: BranchId): T {
  const file = customer.branches.find((b) => b.branchId === branchId && !b.isHome);
  const seen = file
    ? { ...customer, name: file.name ?? '', email: file.email, notes: file.notes }
    : customer;
  const phoneKnown = file ? file.phoneKnown : customer.phoneKnown;
  if (phoneKnown || !seen.owner) return seen;
  return { ...seen, owner: { ...seen.owner, phone: null } };
}

/** Customers whose phone, as this branch knows it, ends with these digits. */
export function phoneEndsWith(digits: string, branchId: BranchId): Prisma.GarageCustomerWhereInput {
  const owner = { phone: { endsWith: digits } };
  if (!branchId) return { owner, phoneKnown: true };
  return {
    owner,
    OR: [
      { branches: { some: { branchId, isHome: false, phoneKnown: true } } },
      { phoneKnown: true, branches: { some: { branchId, isHome: true } } },
    ],
  };
}

/** The car with this branch's notes. Everything else about a car is a fact, and shared. */
export function carAt<T extends Vehicle & { branches: VehicleBranch[] }>(
  car: T,
  branchId: BranchId,
): T {
  const file = car.branches.find((b) => b.branchId === branchId);
  return !file || file.isHome ? car : { ...car, notes: file.notes };
}

/** Adds the customer to a branch with that branch's file; already there changes nothing. */
export async function linkCustomer(
  tx: TenantTx,
  link: { garageId: string; garageCustomerId: string; branchId: string } & (
    | { isHome: true }
    | {
        isHome: false;
        name: string;
        phoneKnown: boolean;
        email?: string | null;
        notes?: string | null;
      }
  ),
): Promise<void> {
  await tx.customerBranch.createMany({ data: [link], skipDuplicates: true });
}

/** Adds the car to a branch; already there changes nothing. */
export async function linkCar(
  tx: TenantTx,
  link: {
    garageId: string;
    vehicleId: string;
    branchId: string;
    isHome: boolean;
    notes?: string | null;
  },
): Promise<void> {
  await tx.vehicleBranch.createMany({ data: [link], skipDuplicates: true });
}

/**
 * The branch a message to a customer is logged under: the sender's, else the customer's
 * only branch, else null (only people who see every branch find it in the log).
 */
export async function messageBranch(
  tx: TenantTx,
  garageId: string,
  garageCustomerId: string,
  actorBranchId: BranchId,
): Promise<string | null> {
  if (actorBranchId) return actorBranchId;
  const branches = await tx.customerBranch.findMany({
    where: { garageId, garageCustomerId },
    select: { branchId: true },
    take: 2,
  });
  return branches.length === 1 ? (branches[0]?.branchId ?? null) : null;
}
