import { Fragment, type ReactNode } from 'react';

/** Where a page sits: links to the pages above it, outermost first, and its own name. */
export function Crumbs({ above, here }: { above: ReactNode[]; here: string }) {
  return (
    <nav className="annot [overflow-wrap:anywhere] [&_a:hover]:text-brass-bright" aria-label="Breadcrumb">
      {above.map((link, i) => (
        <Fragment key={i}>
          {link}
          <span aria-hidden className="mx-2 opacity-50">
            /
          </span>
        </Fragment>
      ))}
      <span className="text-paper-2">{here}</span>
    </nav>
  );
}
