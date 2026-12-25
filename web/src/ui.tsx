import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";

export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const list = matchMedia(query);
    const update = () => setMatches(list.matches);
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return matches;
}

export interface Tab {
  id: string;
  label: string;
  content: ReactNode;
}

/** Tabs with the standard keyboard pattern: arrows move, Tab goes on to the panel. */
export function Tabs({ label, tabs, active, onChange, docked }: { label: string; tabs: Tab[]; active: string; onChange(id: string): void; docked?: boolean }) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = tabs.findIndex((t) => t.id === active);
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const tab = tabs[(next + tabs.length) % tabs.length];
    onChange(tab.id);
    document.getElementById(`tab-${tab.id}`)?.focus();
  };
  const current = tabs.find((t) => t.id === active) ?? tabs[0];
  return (
    <section className="tabs" aria-label={label}>
      <div role="tablist" aria-label={label} className={docked ? "tablist docked" : "tablist"} onKeyDown={onKeyDown}>
        {tabs.map((t) => (
          <button key={t.id} id={`tab-${t.id}`} role="tab" aria-selected={t === current} aria-controls={`panel-${t.id}`} tabIndex={t === current ? 0 : -1} onClick={() => onChange(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${current.id}`} aria-labelledby={`tab-${current.id}`} className="panel" key={current.id}>
        {current.content}
      </div>
    </section>
  );
}

export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div className="empty">
    <p className="empty-title">{title}</p>
    {children && <p>{children}</p>}
  </div>
);

export const runsText = (runs: number) => `${runs} run${runs === 1 ? "" : "s"}`;
