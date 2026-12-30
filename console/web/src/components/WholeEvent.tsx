/** The mark on a trace line whose event came shortened, which opens to the event as the log has it. */

import { useId, useState } from 'react';
import { Button } from 'react-aria-components';

import { useWholeEvent } from '../api/events';
import { bytes } from '../lib/format';

export function WholeEvent({ jobId, seq, size }: { jobId: string; seq: number; size: number }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <Button
        aria-expanded={open}
        aria-controls={id}
        onPress={() => setOpen(!open)}
        className="ml-2 cursor-pointer text-brass underline decoration-dotted underline-offset-2 outline-none data-[hovered]:text-brass-bright data-[focus-visible]:outline-1 data-[focus-visible]:outline-brass-bright"
      >
        shortened · {open ? 'hide' : 'show'} all {bytes(size)}
      </Button>
      {/* Inside a live log, but asked for: it is not to be read out as news. */}
      <div id={id} aria-live="off">
        {open ? <Whole jobId={jobId} seq={seq} /> : null}
      </div>
    </>
  );
}

function Whole({ jobId, seq }: { jobId: string; seq: number }) {
  const event = useWholeEvent(jobId, seq);
  if (event.error) return <p className="text-oxblood-bright">{event.error.message}</p>;
  if (!event.data) return <p className="annot">Reading…</p>;
  return (
    <pre tabIndex={0} role="region" aria-label={`Event ${seq}, whole`} className="my-1.5 max-h-[320px] overflow-auto border border-line/30 bg-ground px-3 py-2 whitespace-pre-wrap [overflow-wrap:anywhere] [unicode-bidi:plaintext]">
      {JSON.stringify(event.data, null, 2)}
    </pre>
  );
}
