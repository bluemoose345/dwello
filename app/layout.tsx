import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@/styles/styles.css";
import { APP_NAME } from "@/server/config/brand";

export const metadata: Metadata = {
  title: { default: APP_NAME, template: `%s | ${APP_NAME}` },
  description: `${APP_NAME}: property care, simplified.`,
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#09243d",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-scroll-behavior="smooth">
      <body>{children}</body>
    </html>
  );
}
