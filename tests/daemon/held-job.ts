import { JobHold } from '../../src/daemon/job-hold.js';

/** The hold on a job nothing takes away. */
export const heldJob = (): JobHold => new JobHold({ jobId: 'job', ask: async () => true, now: () => Date.now(), log: () => {} });
