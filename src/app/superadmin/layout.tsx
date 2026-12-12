import type { ReactNode } from "react";
import type { Metadata } from "next";
import ConsoleFrame from "./_components/Shell";
import "./console.css";

export const metadata: Metadata = {
  title: { template: "%s · NEXORA Console", default: "NEXORA Console" },
  robots: { index: false, follow: false },
};

export default function SuperAdminLayout({ children }: { children: ReactNode }) {
  return <ConsoleFrame>{children}</ConsoleFrame>;
}
