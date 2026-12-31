import { Button, Label, ListBox, ListBoxItem, Popover, Select, SelectValue } from 'react-aria-components';

import { useMe } from '../../api/me';
import type { Fleet } from '../../factory';
import { commissionable } from '../../lib/commissionable';
import { Field } from '../fields';

type Repos = Fleet['repos'];

/** The repos this reader may start work on, and why there are none when there are none. */
export function useCommissionableRepos(fleet: Fleet | undefined): { repos: Repos; hint: string } {
  const factoryAdmin = useMe().data?.viewer?.factoryAdmin ?? false;
  const seen = fleet?.repos ?? [];
  const repos = commissionable(seen, { factoryAdmin });
  return { repos, hint: hint(repos, seen, factoryAdmin) };
}

export function RepoPicker({ repos, hint, repo, onChange }: { repos: Repos; hint: string; repo: string | null; onChange: (repo: string | null) => void }) {
  return (
    <Field hint={hint}>
      <Select selectedKey={repo} onSelectionChange={(k) => onChange(k === null ? null : String(k))} isRequired isDisabled={repos.length === 0}>
        <Label className="field-label">Repo</Label>
        <Button className="field-input field-select">
          <SelectValue className="truncate data-[placeholder]:text-ink-soft">{({ isPlaceholder, defaultChildren }) => (isPlaceholder ? 'Choose a repo' : defaultChildren)}</SelectValue>
          <span aria-hidden className="text-ink-soft">▾</span>
        </Button>
        <Popover>
          <ListBox className="listbox" items={repos}>
            {(r) => (
              <ListBoxItem id={r.repo} textValue={r.repo} className="listbox-item">
                {r.repo}
                <span className="ml-2 text-[10.5px] text-ink-soft">
                  {r.alive}/{r.workers} alive · {r.busy} busy
                </span>
              </ListBoxItem>
            )}
          </ListBox>
        </Popover>
      </Select>
    </Field>
  );
}

function hint(repos: Repos, seen: Repos, factoryAdmin: boolean): string {
  if (repos.length > 0) return factoryAdmin ? 'Repos that take jobs.' : 'Repos that take jobs and that you can write to on GitHub.';
  if (factoryAdmin) return 'No repo takes jobs yet. Enable one on its org’s page, or start a worker pinned to one.';
  return seen.length > 0
    ? 'None of the repos you can see here takes jobs from you. You need write access on GitHub, and an admin has to have enabled the repo.'
    : 'No repo you can write to takes jobs. An admin of the repo and its org can enable it on the org’s page.';
}
