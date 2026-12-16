import type { BranchItem } from '@gearva/contracts';

export type BranchOption = Pick<BranchItem, 'id' | 'name' | 'code'>;

export function BranchOptions({ branches }: { branches: BranchOption[] }) {
  return branches.map((b) => (
    <option key={b.id} value={b.id}>
      {b.name} ({b.code})
    </option>
  ));
}
