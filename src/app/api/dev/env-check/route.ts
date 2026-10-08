import { NextResponse } from "next/server";

// Safety: only works in non-production OR with a secret header
// Never exposes actual values — only checks presence and basic validity
export async function GET(req: Request) {
  const authHeader = req.headers.get("x-check-secret");
  const isProduction = process.env.NODE_ENV === "production";

  if (isProduction && authHeader !== process.env.JWT_SECRET?.slice(0, 8)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const checks = {
    database: {
      DATABASE_URL: check(process.env.DATABASE_URL, 20),
    },
    auth: {
      JWT_SECRET: check(process.env.JWT_SECRET, 10),
      BANKING_ENCRYPTION_KEY: check(process.env.BANKING_ENCRYPTION_KEY, 10),
      PAYMENT_LINK_SECRET: check(process.env.PAYMENT_LINK_SECRET, 10),
    },
    razorpay: {
      RAZORPAY_KEY_ID: check(process.env.RAZORPAY_KEY_ID, 5, "rzp_"),
      RAZORPAY_KEY_SECRET: check(process.env.RAZORPAY_KEY_SECRET, 10),
      RAZORPAY_WEBHOOK_SECRET: check(process.env.RAZORPAY_WEBHOOK_SECRET, 5),
      NEXT_PUBLIC_RAZORPAY_KEY_ID: check(process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID, 5, "rzp_"),
    },
    push: {
      NEXT_PUBLIC_VAPID_PUBLIC_KEY: check(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY, 20),
      VAPID_PRIVATE_KEY: check(process.env.VAPID_PRIVATE_KEY, 20),
      VAPID_SUBJECT: check(process.env.VAPID_SUBJECT, 5, "mailto:"),
    },
    supabase: {
      NEXT_PUBLIC_SUPABASE_URL: check(process.env.NEXT_PUBLIC_SUPABASE_URL, 10, "https://"),
      NEXT_PUBLIC_SUPABASE_ANON_KEY: check(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, 20),
    },
    google: {
      GOOGLE_CLIENT_ID: check(process.env.GOOGLE_CLIENT_ID, 10),
      GOOGLE_CLIENT_SECRET: check(process.env.GOOGLE_CLIENT_SECRET, 5),
      GOOGLE_REDIRECT_URI: check(process.env.GOOGLE_REDIRECT_URI, 10, "https://"),
    },
    smtp: {
      SMTP_HOST: check(process.env.SMTP_HOST, 3),
      SMTP_PORT: check(process.env.SMTP_PORT, 1),
      SMTP_USER: check(process.env.SMTP_USER, 3),
      SMTP_PASS: check(process.env.SMTP_PASS, 3),
    },
    optional: {
      AZURE_FACE_KEY: check(process.env.AZURE_FACE_KEY, 5),
      REDIS_URL: check(process.env.REDIS_URL, 5),
      CRON_SECRET: check(process.env.CRON_SECRET, 5),
    },
  };

  const allCritical = [
    ...Object.values(checks.database),
    ...Object.values(checks.auth),
    ...Object.values(checks.razorpay),
    ...Object.values(checks.push),
    ...Object.values(checks.supabase),
  ].every((v) => v.ok);

  return NextResponse.json({
    environment: process.env.NODE_ENV,
    allCriticalOk: allCritical,
    checks,
  });
}

function check(value: string | undefined, minLength: number, expectedPrefix?: string) {
  if (!value) return { ok: false, reason: "MISSING" };
  if (value.includes("PLACEHOLDER") || value.includes("your_")) return { ok: false, reason: "PLACEHOLDER_VALUE" };
  if (value.length < minLength) return { ok: false, reason: `TOO_SHORT (${value.length} < ${minLength})` };
  if (expectedPrefix && !value.startsWith(expectedPrefix)) return { ok: false, reason: `WRONG_PREFIX (expected ${expectedPrefix})` };
  return { ok: true, length: value.length };
}
