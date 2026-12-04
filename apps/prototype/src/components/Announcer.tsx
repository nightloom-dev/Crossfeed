/**
 * What a screen reader is told that no element on the page says by itself: a banner that
 * appears while the page is open, "Copied", the answer to "what if" once the value stops
 * changing. The two regions exist from the first render: a region added together with its
 * text is often not read.
 */
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";

export type Politeness = "polite" | "assertive";

interface Announcer {
  announce(message: string, politeness?: Politeness): void;
  readonly messages: Readonly<Record<Politeness, string>>;
}

const AnnouncerContext = createContext<Announcer | null>(null);

export function AnnouncerProvider({ children }: { readonly children: ReactNode }) {
  const [messages, setMessages] = useState<Record<Politeness, string>>({
    polite: "",
    assertive: "",
  });
  const announce = useCallback((message: string, politeness: Politeness = "polite") => {
    // Emptied first, so that the same words twice in a row are read twice.
    setMessages((current) => ({ ...current, [politeness]: "" }));
    window.setTimeout(() => setMessages((current) => ({ ...current, [politeness]: message })), 60);
  }, []);
  const value = useMemo(() => ({ announce, messages }), [announce, messages]);
  return <AnnouncerContext.Provider value={value}>{children}</AnnouncerContext.Provider>;
}

function useAnnouncer(): Announcer {
  const value = useContext(AnnouncerContext);
  if (value === null) {
    throw new Error("useAnnounce outside AnnouncerProvider");
  }
  return value;
}

/** Says `message` to a screen reader: politely, or at once for what can't wait. */
export function useAnnounce(): Announcer["announce"] {
  return useAnnouncer().announce;
}

/** The regions that carry the announcements; the page renders them once. */
export function LiveRegions() {
  const { messages } = useAnnouncer();
  return (
    <>
      <div className="visually-hidden" aria-live="polite" aria-atomic="true">
        {messages.polite}
      </div>
      <div className="visually-hidden" aria-live="assertive" aria-atomic="true">
        {messages.assertive}
      </div>
    </>
  );
}
