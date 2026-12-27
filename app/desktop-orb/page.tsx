import { Suspense } from "react";
import { DesktopOrbApp } from "@/components/DesktopOrbApp";
import { I18nProvider } from "@/hooks/useI18n";

export default function DesktopOrbPage() {
  return (
    <Suspense>
      <I18nProvider>
        <DesktopOrbApp />
      </I18nProvider>
    </Suspense>
  );
}
