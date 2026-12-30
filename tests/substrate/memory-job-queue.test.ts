import { InMemoryEventStore } from '../../src/eventlog/memory-store.js';
import { treeSpendUsd } from '../../src/eventlog/tree-spend.js';
import { MemoryJobQueue } from '../../src/substrate/memory-job-queue.js';
import { describeImprovementQueueContract } from './improvement-queue-contract.js';
import { describeJobQueueContract, modelCall, type QueueHarness } from './job-queue-contract.js';
import { describeSpendCapContract } from './spend-cap-contract.js';

async function memoryQueue(): Promise<QueueHarness> {
  let now = 0;
  const log = new InMemoryEventStore();
  const q = new MemoryJobQueue({ now: () => now, spentUsd: (jobId) => treeSpendUsd(log, jobId) });
  return {
    queue: q,
    link: q,
    setNow: (ms) => {
      now = ms;
    },
    registerRepo: async (repo, registration) => q.registerRepo(repo, registration),
    envelope: async (repo) => q.envelope(repo),
    setSpendCap: async (...cap) => q.setSpendCap(...cap),
    spend: (jobId, usd) => log.append(modelCall(jobId, usd)),
    close: async () => {},
  };
}

describeJobQueueContract('memory', memoryQueue);
describeImprovementQueueContract('memory', memoryQueue);
describeSpendCapContract('memory', memoryQueue);
