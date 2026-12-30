/** Changing what a repo's jobs start from, may spend, may run, and may capture. */

import { useId, useState, type ReactNode } from 'react';
import { Button, Checkbox, Form } from 'react-aria-components';

import { useConfigureRepo, type RegisteredRepo } from '../../api/repos';
import { LineField } from '../../components/fields';
import { Plate } from '../../components/Frame';
import { Row, Rows } from '../../components/rows';
import { draftOf, fieldId, NEW_CAPTURE, repoChange, type FieldErrors, type RepoDraft, type ScriptRow } from '../../lib/repo-settings';
import { nextKey, replace, without } from '../../lib/rows';
import { CaptureFields } from './CaptureFields';

const NO_ERRORS: FieldErrors = {};

export function SettingsForm({ repo }: { repo: RegisteredRepo }) {
  const configure = useConfigureRepo(repo.slug);
  // What the fields started from, so that only what was changed here is sent.
  const [read, setRead] = useState(repo);
  const [draft, setDraft] = useState(() => draftOf(repo));
  const [tried, setTried] = useState(false);
  const outcome = repoChange(read, draft);
  const errors = tried && 'errors' in outcome ? outcome.errors : NO_ERRORS;
  const unchanged = 'change' in outcome && Object.keys(outcome.change).length === 0;

  const edit = (part: Partial<RepoDraft>) => {
    configure.reset();
    setDraft((before) => ({ ...before, ...part }));
  };
  const submit = () => {
    setTried(true);
    if ('errors' in outcome) return;
    configure.mutate(outcome.change, {
      onSuccess: (saved) => {
        setRead(saved);
        setDraft(draftOf(saved));
        setTried(false);
      },
    });
  };

  return (
    <Plate title="Settings for its jobs">
      <Form
        className="mt-3 flex flex-col gap-6"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <LineField
            label="Branch work starts from"
            value={draft.branch}
            onChange={(branch) => edit({ branch })}
            hint={read.defaultBranchPinned ? 'Blank follows the default branch on GitHub.' : `Blank follows the default branch on GitHub, now ${read.defaultBranch}.`}
          />
          <LineField
            label="Most one job may spend"
            unit="$"
            value={draft.ceiling}
            onChange={(ceiling) => edit({ ceiling })}
            error={errors['ceiling']}
            hint="Blank uses the factory's own limit. The org's monthly cap still applies."
          />
        </div>
        <FollowPullRequests isOn={draft.followPullRequests} onChange={(followPullRequests) => edit({ followPullRequests })} />
        <Scripts rows={draft.scripts} onChange={(scripts) => edit({ scripts })} errors={errors} />
        <Rows
          label="Captures"
          add="Add a capture"
          onAdd={() => edit({ captures: [...draft.captures, { ...NEW_CAPTURE, key: nextKey(draft.captures) }] })}
          hint="What a job may take a picture or a copy of, to show that its work does what was asked."
        >
          {draft.captures.map((row) => (
            <Row key={row.key} name="capture" onRemove={() => edit({ captures: without(draft.captures, row) })}>
              <CaptureFields row={row} scripts={draft.scripts} errors={errors} onChange={(next) => edit({ captures: replace(draft.captures, next) })} />
            </Row>
          ))}
        </Rows>
        <Outcome error={configure.error} saved={configure.isSuccess} wrong={errors !== NO_ERRORS} />
        <div>
          <Button type="submit" className="btn primary" isPending={configure.isPending} isDisabled={unchanged}>
            {configure.isPending ? 'Saving…' : 'Save the settings'}
          </Button>
        </div>
      </Form>
    </Plate>
  );
}

function FollowPullRequests({ isOn, onChange }: { isOn: boolean; onChange: (isOn: boolean) => void }) {
  const hint = useId();
  return (
    <div>
      <Checkbox isSelected={isOn} onChange={onChange} className="check" aria-describedby={hint}>
        Follow the pull requests it opens here
      </Checkbox>
      <p id={hint} className="field-hint">
        The factory answers reviews and fixes failing checks until a pull request is ready for a person to merge, and pays for that out of what the job that opened it may spend.
      </p>
    </div>
  );
}

function Scripts({ rows, onChange, errors }: { rows: ScriptRow[]; onChange: (rows: ScriptRow[]) => void; errors: FieldErrors }) {
  return (
    <Rows
      label="Scripts"
      add="Add a script"
      onAdd={() => onChange([...rows, { key: nextKey(rows), name: '', entry: '' }])}
      hint="What a worker may run in this repo, by name. A job can run nothing else. Runs an npm script (npm-script:test), a make target (make:check), or a file in the repo (scripts/check.mjs)."
    >
      {rows.map((row) => (
        <Row key={row.key} name="script" onRemove={() => onChange(without(rows, row))}>
          <div className="grid gap-3 sm:grid-cols-2">
            <LineField label="Name" value={row.name} onChange={(name) => onChange(replace(rows, { ...row, name }))} placeholder="test" error={errors[fieldId('script', row.key, 'name')]} autoFocus={row.name === '' && row.entry === ''} />
            <LineField label="Runs" value={row.entry} onChange={(entry) => onChange(replace(rows, { ...row, entry }))} placeholder="npm-script:test" error={errors[fieldId('script', row.key, 'entry')]} />
          </div>
        </Row>
      ))}
    </Rows>
  );
}

function Outcome({ error, saved, wrong }: { error: Error | null; saved: boolean; wrong: boolean }) {
  const bad = (says: ReactNode) => (
    <p role="alert" className="font-mono text-[12px] text-oxblood [overflow-wrap:anywhere]">
      {says}
    </p>
  );
  if (error) return bad(error.message);
  if (wrong) return bad('Nothing is saved yet: put right the fields marked above.');
  return (
    <p role="status" className="font-prose text-[14px] text-ink empty:hidden">
      {saved ? 'Saved. Jobs that start from now on use these settings, and so will pull requests that are open already.' : null}
    </p>
  );
}
