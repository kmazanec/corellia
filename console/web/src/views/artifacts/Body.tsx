import { useArtifactBody } from '../../api/artifacts';
import { bytes } from '../../lib/format';

/**
 * One file or text a goal emitted, shown as the characters it is made of. It is
 * model output: React escapes it, and the browser is never asked to read it as
 * markup.
 */
export function Body({ jobId, goalId, path, version }: { jobId: string; goalId: string; path?: string | undefined; version: number | string }) {
  const body = useArtifactBody(jobId, goalId, path, version);
  if (body.error) return <p className="font-mono text-[11.5px] text-oxblood-bright">{body.error.message}</p>;
  if (!body.data) return <p className="annot">Reading…</p>;
  const { text, bytes: size, truncated } = body.data;
  if (text.includes('\0')) return <p className="font-prose text-[13px] italic text-line-soft">Not text ({bytes(size)}), so not shown.</p>;
  if (size === 0) return <p className="font-prose text-[13px] italic text-line-soft">An empty file.</p>;
  return (
    <>
      <pre
        tabIndex={0}
        role="region"
        aria-label={path ?? 'Text'}
        className="max-h-[420px] overflow-auto border border-line/30 bg-ground px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-paper-2 [unicode-bidi:plaintext]"
      >
        {text}
      </pre>
      {truncated ? <p className="annot mt-1.5">The first {bytes(new Blob([text]).size)} of {bytes(size)}</p> : null}
    </>
  );
}
