import type { ReactNode } from 'react';
import { Input, Label, TextField } from 'react-aria-components';

/** A form control with a line under it saying how to fill it in. */
export function Field({ hint, children }: { hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      {children}
      {hint ? <p className="field-hint">{hint}</p> : null}
    </div>
  );
}

export function LineField({ label, value, onChange, placeholder, autoFocus = false }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; autoFocus?: boolean }) {
  return (
    <TextField value={value} onChange={onChange} autoFocus={autoFocus} className="min-w-0">
      <Label className="field-label">{label}</Label>
      <Input className="field-input" {...(placeholder ? { placeholder } : {})} />
    </TextField>
  );
}
