import { initializeApp, getApps } from "firebase/app";
import {
    getAuth,
    GoogleAuthProvider,
    signInWithPopup,
    signInWithRedirect,
    getRedirectResult,
    signOut as firebaseSignOut,
    type User,
} from "firebase/auth";

const firebaseConfig = {
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
    projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
    storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
    appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
const auth = getAuth(app);

const googleProvider = new GoogleAuthProvider();

/**
 * 整頁跳轉專用的 Auth 實例：authDomain 設為本站網域（/__/auth 由 next.config.ts 代理到 firebaseapp.com）。
 * authDomain 若與本站不同網域，瀏覽器分區儲存會讓 getRedirectResult() 拿不到結果，登入後又回到登入頁。
 * 彈窗登入沿用預設實例，不受影響。
 */
function getRedirectAuth() {
    const name = "redirect-auth";
    const existing = getApps().find((a) => a.name === name);
    const redirectApp =
        existing ?? initializeApp({ ...firebaseConfig, authDomain: window.location.host }, name);
    return getAuth(redirectApp);
}

// 彈窗被擋或環境不支援彈窗時，改走整頁跳轉登入
const POPUP_FALLBACK_CODES = new Set([
    "auth/popup-blocked",
    "auth/operation-not-supported-in-this-environment",
    "auth/web-storage-unsupported",
]);

/**
 * Google 登入：優先彈窗，被擋時改整頁跳轉。
 *
 * @returns 登入成功的使用者；改走跳轉時回傳 null（頁面即將離開，回來後由
 *   `completeRedirectSignIn()` 接手建立 Session）。
 */
export async function signInWithGoogle(): Promise<User | null> {
    try {
        const result = await signInWithPopup(auth, googleProvider);
        return await createSession(result.user);
    } catch (err: unknown) {
        const code = (err as { code?: string }).code;
        if (code && POPUP_FALLBACK_CODES.has(code)) {
            await signInWithRedirect(getRedirectAuth(), googleProvider);
            return null;
        }
        throw err;
    }
}

/**
 * 跳轉登入回到本頁後呼叫：取回登入結果並建立 Session。
 *
 * @returns 登入成功的使用者；非跳轉回來的一般載入回傳 null。
 */
export async function completeRedirectSignIn(): Promise<User | null> {
    const result = await getRedirectResult(getRedirectAuth());
    if (!result) return null;
    return createSession(result.user);
}

async function createSession(user: User): Promise<User> {
    const idToken = await user.getIdToken();

    // 設定 Server-side Session Cookie
    const res = await fetch("/api/auth/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken }),
    });

    // Session 建立失敗時清除 Firebase 端登入狀態，避免「已登入但無 cookie」導致被踢回登入頁
    if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        await firebaseSignOut(auth);
        throw new Error(data.error || "建立登入工作階段失敗");
    }

    return user;
}

export async function signOut() {
    await fetch("/api/auth/session", { method: "DELETE" });
    await Promise.all([firebaseSignOut(auth), firebaseSignOut(getRedirectAuth())]);
}

export { auth };
