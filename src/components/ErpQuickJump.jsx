import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../i18n";

// قفز سريع بين الشاشات (ERP Pro): بحث بالاسم + Enter للانتقال، واختصار Ctrl/⌘ + K أو "/".
// بيشتغل على navItems اللي وصلت له بس — يعني نفس فلترة الصلاحيات وfeature_flags بتاعة القائمة الجانبية.
export function ErpQuickJump({ navItems, lang, onGo }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef(null);

  const results = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return navItems
      .map((n) => ({
        id: n.id,
        icon: n.icon,
        title: t("nav", n.id, lang),
        group: t("group", n.group, lang),
      }))
      .filter(
        (r) => !needle || r.title.toLowerCase().includes(needle) || r.group.toLowerCase().includes(needle)
      )
      .slice(0, 8);
  }, [q, navItems, lang]);

  useEffect(() => {
    const onKey = (e) => {
      const el = e.target;
      const typing =
        el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
      } else if (e.key === "/" && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const go = (id) => {
    onGo(id);
    setQ("");
    setOpen(false);
    inputRef.current?.blur();
  };

  const onInputKey = (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (results[active]) go(results[active].id);
    } else if (e.key === "Escape") {
      setOpen(false);
      inputRef.current?.blur();
    }
  };

  return (
    <div className="erp-jump">
      <span className="erp-jump-icon" aria-hidden="true">
        🔍
      </span>
      <input
        ref={inputRef}
        className="erp-jump-input"
        type="search"
        value={q}
        placeholder="انتقال سريع لأي شاشة…"
        aria-label="انتقال سريع لأي شاشة"
        autoComplete="off"
        onChange={(e) => {
          setQ(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onInputKey}
      />
      <kbd className="erp-jump-kbd" aria-hidden="true">
        Ctrl K
      </kbd>
      {open && results.length > 0 && (
        <div className="erp-jump-list" role="listbox">
          {results.map((r, i) => (
            <div
              key={r.id}
              role="option"
              aria-selected={i === active}
              className={`erp-jump-item${i === active ? " active" : ""}`}
              onMouseDown={(e) => {
                e.preventDefault();
                go(r.id);
              }}
              onMouseEnter={() => setActive(i)}
            >
              <span className="erp-jump-item-icon">{r.icon}</span>
              <span className="erp-jump-item-title">{r.title}</span>
              <span className="erp-jump-item-group">{r.group}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
