import { KeyboardEvent, ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';
import { cn } from './utils';

export type MenuEntry =
  | {
      type?: 'item';
      label: string;
      onSelect: () => void;
      disabled?: boolean;
      danger?: boolean;
      hint?: string;
      /** Renders as a checkbox item and keeps the menu open. */
      checked?: boolean;
    }
  | { type: 'separator' }
  | { type: 'heading'; label: string };

interface MenuProps {
  label: string;
  items: MenuEntry[];
  icon?: ReactNode;
  showLabel?: boolean;
  align?: 'start' | 'end';
  buttonClassName?: string;
  badge?: ReactNode;
  disabled?: boolean;
}

/**
 * Dropdown menu rendered on <body> with fixed positioning, so scroll areas and
 * the card's overflow never clip it. Arrow keys move, Escape closes.
 */
export default function Menu({ label, items, icon, showLabel = true, align = 'end', buttonClassName, badge, disabled }: MenuProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const close = (refocus = true) => {
    setOpen(false);
    setPos(null);
    if (refocus) triggerRef.current?.focus();
  };

  useLayoutEffect(() => {
    if (!open || !triggerRef.current || !menuRef.current) return;
    const r = triggerRef.current.getBoundingClientRect();
    const h = menuRef.current.offsetHeight;
    const w = menuRef.current.offsetWidth;
    const below = window.innerHeight - r.bottom;
    const top = below < h + 8 && r.top > below ? r.top - h - 4 : r.bottom + 4;
    const rawLeft = align === 'end' ? r.right - w : r.left;
    setPos({ top: Math.max(8, top), left: Math.max(8, Math.min(rawLeft, window.innerWidth - w - 8)) });
  }, [open, align]);

  useEffect(() => {
    if (!pos) return;
    menuRef.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([disabled])')?.focus();
  }, [pos]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !triggerRef.current?.contains(t)) close(false);
    };
    const onScrollOrResize = (e: Event) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return;
      close(false);
    };
    document.addEventListener('pointerdown', onPointer);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open]);

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const entries = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])') ?? []);
    const i = entries.indexOf(document.activeElement as HTMLElement);
    const go = (j: number) => entries[(j + entries.length) % entries.length]?.focus();
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(entries.length - 1);
    else if (e.key === 'Escape') close();
    else if (e.key === 'Tab') close(false);
    else return;
    if (e.key !== 'Tab') e.preventDefault();
    e.stopPropagation();
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={showLabel ? undefined : label}
        title={showLabel ? undefined : label}
        onClick={e => {
          e.stopPropagation();
          if (open) close(false);
          else setOpen(true);
        }}
        onKeyDown={e => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(true);
          }
        }}
        className={buttonClassName}
      >
        {icon}
        {showLabel && <span>{label}</span>}
        {badge}
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            aria-label={label}
            onKeyDown={onMenuKey}
            onClick={e => e.stopPropagation()}
            style={{ position: 'fixed', top: pos?.top ?? 0, left: pos?.left ?? 0, visibility: pos ? 'visible' : 'hidden' }}
            className="z-[60] min-w-[12rem] max-w-[min(20rem,calc(100vw-16px))] rounded-lg bg-card p-1.5 text-sm text-foreground shadow-menu ring-1 ring-foreground/10"
          >
            {items.map((entry, i) => {
              if (entry.type === 'separator') return <div key={i} role="separator" className="my-1 h-px bg-border" />;
              if (entry.type === 'heading')
                return (
                  <div key={i} className="px-2.5 pb-1 pt-2 text-xs font-medium text-accent">
                    {entry.label}
                  </div>
                );
              const isCheck = entry.checked !== undefined;
              return (
                <button
                  key={i}
                  type="button"
                  role={isCheck ? 'menuitemcheckbox' : 'menuitem'}
                  aria-checked={isCheck ? entry.checked : undefined}
                  tabIndex={-1}
                  disabled={entry.disabled}
                  onClick={() => {
                    if (isCheck) {
                      entry.onSelect();
                      return;
                    }
                    close();
                    entry.onSelect();
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left outline-none transition-colors hover:bg-muted focus:bg-muted disabled:opacity-40',
                    entry.danger && 'text-destructive'
                  )}
                >
                  {isCheck && (
                    <span className="flex h-3.5 w-3.5 items-center justify-center rounded-sm border border-muted-foreground">
                      {entry.checked && <Check className="h-3 w-3" aria-hidden="true" />}
                    </span>
                  )}
                  <span className="flex-1">{entry.label}</span>
                  {entry.hint && <kbd className="tabular-nums text-[11px] text-muted-foreground">{entry.hint}</kbd>}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}
