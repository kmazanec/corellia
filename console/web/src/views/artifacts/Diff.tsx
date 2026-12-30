/** The lines a job changed in one file. Repo text and model output: shown as characters, never read as markup. */

import { useFileDiff } from '../../api/artifacts';
import { readHunks, type DiffLine, type Hunk } from '../../factory';

export function Diff({ jobId, path, version }: { jobId: string; path: string; version: number | string }) {
  const diff = useFileDiff(jobId, path, version);
  if (diff.error) return <p className="font-mono text-[11.5px] text-oxblood-bright">{diff.error.message}</p>;
  if (!diff.data) return <p className="annot">Reading…</p>;
  return <DiffLines path={path} patch={diff.data.patch} cut={diff.data.cut} />;
}

export function DiffLines({ path, patch, cut }: { path: string; patch: string; cut: boolean }) {
  const hunks = readHunks(patch);
  if (hunks.length === 0) return <p className="font-prose text-[13px] italic text-line-soft">No line of it changed.</p>;
  return (
    <>
      <div tabIndex={0} role="region" aria-label={`Changes in ${path}`} className="max-h-[420px] overflow-auto border border-line/30 bg-ground">
        <table className="diff">
          <thead className="sr-only">
            <tr>
              <th scope="col">Line before</th>
              <th scope="col">Line after</th>
              <th scope="col">Change</th>
              <th scope="col">Text</th>
            </tr>
          </thead>
          {hunks.map((hunk, i) => (
            <HunkRows key={i} hunk={hunk} />
          ))}
        </table>
      </div>
      {cut ? <p className="annot mt-1.5">The start of the change. The rest was too long to record</p> : null}
    </>
  );
}

function HunkRows({ hunk: { header, lines } }: { hunk: Hunk }) {
  return (
    <tbody>
      <tr className="hunk">
        <th colSpan={4} scope="rowgroup">
          {header}
        </th>
      </tr>
      {lines.map((line, i) => (
        <Line key={i} line={line} />
      ))}
    </tbody>
  );
}

const MARK = {
  '+': { shown: '+', said: 'added', kind: 'added' },
  '-': { shown: '−', said: 'removed', kind: 'removed' },
  ' ': { shown: '', said: '', kind: 'same' },
  '\\': { shown: '', said: '', kind: 'remark' },
} as const;

function Line({ line: { sign, text, before, after } }: { line: DiffLine }) {
  const { shown, said, kind } = MARK[sign];
  return (
    <tr data-kind={kind}>
      <td className="number before">{before}</td>
      <td className="number">{after}</td>
      <td className="mark">
        <span aria-hidden>{shown}</span>
        <span className="sr-only">{said}</span>
      </td>
      <td className="text">{text}</td>
    </tr>
  );
}
