import { useEffect, useRef, useState, type ReactNode } from "react";

type Tone = "amber" | "red" | "blue" | "gray";

// `changed` loads the icon again when a patch swaps it.
export function AppIcon({ path, name, size, changed }: { path: string; name: string; size: number; changed?: number }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span className="icon fallback" title={name} style={{ width: size, height: size, fontSize: size * 0.4 }}>
        <span>{size >= 24 && name[0]}</span>
      </span>
    );
  }
  return <img className="icon" src={`/api/icon?path=${encodeURIComponent(path)}${changed ? `&changed=${changed}` : ""}`} width={size} height={size} alt="" title={name} onError={() => setFailed(true)} />;
}

export function Callout({ tone, icon, title, action, children }: { tone: Tone; icon: IconName; title: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <div className={`callout ${tone}`}>
      <Icon name={icon} />
      <div className="callout-text">
        <strong>{title}</strong>
        {children && <p>{children}</p>}
      </div>
      {action}
    </div>
  );
}

export function Problem({ tone, text }: { tone: Tone; text: string }) {
  return (
    <p className={`problem ${tone}`}>
      <Icon name="alert" />
      {text}
    </p>
  );
}

// A button that opens a menu below it, closed by a choice, a click elsewhere or Escape.
export function Menu({ label, className, trigger, children }: { label: string; className: string; trigger: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => ref.current?.contains(e.target as Node) || setOpen(false);
    const escape = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  return (
    <div className="menu-anchor" ref={ref}>
      <button className={className} aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {trigger}
      </button>
      {open && (
        <div className="menu" role="menu" onClick={() => setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ onSelect, checked, danger, children }: { onSelect(): void; checked?: boolean; danger?: boolean; children: ReactNode }) {
  return (
    <button className={danger ? "menu-item danger" : "menu-item"} role={checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={checked} onClick={onSelect}>
      {checked !== undefined && <span className="check">{checked && <Icon name="check" />}</span>}
      {children}
    </button>
  );
}

const icons = {
  alert: (
    <>
      <path d="M10.3 3.9 2.4 17.6A2 2 0 0 0 4.1 20.6h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9.5v4" />
      <path d="M12 17h.01" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11" />
      <path d="m7 10.5 5 5 5-5" />
      <path d="M5 20h14" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 12a8 8 0 1 1-2.3-5.7L20 8.5" />
      <path d="M20 3.5v5h-5" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7.5a4 4 0 0 1 8 0V11" />
    </>
  ),
  terminal: (
    <>
      <path d="m5 7.5 4.5 4.5L5 16.5" />
      <path d="M12.5 17H19" />
    </>
  ),
  plus: (
    <>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </>
  ),
  more: (
    <>
      <circle cx="5.5" cy="12" r="1.25" fill="currentColor" />
      <circle cx="12" cy="12" r="1.25" fill="currentColor" />
      <circle cx="18.5" cy="12" r="1.25" fill="currentColor" />
    </>
  ),
  arrow: (
    <>
      <path d="M5 12h14" />
      <path d="m13 6 6 6-6 6" />
    </>
  ),
  check: <path d="M19.5 6.5 9 17l-4.5-4.5" />,
  chevron: <path d="m9.5 6 6 6-6 6" />,
  chevronDown: <path d="m6.5 9.5 5.5 5.5 5.5-5.5" />,
};
type IconName = keyof typeof icons;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {icons[name]}
    </svg>
  );
}

// A row of even stitches along a wave.
export function Mark() {
  return (
    <svg className="mark" viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="8" />
      <path d="M7 20c3.5-7 6.5-7 9-2.5s5.5 4.5 9-2.5" pathLength={26} />
    </svg>
  );
}
