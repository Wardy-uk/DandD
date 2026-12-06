import { useEffect, useId, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { BASE, OFFLINE_MESSAGE, api } from './api.ts';
import type { Player } from './api.ts';

const USERNAME_RE = /^[A-Za-z0-9_-]{3,20}$/;

/** "/quest/invite/<token>" (with or without the prefix) -> token; anything else -> null. */
function inviteToken(pathname: string): string | null {
  const rest = pathname.startsWith(BASE) ? pathname.slice(BASE.length) : pathname.replace(/^\/+/, '');
  const m = /^invite\/([A-Za-z0-9_-]+)\/?$/.exec(rest);
  return m ? m[1] : null;
}

export function App() {
  const [path, setPath] = useState(() => window.location.pathname);
  const [me, setMe] = useState<Player | 'loading' | 'signed_out' | 'offline'>('loading');

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const loadMe = async () => {
    setMe('loading');
    const r = await api<{ player: Player }>('GET', 'me');
    if (r.status === 200 && r.data?.player) setMe(r.data.player);
    else if (r.status === 0) setMe('offline');
    else setMe('signed_out');
  };

  useEffect(() => {
    void loadMe();
  }, []);

  const goHome = (player: Player) => {
    window.history.replaceState(null, '', BASE);
    setPath(BASE);
    setMe(player);
  };

  const token = inviteToken(path);
  if (token) return <InvitePage token={token} onDone={goHome} />;

  if (me === 'loading') {
    return (
      <AuthLayout>
        <p className="muted" role="status">
          Opening the gates...
        </p>
      </AuthLayout>
    );
  }
  if (me === 'offline') {
    return (
      <AuthLayout>
        <p className="error" role="alert">
          {OFFLINE_MESSAGE}
        </p>
        <button type="button" className="button" onClick={() => void loadMe()}>
          Try again
        </button>
      </AuthLayout>
    );
  }
  if (me === 'signed_out') return <LoginPage onSignedIn={setMe} />;
  return <HomePage player={me} onSignedOut={() => setMe('signed_out')} />;
}

function Wordmark({ size = 'large' }: { size?: 'large' | 'small' }) {
  return <span className={`wordmark wordmark-${size}`}>QUEST</span>;
}

function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth-layout">
      <section className="auth-hero" aria-label="Quest">
        <Wordmark />
        <p className="tagline">One shared world. Built only as you walk into it.</p>
      </section>
      <main className="auth-panel">{children}</main>
    </div>
  );
}

function Field(props: {
  label: string;
  type: 'text' | 'password';
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  invalid?: boolean;
  hint?: string;
  autoFocus?: boolean;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className="field">
      <label htmlFor={id}>{props.label}</label>
      <input
        id={id}
        type={props.type}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        autoComplete={props.autoComplete}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        autoFocus={props.autoFocus}
        required
        aria-invalid={props.invalid || undefined}
        aria-describedby={props.hint ? hintId : undefined}
      />
      {props.hint ? (
        <p className="hint" id={hintId}>
          {props.hint}
        </p>
      ) : null}
    </div>
  );
}

function ErrorText({ message }: { message: string | null }) {
  // Always rendered so screen readers announce changes to it.
  return (
    <p className="error" role="alert" aria-live="assertive">
      {message ?? ''}
    </p>
  );
}

function LoginPage({ onSignedIn }: { onSignedIn: (p: Player) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await api<{ player: Player }>('POST', 'login', { username, password });
    setBusy(false);
    if (r.status === 200 && r.data?.player) {
      onSignedIn(r.data.player);
      return;
    }
    if (r.status === 0) setError(OFFLINE_MESSAGE);
    else setError(r.data?.message ?? 'Something went wrong. Try again.');
  };

  return (
    <AuthLayout>
      <h1>Sign in</h1>
      <form onSubmit={submit} noValidate>
        <Field label="Username" type="text" value={username} onChange={setUsername} autoComplete="username" autoFocus />
        <Field label="Password" type="password" value={password} onChange={setPassword} autoComplete="current-password" />
        <ErrorText message={error} />
        <button type="submit" className="button" disabled={busy || username === '' || password === ''}>
          {busy ? 'Signing in...' : 'Sign in'}
        </button>
      </form>
      <p className="muted invite-only">Quest is invite-only. Ask Nick for an invite.</p>
    </AuthLayout>
  );
}

type InviteInfo = { kind: 'invite' } | { kind: 'reset'; username: string };
type InviteState =
  | { state: 'loading' }
  | { state: 'open'; info: InviteInfo }
  | { state: 'gone'; message: string; showSignIn: boolean }
  | { state: 'offline' };

const GONE: Record<string, { message: string; showSignIn: boolean }> = {
  not_found: { message: 'This link is not valid. Check you copied all of it, or ask Nick for a new one.', showSignIn: false },
  used: { message: 'This link has already been used. If that was you, sign in.', showSignIn: true },
  expired: { message: 'This link has expired. Ask Nick for a new one.', showSignIn: false },
  revoked: { message: 'This link has been cancelled. Ask Nick for a new one.', showSignIn: false },
};

function InvitePage({ token, onDone }: { token: string; onDone: (p: Player) => void }) {
  const [inv, setInv] = useState<InviteState>({ state: 'loading' });

  const load = async () => {
    setInv({ state: 'loading' });
    const r = await api<InviteInfo>('GET', `invite/${encodeURIComponent(token)}`);
    if (r.status === 200 && r.data) setInv({ state: 'open', info: r.data });
    else if (r.status === 0) setInv({ state: 'offline' });
    else if (r.status === 404) setInv({ state: 'gone', ...GONE.not_found });
    else setInv({ state: 'gone', ...(GONE[r.data?.error ?? ''] ?? GONE.not_found) });
  };

  useEffect(() => {
    void load();
  }, [token]);

  const signIn = () => {
    window.history.pushState(null, '', BASE);
    window.dispatchEvent(new PopStateEvent('popstate'));
  };

  if (inv.state === 'loading') {
    return (
      <AuthLayout>
        <p className="muted" role="status">
          Checking your link...
        </p>
      </AuthLayout>
    );
  }
  if (inv.state === 'offline') {
    return (
      <AuthLayout>
        <p className="error" role="alert">
          {OFFLINE_MESSAGE}
        </p>
        <button type="button" className="button" onClick={() => void load()}>
          Try again
        </button>
      </AuthLayout>
    );
  }
  if (inv.state === 'gone') {
    return (
      <AuthLayout>
        <h1>This link cannot be used</h1>
        <p role="alert">{inv.message}</p>
        {inv.showSignIn ? (
          <button type="button" className="button" onClick={signIn}>
            Go to sign in
          </button>
        ) : null}
      </AuthLayout>
    );
  }
  return <InviteForm token={token} info={inv.info} onDone={onDone} onGone={(error) => setInv({ state: 'gone', ...(GONE[error] ?? GONE.not_found) })} />;
}

function InviteForm(props: { token: string; info: InviteInfo; onDone: (p: Player) => void; onGone: (error: string) => void }) {
  const { info } = props;
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (info.kind === 'invite' && !USERNAME_RE.test(username)) {
      setError({ message: 'Username must be 3 to 20 characters: letters, numbers, _ or -.', field: 'username' });
      return;
    }
    const length = [...password].length;
    if (length < 10 || length > 200) {
      setError({ message: 'Password must be 10 to 200 characters.', field: 'password' });
      return;
    }
    if (password !== confirm) {
      setError({ message: 'The two passwords do not match.', field: 'confirm' });
      return;
    }
    setBusy(true);
    setError(null);
    const body = info.kind === 'invite' ? { username, password } : { password };
    const r = await api<{ player: Player }>('POST', `invite/${encodeURIComponent(props.token)}`, body);
    setBusy(false);
    if (r.status === 200 && r.data?.player) {
      props.onDone(r.data.player);
      return;
    }
    if (r.status === 0) setError({ message: OFFLINE_MESSAGE });
    else if (r.status === 404 || r.status === 410) props.onGone(r.status === 404 ? 'not_found' : (r.data?.error ?? 'not_found'));
    else setError({ message: r.data?.message ?? 'Something went wrong. Try again.', field: r.data?.field });
  };

  return (
    <AuthLayout>
      <h1>{info.kind === 'invite' ? "Create your adventurer's account" : `Set a new password for ${info.username}`}</h1>
      <form onSubmit={submit} noValidate>
        {info.kind === 'invite' ? (
          <Field
            label="Username"
            type="text"
            value={username}
            onChange={setUsername}
            autoComplete="username"
            invalid={error?.field === 'username'}
            hint="3 to 20 characters: letters, numbers, _ or -."
            autoFocus
          />
        ) : null}
        <Field
          label={info.kind === 'invite' ? 'Password' : 'New password'}
          type="password"
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          invalid={error?.field === 'password'}
          hint="At least 10 characters."
          autoFocus={info.kind === 'reset'}
        />
        <Field
          label="Confirm password"
          type="password"
          value={confirm}
          onChange={setConfirm}
          autoComplete="new-password"
          invalid={error?.field === 'confirm'}
        />
        <ErrorText message={error?.message ?? null} />
        <button type="submit" className="button" disabled={busy}>
          {busy ? 'Saving...' : info.kind === 'invite' ? 'Create account' : 'Set password'}
        </button>
      </form>
    </AuthLayout>
  );
}

function HomePage({ player, onSignedOut }: { player: Player; onSignedOut: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const signOut = async () => {
    setBusy(true);
    setError(null);
    const r = await api<{ ok: boolean }>('POST', 'logout');
    setBusy(false);
    if (r.status === 200) onSignedOut();
    else setError(r.status === 0 ? OFFLINE_MESSAGE : 'Could not sign out. Try again.');
  };

  return (
    <div className="app">
      <header className="topbar">
        <Wordmark size="small" />
        <div className="topbar-right">
          <span className="username">{player.username}</span>
          <button type="button" className="button button-quiet" onClick={() => void signOut()} disabled={busy}>
            Sign out
          </button>
        </div>
      </header>
      <main className="home">
        <ErrorText message={error} />
        <section className="panel welcome">
          <h1>Welcome, {player.username}.</h1>
          <p className="muted">The world is being built. Phase 1 (walking the world) is next.</p>
        </section>
      </main>
    </div>
  );
}
