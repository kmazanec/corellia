/** A list in a form that people add rows to and take rows from. */

import type { ReactNode } from 'react';
import { Button } from 'react-aria-components';

export function Rows({ label, add, onAdd, hint, children }: { label: string; add: string; onAdd: () => void; hint?: ReactNode; children: ReactNode }) {
  return (
    <div role="group" aria-label={label}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="field-label !mb-0">{label}</span>
        <Button className="text-action flex-none" onPress={onAdd}>
          + {add}
        </Button>
      </div>
      {hint ? <p className="field-hint !mt-0">{hint}</p> : null}
      <div className="flex flex-col gap-3">{children}</div>
    </div>
  );
}

export function Row({ name, onRemove, children }: { name: string; onRemove: () => void; children: ReactNode }) {
  return (
    <div className="mt-2 flex flex-col gap-3 border-l-2 border-line-soft pl-3">
      {children}
      <Button className="text-action self-start" onPress={onRemove}>
        Remove this {name}
      </Button>
    </div>
  );
}
