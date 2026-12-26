"use client";

import { useMemo } from "react";
import Modal from "@/components/ui/Modal";
import { StaffloomMark } from "@/components/ui/StaffloomLogo";
import { IconCheck } from "@/components/icons";
import {
  HEADER_THEMES,
  HEADER_THEME_BY_ID,
  seasonalTheme,
  type EffectIntensity,
  type HeaderThemeChoice,
  type HeaderThemeId,
  type HeaderThemePrefs,
} from "@/lib/shell/headerThemes";
import HeaderEffects from "./HeaderEffects";

const INTENSITIES: { id: EffectIntensity; label: string }[] = [
  { id: "subtle", label: "Subtle" },
  { id: "balanced", label: "Balanced" },
  { id: "lively", label: "Lively" },
];

/** Choosing applies at once (it's only how the header looks), so the dialog just closes. */
export default function HeaderThemePicker({
  prefs,
  onChange,
  onClose,
}: {
  prefs: HeaderThemePrefs;
  onChange: (patch: Partial<HeaderThemePrefs>) => void;
  onClose: () => void;
}) {
  const season = useMemo(() => seasonalTheme(new Date()), []);
  const options: { id: HeaderThemeChoice; name: string; description: string; preview: HeaderThemeId }[] = [
    {
      id: "auto",
      name: "Auto (by season)",
      description: `Changes with the season · now ${HEADER_THEME_BY_ID.get(season)?.name}`,
      preview: season,
    },
    ...HEADER_THEMES.map((t) => ({ id: t.id, name: t.name, description: t.description, preview: t.id })),
  ];

  return (
    <Modal
      title="Header theme"
      subtitle="Give the top bar a seasonal look. Only you see it, on this browser."
      width="52rem"
      saveKey={false}
      onClose={onClose}
      footer={
        <button type="button" className="button buttonPrimary" onClick={onClose}>
          Done
        </button>
      }
    >
      <div className="hthGrid" role="radiogroup" aria-label="Header theme">
        {options.map((o) => {
          const selected = prefs.theme === o.id;
          return (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={selected}
              className="hthCard"
              data-selected={selected}
              onClick={() => onChange({ theme: o.id })}
            >
              <span className="hthPreview hdrThemed" data-hdr-theme={o.preview}>
                <HeaderEffects theme={o.preview} intensity={prefs.intensity} motion={prefs.motion} />
                <span className="hthMock">
                  <StaffloomMark className="hthMockMark" />
                  <span className="hthMockSearch" />
                  <span className="hthMockBtn" />
                  <span className="hthMockAvatar" />
                </span>
              </span>
              <span className="hthText">
                <strong>{o.name}</strong>
                <small>{o.description}</small>
              </span>
              {selected && (
                <span className="hthCheck">
                  <IconCheck />
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="hthOptions">
        <div className="hthOption">
          <span className="hthOptionLabel">Effect amount</span>
          <div className="segmented" role="radiogroup" aria-label="Effect amount">
            {INTENSITIES.map((i) => (
              <button
                key={i.id}
                type="button"
                role="radio"
                aria-checked={prefs.intensity === i.id}
                data-selected={prefs.intensity === i.id}
                onClick={() => onChange({ intensity: i.id })}
              >
                {i.label}
              </button>
            ))}
          </div>
        </div>
        <label className="hthOption hthToggle">
          <input type="checkbox" checked={prefs.motion} onChange={(e) => onChange({ motion: e.target.checked })} />
          <span>
            <span className="hthOptionLabel">Animate</span>
            <small>Off keeps the look without movement. Animation also stops when your device asks for reduced motion.</small>
          </span>
        </label>
      </div>
    </Modal>
  );
}
