import { useState } from 'react';
import { Button, Input, Label, TextField } from 'react-aria-components';

import { useClaimAdmin, useCreateApp, type Me } from '../api/me';
import { Panel } from '../components/Frame';

/** What the holder of the operator token does next: create the GitHub App, or take the admin's seat with their own account. */
export function AppSetup({ me }: { me: Me }) {
  if (me.viewer?.kind !== 'machine') return null;
  if (me.canCreateApp) return <CreateApp />;
  return me.mode === 'github' ? <ClaimAdmin /> : null;
}

function CreateApp() {
  const [organization, setOrganization] = useState('');
  const create = useCreateApp();
  return (
    <Panel title="Connect GitHub" className="mb-6">
      <p className="mb-3 max-w-[70ch] font-prose text-[14px] text-paper">
        Create this factory&rsquo;s GitHub App. People then sign in with GitHub and choose which repositories to open to it.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <TextField value={organization} onChange={setOrganization}>
          <Label className="mb-1.5 block font-mono text-[10px] uppercase tracking-[0.16em] text-line-soft">Owning organization (optional)</Label>
          <Input className="field-input" placeholder="your own account" />
        </TextField>
        <Button className="btn primary" isDisabled={create.isPending} onPress={() => create.mutate(organization.trim())}>
          Create GitHub App
        </Button>
      </div>
      <Problem error={create.error} />
    </Panel>
  );
}

function ClaimAdmin() {
  const claim = useClaimAdmin();
  return (
    <Panel title="Become factory admin" className="mb-6">
      <p className="mb-3 max-w-[70ch] font-prose text-[14px] text-paper">
        You are here on the operator token. Sign in with GitHub to hold the same authority under your own account.
      </p>
      <Button className="btn primary" isDisabled={claim.isPending} onPress={() => claim.mutate()}>
        Sign in as factory admin
      </Button>
      <Problem error={claim.error} />
    </Panel>
  );
}

function Problem({ error }: { error: Error | null }) {
  return error ? <p className="mt-3 font-mono text-[11px] text-oxblood-bright">{error.message}</p> : null;
}
