import { AuthProvider } from "./AuthProvider";
import AppShell from "./AppShell";
import { ShortcutProvider } from "@/lib/shortcuts/ShortcutProvider";
import ShortcutHelp from "@/components/shortcuts/ShortcutHelp";
import ShortcutToast from "@/components/shortcuts/ShortcutToast";
import { ToastProvider } from "@/components/ui/Toast";
import { TourProvider } from "@/lib/tour/TourProvider";
import TopLoader from "@/components/ui/TopLoader";

export default function AppGroupLayout({ children }: { children: React.ReactNode }) {
  return (
    <AuthProvider>
      <TopLoader />
      {/* Shortcuts wrap the shell so the top bar's help button and every
          screen inside share one key handler and one Escape stack. */}
      <ShortcutProvider>
        <ToastProvider>
          {/* Tours sit inside auth (who may open which screen) and shortcuts (Esc). */}
          <TourProvider>
            <AppShell>{children}</AppShell>
          </TourProvider>
          <ShortcutHelp />
          <ShortcutToast />
        </ToastProvider>
      </ShortcutProvider>
    </AuthProvider>
  );
}
