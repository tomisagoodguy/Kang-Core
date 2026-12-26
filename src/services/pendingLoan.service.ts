import { db } from "@/lib/firebase/admin";
import type { Loan } from "@/models/schema";
import { getTaiwanToday } from "@/utils/dateRange";
import { buildPendingLoanEntries, type LoanEntryLike, type PendingLoanEntry } from "@/utils/loan";

/**
 * 取得期間內「尚未入帳」的貸款月付（虛擬記帳，不寫入 Firestore），供統計把貸款算進支出。
 * 每日摘要、月報、記帳頁共用，確保各處數字一致。查詢失敗會拋錯，由呼叫端處理。
 * @param entries - 必須涵蓋 fromMonth ~ toMonth 的完整記帳，否則已入帳的月份會被誤判為未入帳
 * @param fromMonth - YYYY-MM
 * @param toMonth - YYYY-MM，超過台灣當月的部分會忽略
 */
export async function getPendingLoanEntries(
    userId: string,
    entries: LoanEntryLike[],
    fromMonth: string,
    toMonth: string,
): Promise<PendingLoanEntry[]> {
    const snap = await db.collection("loans")
        .where("userId", "==", userId)
        .where("status", "==", "active")
        .get();

    const currentMonth = getTaiwanToday().dateStr.slice(0, 7);
    const lastMonth = toMonth < currentMonth ? toMonth : currentMonth;

    return snap.docs.flatMap((doc) => {
        const data = doc.data();
        const createdAt: Date | undefined = data.createdAt?.toDate?.();
        // 只從貸款登錄到系統的月份起算，避免把首期扣款日改成過去時，整批舊月份突然多出支出
        const createdMonth = createdAt
            ? new Date(createdAt.getTime() + 8 * 3600000).toISOString().slice(0, 7)
            : currentMonth;
        const loan = { ...(data as Omit<Loan, "id">), id: doc.id };
        const firstMonth = [fromMonth, createdMonth, loan.startDate.slice(0, 7)].sort()[2];
        return buildPendingLoanEntries(loan, entries, firstMonth, lastMonth);
    });
}
