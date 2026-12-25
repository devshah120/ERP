import type { ReactNode } from "react";
import { Outfit, Plus_Jakarta_Sans } from "next/font/google";
import "./login.css";

/** The sign-in screen's own type: Outfit for the greeting, Plus Jakarta Sans for the form. */
const outfit = Outfit({ variable: "--font-outfit", subsets: ["latin"], weight: ["300", "400", "600"] });
const jakarta = Plus_Jakarta_Sans({ variable: "--font-jakarta", subsets: ["latin"], weight: ["400", "500", "600", "700"] });

export default function LoginLayout({ children }: { children: ReactNode }) {
  return (
    <div className={`${outfit.variable} ${jakarta.variable}`} style={{ display: "contents" }}>
      {children}
    </div>
  );
}
