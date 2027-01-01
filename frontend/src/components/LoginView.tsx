'use client';
import { useState, useEffect } from 'react';
import { Wheat, ArrowRight, Eye, EyeOff, MailCheck } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../lib/authContext';

const headings = {
  login: 'Welcome back',
  signup: 'Create your workspace',
  recover: 'Request a new link',
  verify: 'Verify your email',
  invite: 'Join your team',
  reset: 'Reset your password',
  sent: 'Check your inbox',
};
type Mode = keyof typeof headings;
export function LoginView() {
  const { login } = useAuth();
  const [mode, set] = useState<Mode>('login');
  const [email, address] = useState('');
  const [token, store] = useState('');
  const [busy, wait] = useState(false);
  const [error, warn] = useState('');
  const [shown, reveal] = useState(false);
  const redeem = ['verify', 'invite', 'reset'].includes(mode);
  function go(m: Mode) {
    set(m);
    warn('');
    reveal(false);
  }
  useEffect(() => {
    const hit = location.hash.match(/^#(verify|invite|reset)=([a-f0-9]{64})$/);
    if (hit) {
      store(hit[2]);
      go(hit[1] as Mode);
      history.replaceState(null, '', location.pathname);
    }
  }, []);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    wait(true);
    warn('');
    const data = new FormData(e.currentTarget);
    const password = String(data.get('password') || '');
    try {
      if (mode === 'signup') {
        await api.auth.register({
          name: String(data.get('name')),
          organization: String(data.get('organization')),
          email,
        });
        go('sent');
        return;
      }
      if (mode === 'recover') {
        await api.auth.recover(email);
        go('sent');
        return;
      }
      let target = email;
      if (redeem) {
        if (password !== data.get('confirm')) throw Error('Passwords must match.');
        target = (await api.auth.redeem(token, password)).data.email;
        address(target);
        go('login');
      }
      const result = await login({ email: target, password });
      if (!result.success) warn(result.error || 'Sign in failed');
    } catch (e) {
      warn((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <main className="entry">
      <aside>
        <div className="brand">
          <Wheat /> AgriFarm
        </div>
        <div>
          <p className="eyebrow">Farm management</p>
          <h1>
            From the first seed
            <br />
            to the final sale.
          </h1>
          <p>Plan your season, follow each harvest and keep your team working from the same records.</p>
        </div>
        <svg viewBox="0 0 640 340" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
          <circle cx="444" cy="136" r="82" fill="#f7ce79" />
          <path d="M0 138 Q130 86 318 170 T640 98 V340H0Z" fill="#98ad7b" />
          <path d="M0 191 Q186 103 410 200 T640 145 V340H0Z" fill="#587e5c" />
          <g fill="#153e34">
            {[78, 105, 142, 560, 592].map((x, i) => (
              <ellipse key={x} cx={x} cy={145 + (i % 2) * 14} rx="10" ry={45 - (i % 2) * 15} />
            ))}
          </g>
          <path d="M0 178 Q240 137 640 325 V340H0Z" fill="#c6d889" />
          <path d="M0 340 Q244 171 640 163 V340Z" fill="#2b624d" />
          {Array.from({ length: 9 }, (_, i) => (
            <path
              key={i}
              d={`M${60 + i * 95} 370 Q${210 + i * 53} 219 620 166`}
              stroke="#91b16f"
              fill="none"
              strokeWidth="6"
            />
          ))}
          <path d="M0 257Q148 241 412 340H0Z" fill="#153e34" />
        </svg>
      </aside>
      <section>
        <div className="brand lg:hidden!">
          <Wheat /> AgriFarm
        </div>
        {mode === 'sent' && <MailCheck size={42} className="text-emerald-800 mb-5" />}
        <h2>{headings[mode]}</h2>
        <p>
          {mode === 'sent'
            ? 'Check your email for a single-use link. Open it within 30 minutes. Already signed up? Sign in or request another link.'
            : mode === 'signup'
              ? 'We’ll email a link to verify your address and set a password.'
              : mode === 'recover'
                ? 'Enter your email for a new verification, invitation or password reset link.'
                : redeem
                  ? 'Choose a password with at least 10 characters.'
                  : 'Sign in to your farm workspace.'}
        </p>
        {error && (
          <p role="alert" className="text-red-700!">
            {error}
          </p>
        )}
        {mode !== 'sent' && (
          <form key={mode} onSubmit={submit}>
            {mode === 'signup' && (
              <>
                <label>
                  Your name
                  <input name="name" autoComplete="name" required minLength={2} maxLength={100} />
                </label>
                <label>
                  Farm or business name
                  <input
                    name="organization"
                    autoComplete="organization"
                    minLength={2}
                    maxLength={120}
                    required
                  />
                </label>
              </>
            )}
            {!redeem && (
              <label>
                Email address
                <input
                  type="email"
                  value={email}
                  autoComplete="email"
                  required
                  onChange={(e) => address(e.target.value)}
                  placeholder="you@example.com"
                />
              </label>
            )}
            {(mode === 'login' || redeem) && (
              <div className="relative">
                <label>
                  Password
                  <input
                    type={shown ? 'text' : 'password'}
                    name="password"
                    required
                    autoComplete={redeem ? 'new-password' : 'current-password'}
                    minLength={redeem ? 10 : 1}
                  />
                </label>
                <button
                  type="button"
                  aria-label="Toggle password visibility"
                  onClick={() => reveal(!shown)}
                  className="absolute right-4 bottom-4"
                >
                  {shown ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
            )}
            {redeem && (
              <label>
                Confirm password
                <input type="password" name="confirm" required autoComplete="new-password" />
              </label>
            )}
            <button type="submit" disabled={busy}>
              {busy
                ? 'Please wait…'
                : mode === 'login'
                  ? 'Sign in'
                  : redeem
                    ? 'Set password and sign in'
                    : 'Email me a link'}
              <ArrowRight size={17} />
            </button>
          </form>
        )}
        <footer>
          {mode === 'login' ? (
            <button onClick={() => go('signup')}>Create a workspace</button>
          ) : (
            <button onClick={() => go('login')}>Back to sign in</button>
          )}
          {mode !== 'recover' && (
            <button onClick={() => go('recover')}>
              {mode === 'login' ? 'Forgot password?' : 'Request another link'}
            </button>
          )}
        </footer>
      </section>
    </main>
  );
}
