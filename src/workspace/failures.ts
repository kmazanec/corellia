/** The two ways a job's checkout can fail to be made ready (ADR-064). */

/**
 * The job may not run until a person changes something: the repo, its
 * registration, or this worker's disk. The message says what, and is safe to
 * store and show.
 */
export class WorkspaceRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceRefusal';
  }
}

/** Something outside the job was down or full; the same job may work later. */
export class WorkspaceOutage extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceOutage';
  }
}
