import { HoldBrandLoader } from "@/components/ui/BrandLoader";

/** Shown inside the app shell while the next screen loads: the centred logo loader (TopLoader draws it). */
export default function Loading() {
  return <HoldBrandLoader label="Loading…" />;
}
