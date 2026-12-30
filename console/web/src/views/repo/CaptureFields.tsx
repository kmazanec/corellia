import type { ReactNode } from 'react';

import { LineField, Picker } from '../../components/fields';
import { CAPTURE_FIELDS, CAPTURE_SHAPES, fieldId, METHODS, type CaptureRow, type FieldErrors, type ScriptRow } from '../../lib/repo-settings';

type FieldName = (typeof CAPTURE_FIELDS)[CaptureRow['shape']][number];
type LineName = Exclude<FieldName, 'script' | 'method'>;

const LINES: Record<LineName | 'outputPath' | 'timeoutSeconds', { label: string; placeholder?: string; hint?: string }> = {
  file: { label: 'File to render', placeholder: 'docs/report.md' },
  staticDir: { label: 'Folder to serve', placeholder: 'dist', hint: 'Blank serves the whole repo.' },
  port: { label: 'Port it listens on', placeholder: '4173' },
  path: { label: 'Path', placeholder: '/' },
  waitSeconds: { label: 'Wait before the picture, in seconds', hint: 'Blank does not wait.' },
  outputPath: { label: 'Save it as', placeholder: 'out/home.png', hint: 'A path in the repo.' },
  timeoutSeconds: { label: 'Give up after, in seconds', hint: 'Blank gives up after 30.' },
};

/** The fields of one capture: its name and kind, then those its kind needs. */
export function CaptureFields({ row, scripts, errors, onChange }: { row: CaptureRow; scripts: ScriptRow[]; errors: FieldErrors; onChange: (next: CaptureRow) => void }) {
  const error = (field: string) => errors[fieldId('capture', row.key, field)];
  const line = (field: keyof typeof LINES): ReactNode => <LineField key={field} value={row[field]} onChange={(value) => onChange({ ...row, [field]: value })} error={error(field)} {...LINES[field]} />;
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <LineField label="Name" value={row.name} onChange={(name) => onChange({ ...row, name })} placeholder="home-page" error={error('name')} autoFocus={row.name === ''} />
        <Picker label="What it captures" value={row.shape} options={CAPTURE_SHAPES} onChange={(shape) => onChange({ ...row, shape })} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {CAPTURE_FIELDS[row.shape].map((field) => {
          switch (field) {
            case 'script':
              return <Picker key={field} label={row.shape === 'document' ? 'Script that renders it' : 'Script that starts it'} value={row.script} options={namesOf(scripts)} onChange={(script) => onChange({ ...row, script })} error={error('script')} />;
            case 'method':
              return <Picker key={field} label="Method" value={row.method} options={METHOD_NAMES} onChange={(method) => onChange({ ...row, method })} />;
            default:
              return line(field);
          }
        })}
        {line('outputPath')}
        {line('timeoutSeconds')}
      </div>
    </>
  );
}

const METHOD_NAMES = Object.fromEntries(METHODS.map((method) => [method, method])) as Record<CaptureRow['method'], string>;

const namesOf = (scripts: ScriptRow[]): Record<string, string> =>
  Object.fromEntries(scripts.flatMap(({ name }) => (name.trim() === '' ? [] : [[name.trim(), name.trim()]])));
