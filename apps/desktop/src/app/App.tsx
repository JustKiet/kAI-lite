import { Banner } from '@astryxdesign/core/Banner';
import { Center } from '@astryxdesign/core/Center';
import { Spinner } from '@astryxdesign/core/Spinner';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { IntlProvider, useIntl } from 'react-intl';
import { Navigate, Route, Routes } from 'react-router';
import { adminAccess } from '../admin/model';
import { ChatRuns } from '../chat/runs';
import { createClient } from '../platform/client';
import {
  forgetAccount, watchVault, type VaultWarning, desktop, isAccessError, rememberedAccount, resumeSession, sessionAccess, signIn, signInMethod, signOut, type Access, type WorkspaceIdentity, type SignInMethod,
} from '../platform/session';
import { useAccount, useAccountIdentity } from '../settings/account';
import { useConsentPrompt } from '../settings/data';
import { AppShell } from '../shell/AppShell';
import { useApplyPreferences } from '../shell/preferences';
import { useSections, type SectionId } from '../shell/Sidebar';
import { AstryxProviders } from '../theme/Providers';
import { Gate, type GateStatus } from './Gate';
import { appMessages } from './messages';

type Identity = WorkspaceIdentity;
const identityOf = ({ profile, scopes }: Access): Identity => ({ profile, scopes });
const Chat = lazy(() => import('../chat/Chat').then((module) => ({ default: module.Chat })));
const Calendar = lazy(() => import('../calendar/Calendar').then((module) => ({ default: module.Calendar })));
const Agents = lazy(() => import('../workspace/Agents').then((module) => ({ default: module.Agents })));
const Skills = lazy(() => import('../workspace/Skills').then((module) => ({ default: module.Skills })));
const Connectors = lazy(() => import('../workspace/Connectors').then((module) => ({ default: module.Connectors })));
const Documents = lazy(() => import('../documents/Documents').then((module) => ({ default: module.Documents })));
const Admin = lazy(() => import('../admin/Admin').then((module) => ({ default: module.Admin })));
const Settings = lazy(() => import('../settings/Settings').then((module) => ({ default: module.Settings })));
const ConsentGate = lazy(() => import('../settings/ConsentGate').then((module) => ({ default: module.ConsentGate })));

export function App() {
  const [signedIn, setIdentity] = useState<Identity>();
  // The session caches the profile it loaded at sign-in; what the person saved in Settings is laid over it.
  const identity = useAccountIdentity(signedIn);
  const [status, setStatus] = useState<GateStatus>(desktop ? 'loading' : 'idle');
  useApplyPreferences();
  const [error, setError] = useState<unknown>();
  const [method, setMethod] = useState<SignInMethod>();
  const [warning, setWarning] = useState<VaultWarning>(null);
  useEffect(() => {
    if (!desktop) return;
    const stop = watchVault(setWarning).catch(() => setWarning('read'));
    return () => { void stop.then((unsubscribe) => unsubscribe?.()); };
  }, []);
  const [remembered, setRemembered] = useState<string>();
  const locale = (identity?.profile.settings?.locale ?? navigator.language).startsWith('vi') ? 'vi' : 'en';

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  // A new sign-in starts from that account's saved settings, and is asked about consent again.
  useLayoutEffect(() => {
    useAccount.getState().seed(signedIn?.profile);
    useConsentPrompt.getState().reset();
  }, [signedIn?.profile.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Without an answer the screen offers a plain sign-in.
  const recall = useCallback(() => rememberedAccount().then((name) => setRemembered(name || undefined), () => {}), []);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    // Without an answer the button keeps its general label.
    signInMethod().then((found) => { if (active) setMethod(found); }, () => {});
    void sessionAccess().then((access) => {
      if (active && access) setIdentity(identityOf(access));
    }).catch((failure) => {
      if (active) setError(failure);
    }).then(recall).finally(() => {
      if (active) setStatus('idle');
    });
    return () => { active = false; };
  }, [recall]);

  const [gateShown, setGateShown] = useState(true);
  const gateLeft = useCallback(() => setGateShown(false), []);
  useEffect(() => { if (!identity) setGateShown(true); }, [identity]);

  const updateIdentity = useCallback((access: Access) => {
    setIdentity((current) => current?.profile.id === access.profile.id ? identityOf(access) : current);
  }, []);

  const loseAccess = useCallback((failure: unknown) => {
    if (!isAccessError(failure)) return;
    setError(failure);
    setIdentity(undefined);
    void recall();
  }, [recall]);

  async function logIn(another = false) {
    setError(undefined);
    try {
      let access: Access | null = null;
      if (remembered && !another) {
        setStatus('resuming');
        access = await resumeSession();
      }
      if (!access) {
        setStatus('signingIn');
        access = await signIn(another);
      }
      setIdentity(identityOf(access));
    } catch (failure) {
      await recall();
      setError(failure);
    } finally {
      setStatus('idle');
    }
  }

  async function forget() {
    setStatus('loading');
    try {
      await forgetAccount();
      await recall();
    } catch {
      setWarning('cleanup');
    } finally {
      setStatus('idle');
    }
  }

  async function logOut() {
    setIdentity(undefined);
    setError(undefined);
    setStatus('signingOut');
    try {
      await signOut();
    } finally {
      await recall();
      setStatus('idle');
    }
  }

  return (
    <AstryxProviders locale={locale}>
      <IntlProvider locale={locale} defaultLocale="en" messages={appMessages(locale)}>
        {identity && (
          <Workspace key={identity.profile.id} identity={identity} update={updateIdentity} loseAccess={loseAccess} logOut={logOut} />
        )}
        {/* It stays until it has lifted off the app, and keeps saying "Signing in…" on the way. */}
        {(!identity || gateShown) && (
          <Gate warning={warning} forget={forget} leaving={Boolean(identity)} onLeft={gateLeft} status={identity ? 'resuming' : status} error={error} logIn={logIn} desktop={desktop} method={method} remembered={remembered} />
        )}
        {identity && warning && (
          <div style={{ position: 'fixed', bottom: 16, right: 16, maxWidth: 'min(400px, 90vw)', zIndex: 100 }}>
            <Banner role="alert" status="warning" title={appMessages(locale)['vault.' + warning]} container="card" />
          </div>
        )}
      </IntlProvider>
    </AstryxProviders>
  );
}

const everyone: SectionId[] = ['chat', 'agents', 'skills', 'connectors', 'documents', 'calendar'];
// Admin is for organization admins and group admins only; members never get it.
const withAdmin: SectionId[] = [...everyone, 'admin'];

function ScreenLoading({ label }: { label: string }) {
  return <Center width="100%" height="100%" role="status" aria-label={label}><Spinner size="md" /></Center>;
}

function Workspace({ identity, update, loseAccess, logOut }: {
  identity: Identity;
  update: (access: Access) => void;
  loseAccess: (error: unknown) => void;
  logOut: () => void;
}) {
  const intl = useIntl();
  const admin = adminAccess(identity).any;
  const available = admin ? withAdmin : everyone;
  const sections = useSections(available);
  const [runtime] = useState(() => {
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 4_000 } } });
    const client = createClient(update, loseAccess);
    return { queries, client, runs: new ChatRuns(client, queries) };
  });

  useEffect(() => () => runtime.runs.dispose(), [runtime]);

  return (
    <QueryClientProvider client={runtime.queries}>
      <AppShell client={runtime.client} runs={runtime.runs} identity={identity} logOut={logOut} available={available}>
        <Suspense fallback={<ScreenLoading label={intl.formatMessage({ id: 'loading' })} />}>
          <Routes>
            <Route path="/chat/:conversationId?" element={<Chat {...runtime} profile={identity.profile} logOut={logOut} />} />
            <Route path="/agents/:id?" element={<Agents client={runtime.client} identity={identity} logOut={logOut} />} />
            <Route path="/skills/:id?" element={<Skills client={runtime.client} identity={identity} logOut={logOut} />} />
            <Route path="/connectors/:id?" element={<Connectors client={runtime.client} identity={identity} logOut={logOut} />} />
            <Route path="/documents/:id?" element={<Documents client={runtime.client} runs={runtime.runs} identity={identity} logOut={logOut} />} />
            <Route path="/calendar/*" element={<Calendar client={runtime.client} identity={identity} />} />
            <Route path="/admin/*" element={admin ? <Admin client={runtime.client} identity={identity} /> : <Navigate to="/chat" replace />} />
            <Route path="/settings/*" element={<Settings client={runtime.client} identity={identity} sections={sections} />} />
            <Route path="*" element={<Navigate to="/chat" replace />} />
          </Routes>
        </Suspense>
      </AppShell>
      <Suspense fallback={null}><ConsentGate client={runtime.client} /></Suspense>
    </QueryClientProvider>
  );
}
