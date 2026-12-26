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

/**
 * 計算本月尚未入帳的貸款月付總額（供每日摘要顯示，不計入支出）。
 * 已由 cron 扣款（lastTriggeredAt 落在本月），或已手動記一筆說明含貸款名稱的 Loan 記帳，都視為已入帳。
 * @param month - YYYY-MM
 */
export function sumUnrecordedLoanPayments(
    loans: Array<{ name: string; annualRate: number; monthlyPayment: number; remainingPrincipal: number; paidInstallments: number; termMonths: number; lastTriggeredAt?: string }>,
    monthEntries: Array<{ tag?: string; description?: string }>,
    month: string
): number {
    return loans
        .filter((l) => !l.lastTriggeredAt?.startsWith(month))
        .filter((l) => !monthEntries.some((e) => e.tag === "Loan" && e.description?.includes(l.name)))
        .reduce((total, l) => {
            const isLastInstallment = l.paidInstallments + 1 >= l.termMonths;
            const { interestPortion, principalPortion } = computeInstallment(l.remainingPrincipal, l.annualRate, l.monthlyPayment, isLastInstallment);
            return total + interestPortion + principalPortion;
        }, 0);
}
