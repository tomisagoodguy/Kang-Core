/**
 * 貸款等額本息（本息平均攤還）計算。
 */

/** 計算每月應繳金額（本金+利息）。annualRate 為百分比，如 3.5 代表 3.5%。 */
export function computeMonthlyPayment(principal: number, annualRate: number, termMonths: number): number {
    const r = annualRate / 100 / 12;
    if (r === 0) {
        return Math.round(principal / termMonths);
    }
    const payment = (principal * r) / (1 - Math.pow(1 + r, -termMonths));
    return Math.round(payment);
}

/** 計算單期扣款的本金/利息拆分。最後一期直接把剩餘本金全部收清，避免四捨五入殘值累積。 */
export function computeInstallment(
    remainingPrincipal: number,
    annualRate: number,
    monthlyPayment: number,
    isLastInstallment: boolean
): { interestPortion: number; principalPortion: number } {
    const r = annualRate / 100 / 12;
    const interestPortion = Math.round(remainingPrincipal * r);
    const principalPortion = isLastInstallment
        ? remainingPrincipal
        : Math.min(monthlyPayment - interestPortion, remainingPrincipal);
    return { interestPortion, principalPortion };
}

export interface LoanEntryLike {
    date?: string;
    tag?: string;
    amount?: number;
    description?: string;
    originalText?: string;
}

export interface PendingLoanEntry {
    id: string;
    amount: number;
    tag: "Loan";
    date: string;
    description: string;
    originalText: string;
    source: "system";
    /** 貸款名稱；有值代表是統計用的虛擬記帳，Firestore 沒有這筆，不可編輯／刪除 */
    pendingLoanName: string;
}

interface PendingLoanSource {
    id: string;
    name: string;
    annualRate: number;
    monthlyPayment: number;
    remainingPrincipal: number;
    paidInstallments: number;
    termMonths: number;
    dayOfMonth: number;
    lastTriggeredAt?: string;
}

/** 這筆記帳是否就是該貸款的月付：cron 寫入的、說明含貸款名稱的，或金額與月付相同的 Loan 記帳 */
export function isLoanPaymentEntry(entry: LoanEntryLike, loan: { id?: string; name: string; amount: number }): boolean {
    if (loan.id && entry.originalText === `System: loan ${loan.id}`) return true;
    return entry.tag === "Loan" && (!!entry.description?.includes(loan.name) || entry.amount === loan.amount);
}

/** 產生 firstMonth ~ lastMonth（YYYY-MM，含頭尾）間尚未入帳的月付；已入帳的月份略過，避免重複計算 */
export function buildPendingLoanEntries(
    loan: PendingLoanSource,
    entries: LoanEntryLike[],
    firstMonth: string,
    lastMonth: string
): PendingLoanEntry[] {
    const isLastInstallment = loan.paidInstallments + 1 >= loan.termMonths;
    const { interestPortion, principalPortion } = computeInstallment(loan.remainingPrincipal, loan.annualRate, loan.monthlyPayment, isLastInstallment);
    const amount = interestPortion + principalPortion;
    if (amount <= 0) return [];

    const result: PendingLoanEntry[] = [];
    let [year, month] = firstMonth.split("-").map(Number);
    for (;;) {
        const monthKey = `${year}-${String(month).padStart(2, "0")}`;
        if (monthKey > lastMonth) break;
        const recorded = loan.lastTriggeredAt?.startsWith(monthKey)
            || entries.some((e) => e.date?.startsWith(monthKey) && isLoanPaymentEntry(e, { id: loan.id, name: loan.name, amount }));
        if (!recorded) {
            const day = Math.min(loan.dayOfMonth, new Date(Date.UTC(year, month, 0)).getUTCDate());
            result.push({
                id: `pending-loan-${loan.id}-${monthKey}`,
                amount,
                tag: "Loan",
                date: `${monthKey}-${String(day).padStart(2, "0")}`,
                description: `${loan.name} 月付 [貸款]（尚未入帳）`,
                originalText: `Pending: loan ${loan.id}`,
                source: "system",
                pendingLoanName: loan.name,
            });
        }
        month += 1;
        if (month > 12) { month = 1; year += 1; }
    }
    return result;
}
