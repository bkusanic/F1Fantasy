import type { Metadata } from "next";
// Fontovi su dio projekta (npm @fontsource), ne ovise o Google Fonts servisu
import "@fontsource/exo-2/600.css";
import "@fontsource/exo-2/800.css";
import "@fontsource/exo-2/900.css";
import "@fontsource/exo-2/700-italic.css";
import "@fontsource/exo-2/900-italic.css";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "F1 Fantasy Predictor",
  description: "AI asistent za optimizaciju F1 Fantasy tima",
};

// Verzija iz Vercel builda: poruka zadnjeg commita + kratki SHA + datum builda
const APP_VERSION = process.env.APP_VERSION || "lokalno";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="hr">
      <body>
        {children}
        <footer className="app-version">{APP_VERSION}</footer>
      </body>
    </html>
  );
}
