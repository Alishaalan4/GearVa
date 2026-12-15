import type { Prisma, TenantTx } from '@gearva/database';

/**
 * Step 7.17 (flow.md 1.1): a customer belongs to the branches where they were added or
 * visited (`customer_branches`). Staff of one branch see only its customers and their
 * cars; `branchId` is the acting person's branch, null for the garage owner, managers of
 * all branches, "view as" and system jobs, who see every customer.
 */
export function customerInBranch(
  branchId: string | null | undefined,
): Prisma.GarageCustomerWhereInput {
  return branchId ? { branches: { some: { branchId } } } : {};
}

/** Adds the customer to a branch; already there changes nothing. */
export async function linkToBranch(
  tx: TenantTx,
  link: { garageId: string; garageCustomerId: string; branchId: string },
): Promise<void> {
  await tx.customerBranch.createMany({ data: [link], skipDuplicates: true });
}

/**
 * The branch a message to a customer is logged under: the sender's, else the customer's
 * only branch, else null (only people who see every branch find it in the log).
 */
export async function messageBranch(
  tx: TenantTx,
  garageId: string,
  garageCustomerId: string,
  actorBranchId: string | null | undefined,
): Promise<string | null> {
  if (actorBranchId) return actorBranchId;
  const branches = await tx.customerBranch.findMany({
    where: { garageId, garageCustomerId },
    select: { branchId: true },
    take: 2,
  });
  return branches.length === 1 ? (branches[0]?.branchId ?? null) : null;
}
