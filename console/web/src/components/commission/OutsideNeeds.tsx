/**
 * What the job needs from outside the repo (ADR-058): files to download, facts
 * to look up and cite, and any further hosts it may download from. Declaring a
 * need is what lets the factory fetch it and then check it was met.
 */

import type { ReactNode } from 'react';
import { Button, Disclosure, DisclosurePanel } from 'react-aria-components';

import type { FactRow, FileRow, OutsideDraft } from '../../lib/outside-needs';
import { Field, LineField } from './fields';

export function OutsideNeeds({ draft, onChange }: { draft: OutsideDraft; onChange: (next: OutsideDraft) => void }) {
  const { files, facts, hosts } = draft;
  const setFiles = (next: FileRow[]) => onChange({ ...draft, files: next });
  const setFacts = (next: FactRow[]) => onChange({ ...draft, facts: next });
  return (
    <Disclosure className="border-t border-line-soft pt-3">
      {({ isExpanded }) => (
        <>
          <Button slot="trigger" className="flex cursor-pointer items-baseline gap-2 text-left outline-none data-[focus-visible]:outline-1 data-[focus-visible]:outline-offset-4 data-[focus-visible]:outline-ink-soft">
            <span aria-hidden className="font-mono text-[10px] text-ink-soft">{isExpanded ? '▾' : '▸'}</span>
            <span className="field-label !mb-0">Needs from outside the repo{summary(draft)}</span>
          </Button>
          <DisclosurePanel>
            <div className="flex flex-col gap-5 pt-3">
              <Rows label="Files to download" add="Add a file" onAdd={() => setFiles([...files, { key: nextKey(files), url: '', path: '', sha256: '' }])}>
                {files.map((row) => (
                  <FileFields key={row.key} row={row} onChange={(next) => setFiles(replace(files, next))} onRemove={() => setFiles(without(files, row))} />
                ))}
              </Rows>
              <Rows label="Facts to look up, not recall" add="Add a fact" onAdd={() => setFacts([...facts, { key: nextKey(facts), id: '', question: '', sources: '' }])}>
                {facts.map((row) => (
                  <FactFields key={row.key} row={row} onChange={(next) => setFacts(replace(facts, next))} onRemove={() => setFacts(without(facts, row))} />
                ))}
              </Rows>
              <Field hint="Exact names, such as example.com. The hosts of the files above are allowed already.">
                <LineField label="Other hosts it may download from" value={hosts} onChange={(v) => onChange({ ...draft, hosts: v })} />
              </Field>
            </div>
          </DisclosurePanel>
        </>
      )}
    </Disclosure>
  );
}

function FileFields({ row, onChange, onRemove }: { row: FileRow; onChange: (next: FileRow) => void; onRemove: () => void }) {
  return (
    <Row name="file" onRemove={onRemove}>
      <LineField label="Address" value={row.url} onChange={(url) => onChange({ ...row, url })} placeholder="https://example.com/form.pdf" autoFocus />
      <div className="grid gap-3 sm:grid-cols-2">
        <LineField label="Where to put it" value={row.path} onChange={(path) => onChange({ ...row, path })} placeholder="assets/form.pdf" />
        <LineField label="SHA-256, if you know it" value={row.sha256} onChange={(sha256) => onChange({ ...row, sha256 })} />
      </div>
    </Row>
  );
}

function FactFields({ row, onChange, onRemove }: { row: FactRow; onChange: (next: FactRow) => void; onRemove: () => void }) {
  return (
    <Row name="fact" onRemove={onRemove}>
      <LineField label="Question" value={row.question} onChange={(question) => onChange({ ...row, question })} placeholder="What is the 2026 standard deduction?" autoFocus />
      <div className="grid gap-3 sm:grid-cols-2">
        <LineField label="Name" value={row.id} onChange={(id) => onChange({ ...row, id })} placeholder="standard-deduction-2026" />
        <LineField label="Pages to read first" value={row.sources} onChange={(sources) => onChange({ ...row, sources })} placeholder="https://…" />
      </div>
    </Row>
  );
}

function Rows({ label, add, onAdd, children }: { label: string; add: string; onAdd: () => void; children: ReactNode }) {
  return (
    <div role="group" aria-label={label}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="field-label !mb-0">{label}</span>
        <Button className="text-action" onPress={onAdd}>
          + {add}
        </Button>
      </div>
      <div className="flex flex-col gap-3">{children}</div>
    </div>
  );
}

function Row({ name, onRemove, children }: { name: string; onRemove: () => void; children: ReactNode }) {
  return (
    <div className="mt-2 flex flex-col gap-3 border-l-2 border-line-soft pl-3">
      {children}
      <Button className="text-action self-start" onPress={onRemove}>
        Remove this {name}
      </Button>
    </div>
  );
}

const nextKey = (rows: { key: number }[]): number => 1 + Math.max(0, ...rows.map((row) => row.key));
const replace = <T extends { key: number }>(rows: T[], next: T): T[] => rows.map((row) => (row.key === next.key ? next : row));
const without = <T extends { key: number }>(rows: T[], gone: T): T[] => rows.filter((row) => row.key !== gone.key);

function summary({ files, facts }: OutsideDraft): string {
  const parts = [files.length ? `${files.length} ${files.length === 1 ? 'file' : 'files'}` : '', facts.length ? `${facts.length} ${facts.length === 1 ? 'fact' : 'facts'}` : ''].filter(Boolean);
  return parts.length ? ` · ${parts.join(', ')}` : '';
}
