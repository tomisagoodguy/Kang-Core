import type { NextConfig } from "next";

const securityHeaders = [
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-XSS-Protection", value: "1; mode=block" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    {
        key: "Strict-Transport-Security",
        value: "max-age=63072000; includeSubDomains; preload",
    },
    {
        key: "Content-Security-Policy",
        value: [
            "default-src 'self'",
            "script-src 'self' 'unsafe-inline' https://apis.google.com",
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
            "img-src 'self' data: https:",
            "font-src 'self' https://fonts.gstatic.com",
            "connect-src 'self' https://*.googleapis.com https://accounts.google.com https://*.firebaseapp.com",
            "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com https://*.google.com",
            "frame-ancestors 'none'",
        ].join("; "),
    },
];

// Firebase Auth 跳轉登入的 handler/iframe 由本站代理（同網域才不會被瀏覽器分區儲存擋掉登入結果），
// 它們要被本站頁面嵌入，故排除 X-Frame-Options DENY / frame-ancestors 'none'，只套用基本標頭
const FIREBASE_AUTH_DOMAIN = process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || "kang-core.firebaseapp.com";
const authProxyHeaders = securityHeaders.filter(
    (h) => h.key !== "X-Frame-Options" && h.key !== "Content-Security-Policy"
);

const nextConfig: NextConfig = {
    async headers() {
        return [
            {
                source: "/((?!__/auth/).*)",
                headers: securityHeaders,
            },
            {
                source: "/__/auth/:path*",
                headers: authProxyHeaders,
            },
        ];
    },
    async rewrites() {
        return [
            {
                source: "/__/auth/:path*",
                destination: `https://${FIREBASE_AUTH_DOMAIN}/__/auth/:path*`,
            },
        ];
    },
};

export default nextConfig;
