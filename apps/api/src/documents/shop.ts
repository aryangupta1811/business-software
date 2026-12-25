import { branches, businesses, eq, type Transaction } from '@business-software/db';
import type { BillLanguage, BillSellerView } from '@business-software/shared';

/** The shop at the top of a paper that isn't a bill, as it is now, and the language it prints in. */
export async function shopOnPaper(
  tx: Transaction,
  branchId: string,
): Promise<{ seller: BillSellerView; language: BillLanguage }> {
  const [shop] = await tx
    .select({
      language: businesses.billLanguage,
      seller: {
        businessName: businesses.name,
        phone: businesses.phone,
        branchName: branches.name,
        address: branches.address,
        pinCode: branches.pinCode,
        stateCode: branches.stateCode,
        gstin: branches.gstin,
        drugLicence: branches.drugLicence,
        fssai: branches.fssai,
      },
    })
    .from(branches)
    .innerJoin(businesses, eq(businesses.id, branches.businessId))
    .where(eq(branches.id, branchId));
  if (shop === undefined) throw new Error('A paper for a branch that is not there');
  return { seller: shop.seller, language: shop.language as BillLanguage };
}
