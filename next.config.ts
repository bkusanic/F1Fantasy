import type { NextConfig } from "next";

// Oznaka verzije u podnožju: prvi red poruke zadnjeg commita · kratki SHA · datum builda (Vercel system env)
const msg = (process.env.VERCEL_GIT_COMMIT_MESSAGE ?? "").split("\n")[0].slice(0, 60);
const sha = (process.env.VERCEL_GIT_COMMIT_SHA ?? "").slice(0, 7);
const date = new Date().toLocaleDateString("hr-HR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Zagreb" });

const nextConfig: NextConfig = {
  env: { APP_VERSION: sha ? `${msg} · ${sha} · ${date}` : "" },
};

export default nextConfig;
