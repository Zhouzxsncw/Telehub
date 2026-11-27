import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "TeleHub · 云具身平台",
  description: "遥操、任务与评测控制台",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
