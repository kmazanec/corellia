import { useNavigate } from '@tanstack/react-router';

import { useRemoveRepo } from '../../api/repos';
import { Confirm } from '../../components/Sheet';

/** Take a repo out of the factory, once told what goes with it and what does not. */
export function RemoveRepo({ slug, orgId }: { slug: string; orgId: string }) {
  const navigate = useNavigate();
  const leave = () => navigate({ to: '/orgs/$orgId', params: { orgId } });
  return (
    <Confirm open="Remove" openClass="btn" title={`Remove ${slug}`} use={() => useRemoveRepo(slug, leave)} vars={undefined} act="Remove it" acting="Removing…" dangerous>
      <WhatRemovingDoes slug={slug} />
    </Confirm>
  );
}

export function WhatRemovingDoes({ slug }: { slug: string }) {
  return (
    <>
      <p>{slug} leaves the factory, and its settings are deleted. Jobs that are queued or waiting for an answer end. It cannot be removed while a job is running on it.</p>
      <p>Workers delete their clones of it. Work that a job left there and did not push to GitHub is deleted too, and cannot be brought back.</p>
      <p>Its past jobs and what they spent stay on record, and nothing on GitHub changes. To stop new jobs and lose nothing, disable it instead.</p>
    </>
  );
}
