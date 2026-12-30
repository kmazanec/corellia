/** Form controls: each with its label, and with its hint and its error announced with it. */

import { useId, type ReactNode, type RefObject } from 'react';
import { Button, FieldError, Input, Label, ListBox, ListBoxItem, Popover, Select, SelectValue, Text, TextArea, TextField } from 'react-aria-components';

/** A form control with a line under it saying how to fill it in. */
export function Field({ hint, children }: { hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      {children}
      {hint ? <p className="field-hint">{hint}</p> : null}
    </div>
  );
}

interface TextProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string | undefined;
  autoFocus?: boolean | undefined;
  hint?: ReactNode;
  /** What is wrong with the value, or undefined while it will do. */
  error?: string | undefined;
}

export function LineField({ label, value, onChange, placeholder, autoFocus = false, hint, error, unit }: TextProps & { unit?: string }) {
  const input = <Input className={`field-input ${unit ? '!pl-7' : ''}`} {...(placeholder ? { placeholder } : {})} />;
  return (
    <TextField value={value} onChange={onChange} autoFocus={autoFocus} isInvalid={error !== undefined} validationBehavior="aria" className="min-w-0">
      <Label className="field-label">{label}</Label>
      {unit ? (
        <span className="relative block">
          <span aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-mono text-[13px] text-ink-soft">
            {unit}
          </span>
          {input}
        </span>
      ) : (
        input
      )}
      <Below hint={hint} error={error} />
    </TextField>
  );
}

export function AreaField({ label, value, onChange, placeholder, autoFocus = false, hint, error, rows = 3 }: TextProps & { rows?: number }) {
  return (
    <TextField value={value} onChange={onChange} autoFocus={autoFocus} isInvalid={error !== undefined} validationBehavior="aria" className="min-w-0">
      <Label className="field-label">{label}</Label>
      <TextArea rows={rows} className="field-input" {...(placeholder ? { placeholder } : {})} />
      <Below hint={hint} error={error} />
    </TextField>
  );
}

function Below({ hint, error }: Pick<TextProps, 'hint' | 'error'>) {
  return (
    <>
      <FieldError className="field-error">{error}</FieldError>
      {hint ? (
        <Text slot="description" elementType="p" className="field-hint">
          {hint}
        </Text>
      ) : null}
    </>
  );
}

/**
 * A secret to type or paste. Its value stays in the input itself, for the form to
 * read once and clear, so that it is never part of what the page remembers.
 */
export function SecretField({ label, input, hint }: { label: string; input: RefObject<HTMLInputElement | null>; hint: ReactNode }) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      <input
        id={id}
        ref={input}
        type="password"
        required
        autoFocus
        // The value browsers and password managers take as "do not fill this in".
        autoComplete="new-password"
        data-1p-ignore
        data-lpignore="true"
        spellCheck={false}
        aria-describedby={`${id}-hint`}
        className="field-input"
      />
      <p id={`${id}-hint`} className="field-hint">
        {hint}
      </p>
    </div>
  );
}

/** One choice out of a few, by key. */
export function Picker<K extends string>({ label, value, options, onChange, error }: { label: string; value: K | ''; options: Record<K, string>; onChange: (key: K) => void; error?: string | undefined }) {
  return (
    <Select selectedKey={value || null} onSelectionChange={(key) => onChange(key as K)} isInvalid={error !== undefined} validationBehavior="aria" className="min-w-0">
      <Label className="field-label">{label}</Label>
      <Button className="field-input field-select">
        <SelectValue className="truncate data-[placeholder]:text-ink-soft">{({ isPlaceholder, defaultChildren }) => (isPlaceholder ? 'Choose one' : defaultChildren)}</SelectValue>
        <span aria-hidden className="text-ink-soft">
          ▾
        </span>
      </Button>
      <FieldError className="field-error">{error}</FieldError>
      <Popover>
        <ListBox className="listbox" items={Object.entries(options).map(([id, name]) => ({ id, name: name as string }))}>
          {({ id, name }) => (
            <ListBoxItem id={id} textValue={name} className="listbox-item">
              {name}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </Select>
  );
}
