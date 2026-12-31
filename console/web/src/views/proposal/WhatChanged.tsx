import { Button } from 'react-aria-components';

import { Panel } from '../../components/Frame';
import type { Change } from '../../lib/proposal-decision';

/** How a proposal differs from the version a person was deciding on, for them to read before they go on. */
export function WhatChanged({ changes, onRead }: { changes: Change[]; onRead: () => void }) {
  return (
    <div role="alert">
      <Panel title="It changed since you read it" className="!border-brass">
        <p className="mb-3 font-prose text-[15px] text-paper">Nothing has been decided. What you typed is kept.</p>
        <dl className="flex flex-col gap-4">
          {changes.map(({ part, was, now }) => (
            <div key={part}>
              <dt className="annot">{part}</dt>
              <dd className="mt-1 grid gap-x-6 gap-y-2 font-prose text-[14.5px] sm:grid-cols-2">
                <Version name="Was" text={was} tone="border-line/40 text-line-soft" />
                <Version name="Is now" text={now} tone="border-brass text-paper" />
              </dd>
            </div>
          ))}
        </dl>
        <Button className="btn primary mt-4" onPress={onRead}>
          Go on with the new version
        </Button>
      </Panel>
    </div>
  );
}

function Version({ name, text, tone }: { name: string; text: string; tone: string }) {
  return (
    <div className={`min-w-0 border-l-2 pl-3 ${tone}`}>
      <span className="annot">{name}</span>
      <p className="max-h-[360px] overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{text === '' ? 'nothing' : text}</p>
    </div>
  );
}
