import { NextResponse } from "next/server";
import { db } from "@/lib/firebase/admin";
import type { Loan } from "@/models/schema";
import { lineService } from "@/services/line.service";
import { getTagEmoji } from "@/utils/tagEmoji";
import { getAllLineUserIds } from "@/lib/userRegistry";
import { myExpenseTWD } from "@/utils/currency";
import { calculateMonthlyForecast } from "@/utils/forecast";
import { sumUnrecordedLoanPayments } from "@/utils/loan";
import { DEFAULT_TRACKED_KEYWORD, matchesKeyword } from "@/utils/keywordMatch";

/**
 * 主題（預設「約會」）本月累計花費區塊，每月 1 日自然歸零重算。
 * 本月無命中紀錄時回傳空陣列，摘要不顯示此區塊。
 * @param monthEntries - 本月 1 日至今日的記帳（沿用摘要已查好的資料，不另讀 Firestore）
 */
function buildTrackedKeywordLines(monthEntries: FirebaseFirestore.DocumentData[], today: string): string[] {
    const hits = monthEntries.filter((e) => e.tag !== "Income" && matchesKeyword(e, DEFAULT_TRACKED_KEYWORD));
    if (hits.length === 0) return [];

    const sum = (list: typeof hits) => Math.round(list.reduce((s, e) => s + myExpenseTWD(e), 0));
    const todayHits = hits.filter((e) => e.date === today);

    return [
        "",
        `💕 本月${DEFAULT_TRACKED_KEYWORD}累計: $${sum(hits).toLocaleString()}（${hits.length} 筆）`,
        ...(todayHits.length > 0 ? [`今日${DEFAULT_TRACKED_KEYWORD}: $${sum(todayHits).toLocaleString()}`] : []),
    ];
}

/**
 * 本月尚未入帳的貸款月付總額。查詢失敗時記錄錯誤並回傳 0，不影響整份摘要推播。
 */
async function getUnrecordedLoanTotal(userId: string, monthEntries: FirebaseFirestore.DocumentData[], today: string): Promise<number> {
    try {
        const snap = await db.collection("loans").where("userId", "==", userId).where("status", "==", "active").get();
        const loans = snap.docs.map((d) => d.data() as Loan);
        return sumUnrecordedLoanPayments(loans, monthEntries, today.slice(0, 7));
    } catch (err) {
        console.error(`[daily-summary] loan query failed for user ${userId}:`, err);
        return 0;
    }
}

/**
 * 每日消費摘要推播
 * Vercel Cron: 0 13 * * * (UTC) → 21:00 UTC+8
 */
export async function GET(req: Request) {
    // 驗證 Cron 密鑰
    const authHeader = req.headers.get("authorization");
    if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const userIds = getAllLineUserIds();
    if (userIds.length === 0) {
        return NextResponse.json({ error: "LINE_USER_IDS not set" }, { status: 500 });
    }

    const today = new Date().toISOString().slice(0, 10);
    const now = new Date();
    const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;

    const results: Array<{ userId: string; todayTotal: number; monthTotal: number }> = [];

    for (const userId of userIds) {
        try {
            // 今日消費
            const todaySnap = await db
                .collection("accounting")
                .where("userId", "==", userId)
                .where("date", "==", today)
                .get();

            // 今日數據
            const todayEntries = todaySnap.docs.map((d) => d.data());
            const todayIncome = todayEntries.filter(e => e.tag === "Income").reduce((s, e) => s + myExpenseTWD(e), 0);
            const todayExpense = todayEntries.filter(e => e.tag !== "Income").reduce((s, e) => s + myExpenseTWD(e), 0);
            const todayBalance = todayIncome - todayExpense;

            // 本月數據
            const monthSnap = await db
                .collection("accounting")
                .where("userId", "==", userId)
                .where("date", ">=", monthStart)
                .where("date", "<=", today)
                .get();

            const monthEntries = monthSnap.docs.map(d => d.data());
            const monthIncome = monthEntries.filter(e => e.tag === "Income").reduce((s, e) => s + myExpenseTWD(e), 0);
            const monthExpense = monthEntries.filter(e => e.tag !== "Income").reduce((s, e) => s + myExpenseTWD(e), 0);
            const monthBalance = monthIncome - monthExpense;

            // 記錄當日預測快照（供月底跟實際結果比對、校準未來預測）
            try {
                const monthYear = today.slice(0, 7);
                const [recurringSnap, calibrationDoc] = await Promise.all([
                    db.collection("recurring_expenses").where("userId", "==", userId).where("isActive", "==", true).get(),
                    db.collection("forecast_calibration").doc(userId).get(),
                ]);
                const recurring = recurringSnap.docs.map(d => d.data() as { amount: number; tag?: string; frequency: "daily" | "weekly" | "monthly" | "yearly"; dayOfMonth?: number; dayOfWeek?: number; monthOfYear?: number; isActive?: boolean });
                const biasMultiplier = (calibrationDoc.data()?.biasMultiplier as number | undefined) ?? 1;
                const forecast = calculateMonthlyForecast(monthEntries, recurring, monthYear, today, biasMultiplier);
                if (forecast) {
                    await db.collection("forecast_snapshots").doc(`${userId}_${today}`).set({
                        userId,
                        monthYear,
                        date: today,
                        daysElapsed: forecast.daysElapsed,
                        daysInMonth: forecast.daysInMonth,
                        variableSoFar: forecast.variableSoFar,
                        variableProjectionRemaining: forecast.variableProjectionRemaining,
                        upcomingRecurring: forecast.upcomingRecurring,
                        projectedExpense: forecast.projectedExpense,
                        biasMultiplierUsed: forecast.biasMultiplierUsed,
                        createdAt: new Date().toISOString(),
                    });
                }
            } catch (snapshotErr) {
                console.error(`[daily-summary] forecast snapshot failed for user ${userId}:`, snapshotErr);
            }

            // 標籤統計
            const tagMap = new Map<string, number>();
            todayEntries.forEach((e) => {
                const tag = (e.tag as string) || "Other";
                tagMap.set(tag, (tagMap.get(tag) || 0) + myExpenseTWD(e));
            });

            const tagLines = Array.from(tagMap.entries())
                .sort((a, b) => b[1] - a[1])
                .map(([tag, amt]) => `${getTagEmoji(tag)} ${tag}: $${amt.toLocaleString()}`);

            // 本月各分類累計（排除 Income），每月 1 日自然歸零重算
            const monthTagMap = new Map<string, number>();
            monthEntries.filter((e) => e.tag !== "Income").forEach((e) => {
                const tag = (e.tag as string) || "Other";
                monthTagMap.set(tag, (monthTagMap.get(tag) || 0) + myExpenseTWD(e));
            });
            // 貸款固定列出：尚未入帳的月付只提示金額，不計入支出，避免與 Dashboard 對不上或入帳後重複計算
            const unrecordedLoan = await getUnrecordedLoanTotal(userId, monthEntries, today);
            const unrecordedLoanLines = unrecordedLoan > 0
                ? [`${getTagEmoji("Loan")} Loan: $${unrecordedLoan.toLocaleString()}（尚未入帳，未計入支出）`]
                : [];
            const monthTagLines = monthTagMap.size === 0 && unrecordedLoanLines.length === 0 ? [] : [
                "",
                "🗂️ 本月各分類累計",
                ...Array.from(monthTagMap.entries())
                    .sort((a, b) => b[1] - a[1])
                    .map(([tag, amt]) => {
                        const pct = monthExpense > 0 ? Math.round((amt / monthExpense) * 100) : 0;
                        return `${getTagEmoji(tag)} ${tag}: $${Math.round(amt).toLocaleString()}（${pct}%）`;
                    }),
                ...unrecordedLoanLines,
            ];

            const trackedLines = buildTrackedKeywordLines(monthEntries, today);

            if (todayEntries.length === 0) {
                await lineService.pushText(userId, [
                    "📊 今日消費摘要",
                    "━━━━━━━━━━━━",
                    "🎉 今天零收支記錄！",
                    "",
                    `📅 本月結餘: $${monthBalance.toLocaleString()}`,
                    `📈 收入: $${monthIncome.toLocaleString()}`,
                    `📉 支出: $${monthExpense.toLocaleString()}`,
                    ...monthTagLines,
                    ...trackedLines,
                ].join("\n"));
            } else {
                await lineService.pushText(userId, [
                    "📊 今日消費摘要",
                    "━━━━━━━━━━━━",
                    `💰 今日筆數: ${todayEntries.length} 筆`,
                    `⚖️ 當日結餘: $${todayBalance.toLocaleString()}`,
                    ...tagLines,
                    "",
                    `📅 本月結餘: $${monthBalance.toLocaleString()}`,
                    `📈 收入: $${monthIncome.toLocaleString()}`,
                    `📉 支出: $${monthExpense.toLocaleString()}`,
                    ...monthTagLines,
                    ...trackedLines,
                ].join("\n"));
            }

            results.push({ userId, todayTotal: todayBalance, monthTotal: monthBalance });
        } catch (err) {
            console.error(`[daily-summary] Error for user ${userId}:`, err);
        }
    }

    return NextResponse.json({ status: "ok", results });
}
