import { ReactNode, useEffect, useId, useRef, useState } from 'react';
import { cn } from './utils';

export const inputClass =
  'w-full rounded-md border border-input bg-card px-2.5 py-1.5 text-sm text-foreground transition-colors placeholder:text-muted-foreground hover:border-muted-foreground focus:border-foreground focus:outline-none focus:ring-1 focus:ring-foreground';

export const splitLines = (v: string) => v.split('\n').map(s => s.trim()).filter(Boolean);

interface TextFieldProps {
  label: string;
  value: string;
  onCommit: (value: string) => void;
  hint?: ReactNode;
  placeholder?: string;
  multiline?: boolean;
  rows?: number;
  type?: 'text' | 'url' | 'date';
  required?: boolean;
}

/**
 * Edits a draft and saves on blur, Enter (single line) or when the panel moves to
 * another topic, so each edit is one undo step rather than one per keystroke.
 */
export function TextField({ label, value, onCommit, hint, placeholder, multiline, rows = 3, type = 'text', required }: TextFieldProps) {
  const id = useId();
  const hintId = useId();
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);
  const skipCommit = useRef(false);
  const latest = useRef({ draft, value, onCommit, required });
  useEffect(() => {
    latest.current = { draft, value, onCommit, required };
  });

  // Pick up outside changes (undo, the map, imports) unless the person is typing here.
  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);

  // Save a pending edit if the panel switches topic or closes mid-edit.
  useEffect(
    () => () => {
      const l = latest.current;
      if (l.draft !== l.value && !(l.required && !l.draft.trim())) l.onCommit(l.draft);
    },
    []
  );

  const commit = () => {
    focused.current = false;
    if (skipCommit.current) {
      skipCommit.current = false;
      return;
    }
    if (required && !draft.trim()) {
      setDraft(value);
      return;
    }
    if (draft !== value) onCommit(draft);
  };

  const shared = {
    id,
    value: draft,
    placeholder,
    'aria-describedby': hint ? hintId : undefined,
    onFocus: () => {
      focused.current = true;
    },
    onBlur: commit,
    className: inputClass,
  };

  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-muted-foreground">
        {label}
      </label>
      {multiline ? (
        <textarea {...shared} rows={rows} onChange={e => setDraft(e.target.value)} className={cn(inputClass, 'resize-y')} />
      ) : (
        <input
          {...shared}
          type={type}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') {
              e.stopPropagation();
              skipCommit.current = true;
              setDraft(value);
              e.currentTarget.blur();
            }
          }}
        />
      )}
      {hint && (
        <p id={hintId} className="mt-1 text-xs leading-snug text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

export function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <select id={id} value={value} onChange={e => onChange(e.target.value as T)} className={inputClass}>
        {options.map(([v, text]) => (
          <option key={v} value={v} className="bg-card text-foreground">
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}

