import type { Metadata, Viewport } from "next";
import { site } from "@/config/site";
import { redirect } from "next/navigation";
import { currentAdmin } from "@/lib/session";
import { Inter } from "next/font/google";

const inter = Inter({ subsets: ["latin"], display: "swap", variable: "--font-inter" });

// The sales assistant has its own window, apart from the owner studio: chats fill the whole screen.
export const metadata: Metadata = {
  title: { absolute: `Sales assistant · ${site.brand}` },
  robots: { index: false, follow: false },
  manifest: "/assistant.webmanifest",
  appleWebApp: { capable: true, title: "Assistant", statusBarStyle: "default" },
  icons: { icon: "/assistant/icon-192.png", apple: "/assistant/apple-touch-icon.png" },
};
export const viewport: Viewport = { themeColor: "#ffffff", width: "device-width", initialScale: 1, viewportFit: "cover" };
export const dynamic = "force-dynamic";

export default async function AssistantLayout({ children }: { children: React.ReactNode }) {
  if (!(await currentAdmin())) redirect("/admin/login?next=/assistant");
  return <div id="main" className={`assistant ${inter.variable}`} style={{ fontFamily: "var(--font-inter), -apple-system, \"Segoe UI\", Roboto, sans-serif" }}>{children}</div>;
}
