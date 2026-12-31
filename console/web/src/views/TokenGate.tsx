import { useState } from 'react';
import { Button, Form, Input, Label, TextField } from 'react-aria-components';

import type { Me } from '../api/me';
import { setToken } from '../api/token';
import { Plate } from '../components/Frame';

/** What went wrong on the way back from GitHub, by the code the control plane puts in the URL. */
const RETURN_PROBLEMS: Record<string, string> = {
  'signin=declined': 'The sign-in was cancelled on GitHub.',
  'signin=expired': 'That sign-in took too long or began in another tab. Try again.',
  'signin=refused': 'GitHub did not accept the sign-in. Try again.',
  'signin=unavailable': 'GitHub could not be reached. Try again shortly.',
  'setup=expired': 'Creating the App took too long or began in another browser. Start again.',
  'setup=taken': 'This factory already has a GitHub App.',
  'setup=unavailable': 'GitHub could not finish creating the App. Start again.',
};

/** The way in: GitHub when the factory has its App, and the operator token (`FRONT_DOOR_TOKEN`). */
export function TokenGate({ me }: { me: Me }) {
  const problem = RETURN_PROBLEMS[window.location.search.slice(1)];
  return (
    <div className="mx-auto mt-[8vh] flex max-w-[460px] flex-col gap-6">
      {me.signInUrl ? (
        <Plate title="Sign in" number="Admission">
          <p className="mt-4 font-prose text-[14px] leading-relaxed text-ink-soft">
            {problem ?? 'You will see the repositories GitHub lets you see, and can start work on the ones you can push to.'}
          </p>
          <a className="btn primary mt-4 inline-block" href={`${me.signInUrl}?returnTo=${encodeURIComponent(window.location.pathname)}`}>
            Sign in with GitHub
          </a>
        </Plate>
      ) : null}
      <Plate title="Present the operator token" number={me.signInUrl ? 'Host' : 'Admission'}>
        <TokenForm note={me.signInUrl ? undefined : problem} />
      </Plate>
    </div>
  );
}

function TokenForm({ note }: { note?: string | undefined }) {
  const [value, setValue] = useState('');
  return (
    <Form
      className="mt-4 flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim()) setToken(value.trim());
      }}
    >
      <p className="font-prose text-[14px] leading-relaxed text-ink-soft">
        {note ? `${note} ` : null}
        The token the factory was started with (<code className="font-mono text-[12px] text-ink">FRONT_DOOR_TOKEN</code>) opens everything. It is
        kept in this browser only.
      </p>
      <TextField value={value} onChange={setValue} type="password" autoFocus isRequired>
        <Label className="mb-1.5 block font-mono text-[10px] uppercase tracking-[0.16em] text-ink-soft">Token</Label>
        <Input className="field-input" autoComplete="current-password" />
      </TextField>
      <Button type="submit" className="btn primary self-start">
        Enter
      </Button>
    </Form>
  );
}
