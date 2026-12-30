import { useEffect } from 'react';
import { X } from 'lucide-react';
import { Toast, useUiStore } from './store';
import { cn } from './utils';

function ToastItem({ toast }: { toast: Toast }) {
  const dismiss = useUiStore(s => s.dismissToast);
  useEffect(() => {
    const timer = window.setTimeout(() => useUiStore.getState().dismissToast(toast.id), toast.duration ?? 6000);
    return () => window.clearTimeout(timer);
  }, [toast.id, toast.duration]);

  return (
    <div
      className={cn(
        'theme-ink pointer-events-auto flex items-center gap-3 rounded-lg border bg-background py-2.5 pl-4 pr-3 text-sm shadow-menu',
        toast.tone === 'warning' ? 'border-warning/60' : 'border-transparent'
      )}
    >
      <span className="flex-1">{toast.message}</span>
      {toast.actionLabel && toast.onAction && (
        <button
          onClick={() => {
            toast.onAction?.();
            dismiss(toast.id);
          }}
          className="shrink-0 rounded px-2 py-0.5 text-sm font-semibold text-primary hover:bg-primary/10"
        >
          {toast.actionLabel}
        </button>
      )}
      <button onClick={() => dismiss(toast.id)} aria-label="Dismiss" className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted">
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

export default function Toasts() {
  const toasts = useUiStore(s => s.toasts);
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none absolute bottom-10 left-1/2 z-40 flex w-full max-w-sm -translate-x-1/2 flex-col gap-2 px-4"
    >
      {toasts.map(t => (
        <ToastItem key={t.id} toast={t} />
      ))}
    </div>
  );
}
