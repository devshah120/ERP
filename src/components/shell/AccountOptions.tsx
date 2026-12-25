"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useAuth } from "@/app/(app)/AuthProvider";
import { useShortcuts } from "@/lib/shortcuts/ShortcutProvider";
import { useTour } from "@/lib/tour/TourProvider";
import { IconKeyboard, IconLock, IconSparkle, IconBook, IconImage, IconEdit, IconChevronRight } from "@/components/icons";
import { HEADER_THEME_BY_ID } from "@/lib/shell/headerThemes";
import HeaderThemePicker from "./headerTheme/HeaderThemePicker";
import { useHeaderTheme } from "./headerTheme/useHeaderTheme";

interface ItemProps {
  icon: ReactNode;
  label: string;
  hint?: ReactNode;
  side?: ReactNode;
  href?: string;
  onClick?: () => void;
}

function Item({ icon, label, hint, side, href, onClick }: ItemProps) {
  const body = (
    <>
      <span className="acctIcon">{icon}</span>
      <span className="acctText">
        <strong>{label}</strong>
        {hint && <small>{hint}</small>}
      </span>
      {side ?? <IconChevronRight className="acctChevron" />}
    </>
  );
  return (
    <li>
      {href ? (
        <Link href={href} className="acctItem" onClick={onClick}>
          {body}
        </Link>
      ) : (
        <button type="button" className="acctItem" onClick={onClick}>
          {body}
        </button>
      )}
    </li>
  );
}

/**
 * The signed-in user's own options (shortcuts, tours, header theme, password,
 * signature). Shown on Workspace settings, and in a dialog from the account
 * menu for users who can't open Workspace settings. `onDone` runs before an
 * option leaves the screen (to close that dialog).
 */
export default function AccountOptions({ onDone }: { onDone?: () => void }) {
  const { me } = useAuth();
  const { openHelp } = useShortcuts();
  const { startAppTour, canOpen } = useTour();
  const headerTheme = useHeaderTheme(me?.id);
  const [themeOpen, setThemeOpen] = useState(false);
  if (!me) return null;

  const themeName =
    headerTheme.prefs.theme === "auto"
      ? `Auto · ${HEADER_THEME_BY_ID.get(headerTheme.resolved)?.name}`
      : HEADER_THEME_BY_ID.get(headerTheme.prefs.theme)?.name;

  return (
    <>
      <ul className="acctList">
        <Item
          icon={<IconKeyboard />}
          label="Keyboard shortcuts"
          side={<kbd className="acctKbd">Ctrl /</kbd>}
          onClick={() => {
            onDone?.();
            openHelp();
          }}
        />
        <Item
          icon={<IconSparkle />}
          label="Product tour"
          hint="A quick look around the workspace"
          onClick={() => {
            onDone?.();
            startAppTour();
          }}
        />
        {canOpen("/hr/settings") && <Item icon={<IconBook />} label="Guided flows" hint="Payroll, TDS, gratuity" href="/hr/settings#flows" onClick={onDone} />}
        <Item icon={<IconImage />} label="Header theme" hint={themeName} onClick={() => setThemeOpen(true)} />
        <Item icon={<IconLock />} label="Change password" href="/change-password" onClick={onDone} />
        <Item icon={<IconEdit />} label="My signature" hint="Signs passes you enter or approve" href="/my-signature" onClick={onDone} />
      </ul>
      {themeOpen && <HeaderThemePicker prefs={headerTheme.prefs} onChange={headerTheme.update} onClose={() => setThemeOpen(false)} />}
    </>
  );
}
