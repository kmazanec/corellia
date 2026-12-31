import { Link, Outlet } from '@tanstack/react-router';
import { Button } from 'react-aria-components';

import { useMe, useSignOut, type Me } from '../api/me';
import { useKeptCurrent, usePullRequests } from '../api/pull-requests';
import { saidOf } from '../lib/pull-request-words';
import { AppSetup } from './AppSetup';
import { TokenGate } from './TokenGate';

const NAV_LINK = 'text-line-soft hover:text-brass-bright [&.active]:text-brass';

/** The masthead and page frame every view sits in. */
export function Shell() {
  const me = useMe();
  return (
    <div className="mx-auto max-w-[1680px] px-4 pb-16 pt-8 sm:px-[clamp(20px,4vw,56px)]">
      <header className="flex flex-wrap items-end justify-between gap-6 border-b-2 border-line pb-3.5">
        <div className="flex flex-wrap items-baseline gap-4">
          <Link to="/" className="font-crest text-[clamp(24px,3.4vw,38px)] font-bold tracking-[0.14em] text-brass-bright [text-shadow:0_1px_0_#000,0_0_26px_rgba(201,147,47,.25)]">
            CORELLIA<span className="font-normal text-paper"> ∴</span>
          </Link>
          <span className="annot tracking-[0.32em]">Operator Console</span>
        </div>
        <nav className="flex flex-wrap items-center gap-x-6 gap-y-2 font-mono text-[10.5px] uppercase tracking-[0.14em]">
          <Link to="/" className={NAV_LINK} activeOptions={{ exact: true }}>
            Jobs
          </Link>
          <Link to="/stats" className={NAV_LINK}>
            Goal types
          </Link>
          {me.data?.viewer ? <SignedInLinks factoryAdmin={me.data.viewer.factoryAdmin} /> : null}
          {me.data?.viewer && me.data.installUrl ? (
            <a href={me.data.installUrl} className="text-line-soft hover:text-brass-bright">
              Grant access
            </a>
          ) : null}
          {me.data?.viewer ? <SignOut viewer={me.data.viewer} /> : null}
        </nav>
      </header>
      <div className="ruleline mb-7" />
      <main>
        <Admission me={me.data} error={me.error} />
      </main>
    </div>
  );
}

function SignedInLinks({ factoryAdmin }: { factoryAdmin: boolean }) {
  return (
    <>
      <Link to="/proposals" className={NAV_LINK}>
        Proposals
      </Link>
      <PullRequestsLink />
      <Link to="/orgs" className={NAV_LINK}>
        Orgs
      </Link>
      {factoryAdmin ? (
        <Link to="/factory" className={NAV_LINK}>
          Factory
        </Link>
      ) : null}
    </>
  );
}

/** The link to the pull requests, with how many need a person. It is on every page, so it also keeps every page's current. */
function PullRequestsLink() {
  const { data } = usePullRequests();
  useKeptCurrent(data);
  const waiting = data?.filter((p) => saidOf(p).turn === 'person').length ?? 0;
  return (
    <Link to="/pull-requests" className={NAV_LINK} {...(waiting === 0 ? {} : { 'aria-label': `Pull requests, ${waiting} ${waiting === 1 ? 'needs' : 'need'} a person` })}>
      Pull requests
      {waiting === 0 ? null : <span className="ml-1.5 border border-brass/60 px-1 text-brass-bright">{waiting}</span>}
    </Link>
  );
}

/** The console for whoever is signed in, the way in for whoever is not. */
function Admission({ me, error }: { me: Me | undefined; error: Error | null }) {
  if (me === undefined) return error ? <p className="font-prose text-[14px] text-paper">The control plane did not answer: {error.message}.</p> : null;
  if (me.viewer === null) return <TokenGate me={me} />;
  return (
    <>
      <AppSetup me={me} />
      <Outlet />
    </>
  );
}

function SignOut({ viewer }: { viewer: NonNullable<Me['viewer']> }) {
  const signOut = useSignOut();
  return (
    <Button className="text-line-soft outline-none hover:text-oxblood-bright data-[focus-visible]:text-brass" onPress={() => signOut.mutate()}>
      {viewer.user ? `Sign out ${viewer.user.login}` : 'Forget token'}
    </Button>
  );
}
