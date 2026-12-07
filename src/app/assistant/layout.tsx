import type { Metadata, Viewport } from "next";
import { site } from "@/config/site";
import { redirect } from "next/navigation";
import { currentAdmin } from "@/lib/session";

// The sales assistant has its own window, apart from the owner studio: chats fill the whole screen.
export const metadata: Metadata = {
  title: { absolute: `Sales assistant · ${site.brand}` },
  robots: { index: false, follow: false },
  manifest: "/assistant.webmanifest",
  appleWebApp: { capable: true, title: "Assistant", statusBarStyle: "black-translucent" },
  icons: { icon: "/assistant/icon-192.png", apple: "/assistant/apple-touch-icon.png" },
};
export const viewport: Viewport = { themeColor: "#082625", width: "device-width", initialScale: 1, viewportFit: "cover" };
export const dynamic = "force-dynamic";

export default async function AssistantLayout({ children }: { children: React.ReactNode }) {
  if (!(await currentAdmin())) redirect("/admin/login?next=/assistant");
  return <div id="main" className="assistant">{children}</div>;
}
