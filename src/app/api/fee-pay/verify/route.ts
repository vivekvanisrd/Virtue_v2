import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import prisma, { prismaBypass } from "@/lib/prisma";

/**
 * GET /api/fee-pay/verify
 * Razorpay redirects here after parent completes payment.
 * Verifies signature, marks link as PAID, then redirects to thank-you page.
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || req.nextUrl.origin;

  const paymentId = searchParams.get("razorpay_payment_id");
  const linkId = searchParams.get("razorpay_payment_link_id");
  const referenceId = searchParams.get("razorpay_payment_link_reference_id") || "";
  const linkStatus = searchParams.get("razorpay_payment_link_status");
  const signature = searchParams.get("razorpay_signature");

  const thankYouBase = `${baseUrl}/fee-pay/thank-you`;

  if (!paymentId || !linkId || !linkStatus || !signature) {
    return NextResponse.redirect(`${thankYouBase}?status=error&msg=missing_params`);
  }

  if (linkStatus !== "paid") {
    return NextResponse.redirect(`${thankYouBase}?status=cancelled`);
  }

  // Verify signature — always required; fail closed if secret is missing
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!secret || secret.includes("PLACEHOLDER")) {
    console.error("[FEE_PAY_VERIFY] RAZORPAY_KEY_SECRET not configured — rejecting payment verification.");
    return NextResponse.redirect(`${thankYouBase}?status=error&msg=gateway_misconfigured`);
  }
  const payload = `${linkId}|${referenceId}|${linkStatus}|${paymentId}`;
  const expected = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  if (expected !== signature) {
    console.error("[FEE_PAY_VERIFY] Signature mismatch for payment:", paymentId);
    return NextResponse.redirect(`${thankYouBase}?status=error&msg=signature_mismatch`);
  }

  // Update DB
  if (referenceId) {
    try {
      await prisma.feePaymentLink.updateMany({
        where: { token: referenceId },
        data: {
          status: "PAID",
          razorpayPaymentId: paymentId,
          paidAt: new Date(),
        },
      });
    } catch (err: any) {
      console.error("[FEE_PAY_VERIFY] DB update failed:", err.message);
    }
  }

  // F7: Record the payment in the ledger (Collection + JournalEntry)
  if (referenceId && paymentId) {
    try {
      const { CounterService } = await import("@/lib/services/counter-service");

      const link = await prismaBypass.feePaymentLink.findFirst({
        where: { token: referenceId },
        select: { studentId: true, amount: true, schoolId: true, branchId: true },
      });

      if (link) {
        const activeFY = await prismaBypass.financialYear.findFirst({
          where: { schoolId: link.schoolId, isCurrent: true },
        });

        if (activeFY) {
          // Idempotency: skip if already recorded
          const existing = await prismaBypass.collection.findFirst({
            where: { paymentReference: paymentId },
          });

          if (!existing) {
            const school = await prismaBypass.school.findUnique({
              where: { id: link.schoolId },
              select: { code: true },
            });
            const branch = link.branchId
              ? await prismaBypass.branch.findUnique({ where: { id: link.branchId }, select: { code: true } })
              : null;

            const receiptNumber = await CounterService.generateReceiptNumber({
              schoolId: link.schoolId,
              schoolCode: school?.code || link.schoolId,
              branchId: link.branchId || "GLOBAL",
              branchCode: branch?.code || "MAIN",
              year: new Date().getFullYear().toString(),
            });

            const amount = Number(link.amount);

            await prismaBypass.collection.create({
              data: {
                receiptNumber,
                studentId: link.studentId,
                schoolId: link.schoolId,
                branchId: link.branchId || "GLOBAL",
                financialYearId: activeFY.id,
                amountPaid: amount,
                totalPaid: amount,
                paymentMode: "Razorpay",
                paymentReference: paymentId,
                collectedBy: "PARENT_PORTAL",
                isAutomated: true,
                status: "Success",
                paymentDate: new Date(),
                allocatedTo: { source: "fee_payment_link", token: referenceId },
              } as any,
            });

            // Journal entry: Dr 1120 (bank/online), Cr 1200 (AR)
            try {
              const [bankAcc, arAcc] = await Promise.all([
                prismaBypass.chartOfAccount.findFirst({ where: { schoolId: link.schoolId, accountCode: "1120" } }),
                prismaBypass.chartOfAccount.findFirst({ where: { schoolId: link.schoolId, accountCode: "1200" } }),
              ]);

              if (bankAcc && arAcc) {
                await prismaBypass.journalEntry.create({
                  data: {
                    schoolId: link.schoolId,
                    branchId: link.branchId || "GLOBAL",
                    financialYearId: activeFY.id,
                    entryType: "RECEIPT",
                    totalDebit: amount,
                    totalCredit: amount,
                    description: `Parent Payment Link Settlement - ${paymentId}`,
                    lines: {
                      create: [
                        { accountId: bankAcc.id, debit: amount, credit: 0 },
                        { accountId: arAcc.id, debit: 0, credit: amount },
                      ],
                    },
                  },
                });
                await prismaBypass.chartOfAccount.update({ where: { id: bankAcc.id }, data: { currentBalance: { increment: amount } } });
                await prismaBypass.chartOfAccount.update({ where: { id: arAcc.id }, data: { currentBalance: { decrement: amount } } });
              }
            } catch (jeErr: any) {
              console.error("[FEE_PAY_VERIFY] Journal entry failed (non-fatal):", jeErr.message);
            }
          }
        }
      }
    } catch (collErr: any) {
      console.error("[FEE_PAY_VERIFY] Collection creation failed (non-fatal):", collErr.message);
    }
  }

  return NextResponse.redirect(`${thankYouBase}?status=success&token=${referenceId}`);
}
