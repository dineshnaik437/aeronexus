import React, { useEffect, useState } from 'react';
import { ShieldCheck, Lock, UserPlus, LogIn, AlertTriangle } from 'lucide-react';
import type { AuthUser } from '../shared/types';
import { apiFetch, setAuthToken } from '../lib/api';

interface AuthGateProps {
  onAuthenticated: (user: AuthUser) => void;
  sessionMessage?: string | null;
}

export const AuthGate: React.FC<AuthGateProps> = ({ onAuthenticated, sessionMessage }) => {
  const [checking, setChecking] = useState(true);
  const [initialized, setInitialized] = useState(true);
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('Chief Operations Administrator');
  const [createOpsAccount, setCreateOpsAccount] = useState(true);
  const [opsUsername, setOpsUsername] = useState('ops_officer');
  const [opsPassword, setOpsPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    apiFetch<{ initialized: boolean; envAdminConfigured: boolean }>('/api/auth/status')
      .then((res) => {
        setInitialized(res.initialized);
        if (!res.initialized) {
          setUsername('admin');
        }
      })
      .catch(() => setError('Unable to reach AeroNexus backend.'))
      .finally(() => setChecking(false));
  }, []);

  const handleSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError('Administrator password must be at least 8 characters.');
      return;
    }
    if (createOpsAccount && opsPassword.length < 8) {
      setError('Operations officer password must be at least 8 characters.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/setup', {
        method: 'POST',
        body: JSON.stringify({
          username: username.trim(),
          password,
          display_name: displayName.trim(),
          create_ops_account: createOpsAccount,
          ops_username: createOpsAccount ? opsUsername.trim() : undefined,
          ops_password: createOpsAccount ? opsPassword : undefined,
        }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Initialization failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: username.trim(), password }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid credentials.');
    } finally {
      setSubmitting(false);
    }
  };

  if (checking) {
    return (
      <div className="min-h-screen bg-[#0B1120] flex items-center justify-center p-6">
        <div className="text-sm text-slate-400">Connecting to AeroNexus Operations Control...</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0B1120] text-slate-100 flex flex-col lg:flex-row">
      {/* Left Context Panel */}
      <div className="lg:w-1/2 border-b lg:border-b-0 lg:border-r border-slate-800 bg-[#0E1629] p-8 lg:p-16 flex flex-col justify-between">
        <div>
          <div className="text-xl font-display font-bold tracking-tight text-white">AeroNexus</div>
          <p className="mt-2 text-xs text-slate-400">
            Airport Disruption Management · HYD / BOM / VTZ · Academic Decision-Support Platform
          </p>

          <div className="mt-12 max-w-lg">
            <h1 className="text-3xl lg:text-4xl font-display font-bold text-white leading-tight">
              Coordinated airport disruption recovery through six specialised agents.
            </h1>
            <p className="mt-4 text-sm text-slate-300 leading-relaxed">
              Monitor simulated digital-twin operations across Hyderabad, Mumbai, and Visakhapatnam.
              Detect cascading schedule, passenger, gate, baggage, and crew impacts—then review
              validated recovery recommendations with mandatory human approval.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 sm:grid-cols-2 gap-6 max-w-lg border-t border-slate-800 pt-8">
            <div>
              <div className="text-xs font-medium text-sky-400">Sequential Orchestration</div>
              <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                Flight Delay, Passenger, Gate, Baggage, Crew, and Resolution agents share structured state end-to-end.
              </p>
            </div>
            <div>
              <div className="text-xs font-medium text-sky-400">Human-in-the-Loop Governance</div>
              <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                Every recovery action requires explicit administrator authorization and writes an immutable audit trail.
              </p>
            </div>
          </div>
        </div>

        <div className="mt-12 pt-6 border-t border-slate-800/80 text-xs text-slate-500">
          Academic decision-support simulation only. Not a certified air traffic control or airline dispatch system.
        </div>
      </div>

      {/* Right Authentication / First-Run Claim Form */}
      <div className="lg:w-1/2 flex items-center justify-center p-8 lg:p-16">
        <div className="w-full max-w-md bg-[#111827] border border-slate-800 rounded-lg p-8">
          <div className="flex items-center gap-2.5 text-sky-400 mb-2">
            {initialized ? <Lock className="w-5 h-5" /> : <ShieldCheck className="w-5 h-5" />}
            <span className="text-xs font-medium">
              {initialized ? 'Operations Access Control' : 'First-Run Command Setup'}
            </span>
          </div>

          <h2 className="text-2xl font-display font-semibold text-white">
            {initialized ? 'Sign in to AeroNexus' : 'Initialize Administrator Account'}
          </h2>
          <p className="mt-1.5 text-sm text-slate-400">
            {initialized
              ? 'Authenticate with your administrator or operations officer credentials.'
              : 'No administrator credentials are configured yet. Create your initial admin account to lock and enter the command centre.'}
          </p>

          {sessionMessage && !error && (
            <div className="mt-5 p-3 rounded-md bg-amber-950/50 border border-amber-800/70 text-xs text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>{sessionMessage}</span>
            </div>
          )}

          {error && (
            <div className="mt-5 p-3 rounded-md bg-red-950/60 border border-red-800/70 text-xs text-red-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {!initialized ? (
            <form onSubmit={handleSetup} className="mt-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Admin Username</label>
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-[#0B1120] border border-slate-700 rounded-md text-sm text-white focus:outline-none focus:border-sky-500"
                  placeholder="admin"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Display Name</label>
                <input
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-[#0B1120] border border-slate-700 rounded-md text-sm text-white focus:outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Admin Password (min 8 characters)
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-[#0B1120] border border-slate-700 rounded-md text-sm text-white focus:outline-none focus:border-sky-500"
                  placeholder="Create a strong password"
                />
              </div>

              <div className="pt-3 border-t border-slate-800">
                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={createOpsAccount}
                    onChange={(e) => setCreateOpsAccount(e.target.checked)}
                    className="rounded border-slate-600 bg-[#0B1120] text-sky-500"
                  />
                  Also create an Operations Officer account (for RBAC testing)
                </label>
              </div>

              {createOpsAccount && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">Ops Username</label>
                    <input
                      type="text"
                      required
                      value={opsUsername}
                      onChange={(e) => setOpsUsername(e.target.value)}
                      className="w-full px-3 py-2 bg-[#0B1120] border border-slate-700 rounded-md text-sm text-white focus:outline-none focus:border-sky-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-400 mb-1">Ops Password (8+ chars)</label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={opsPassword}
                      onChange={(e) => setOpsPassword(e.target.value)}
                      className="w-full px-3 py-2 bg-[#0B1120] border border-slate-700 rounded-md text-sm text-white focus:outline-none focus:border-sky-500"
                      placeholder="Set ops password"
                    />
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full mt-2 px-4 py-2.5 bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white text-sm font-medium rounded-md transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
              >
                <UserPlus className="w-4 h-4" />
                {submitting ? 'Initializing...' : 'Claim Admin Account & Enter'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleLogin} className="mt-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Username</label>
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-[#0B1120] border border-slate-700 rounded-md text-sm text-white focus:outline-none focus:border-sky-500"
                  placeholder="Enter username"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">Password</label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-[#0B1120] border border-slate-700 rounded-md text-sm text-white focus:outline-none focus:border-sky-500"
                  placeholder="Enter password"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full mt-2 px-4 py-2.5 bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white text-sm font-medium rounded-md transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
              >
                <LogIn className="w-4 h-4" />
                {submitting ? 'Signing in...' : 'Sign In'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
