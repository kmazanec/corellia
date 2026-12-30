import { Link } from '@tanstack/react-router';

/** Where a job's page sits: under the ledger, and `here` within the job. */
export function Crumbs({ jobId, here }: { jobId: string; here?: string }) {
  return (
    <nav className="annot [overflow-wrap:anywhere]" aria-label="Breadcrumb">
      <Link to="/" className="hover:text-brass-bright">
        Jobs
      </Link>
      <span className="mx-2 opacity-50">/</span>
      {here === undefined ? (
        <span className="text-paper-2">{jobId}</span>
      ) : (
        <>
          <Link to="/jobs/$jobId" params={{ jobId }} className="hover:text-brass-bright">
            {jobId}
          </Link>
          <span className="mx-2 opacity-50">/</span>
          <span className="text-paper-2">{here}</span>
        </>
      )}
    </nav>
  );
}
