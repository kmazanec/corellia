import { useJobKey } from '../api/model-keys';
import type { Job } from '../factory';
import { jobKeyName } from '../lib/model-key-name';

/** Which model key a job last ran on. For whoever runs its org: the control plane tells nobody else. */
export function JobKey({ job }: { job: Job }) {
  const key = useJobKey(job);
  return <span className="text-[12.5px] [overflow-wrap:anywhere]">{key.data ? jobKeyName(key.data) : key.error ? 'could not be read' : '…'}</span>;
}
