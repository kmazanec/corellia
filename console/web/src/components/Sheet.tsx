/** A paper sheet over the page: a form, or a question to answer before something is done. */

import type { ReactNode } from 'react';
import { Button, Dialog, DialogTrigger, Form, Modal, ModalOverlay } from 'react-aria-components';

import { Plate } from './Frame';

interface Opener {
  /** What the button that opens the sheet says. */
  open: string;
  /** What a screen reader hears instead, where several buttons on a page say the same. */
  openLabel?: string | undefined;
  openClass?: string | undefined;
}

export function Sheet({ open, openLabel, openClass = 'btn quiet', title, number, children }: Opener & { title: string; number?: string; children: (close: () => void) => ReactNode }) {
  return (
    <DialogTrigger>
      <Button className={openClass} {...(openLabel === undefined ? {} : { 'aria-label': openLabel })}>
        {open}
      </Button>
      <ModalOverlay isDismissable className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-[rgba(8,6,3,.72)] p-4 sm:pt-[6vh]">
        <Modal className="w-full max-w-[640px] outline-none">
          <Dialog className="outline-none" aria-label={title}>
            {({ close }) => (
              <Plate title={title} {...(number === undefined ? {} : { number })}>
                {children(close)}
              </Plate>
            )}
          </Dialog>
        </Modal>
      </ModalOverlay>
    </DialogTrigger>
  );
}

/** A request the sheet makes, as a mutation tells of it. */
interface Doing {
  isPending: boolean;
  error: Error | null;
}

interface Act {
  act: string;
  acting: string;
  dangerous?: boolean;
}

/**
 * The body of a sheet that does one thing: what it needs to know, why it was
 * refused, and the way out. The sheet must not be opened from inside another
 * form: a `Form` hands its `onSubmit` to every `Form` below it, wherever that is
 * drawn, so sending this one would send both.
 */
export function SheetForm({ onSubmit, doing, act, acting, dangerous = false, ready = true, children }: Act & { onSubmit: () => void; doing: Doing; ready?: boolean; children: ReactNode }) {
  return (
    <Form
      className="mt-3 flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !doing.isPending) onSubmit();
      }}
    >
      {children}
      {doing.error ? (
        <p className="font-mono text-[12px] text-oxblood [overflow-wrap:anywhere]" role="alert">
          {doing.error.message}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3 pt-1">
        <Button type="submit" className={`btn ${dangerous ? 'danger' : 'primary'}`} isPending={doing.isPending} isDisabled={!ready}>
          {doing.isPending ? acting : act}
        </Button>
        <Button slot="close" className="btn on-paper">
          Cancel
        </Button>
      </div>
    </Form>
  );
}

/**
 * A button that says what it will do, in `children`, before it does it. `use` is
 * the mutation's hook, called while the sheet is open, so that what went wrong
 * last time is not there the next.
 */
export function Confirm<V>({ use, vars, children, act, acting, dangerous, ...sheet }: Opener & Act & { title: string; use: () => Mutation<V>; vars: V; children: ReactNode }) {
  const form = { act, acting, ...(dangerous === undefined ? {} : { dangerous }) };
  return (
    <Sheet {...sheet}>
      {(close) => (
        <Asked use={use} vars={vars} close={close} {...form}>
          {children}
        </Asked>
      )}
    </Sheet>
  );
}

interface Mutation<V> extends Doing {
  mutate: (vars: V, on: { onSuccess: () => void }) => void;
}

function Asked<V>({ use: useDoing, vars, close, children, ...form }: Act & { use: () => Mutation<V>; vars: V; close: () => void; children: ReactNode }) {
  const doing = useDoing();
  return (
    <SheetForm onSubmit={() => doing.mutate(vars, { onSuccess: close })} doing={doing} {...form}>
      <div className="flex flex-col gap-2.5 font-prose text-[15px] leading-snug text-ink">{children}</div>
    </SheetForm>
  );
}
