import React, { useEffect, useState } from 'react';
import { Download, Printer, UserPlus } from 'lucide-react';
import type { AuthUser } from '../shared/types';
import { apiFetch, downloadCsvReport } from '../lib/api';

const REPORT_TABS = [
  { id: 'daily', label: 'Daily Disruptions' },
  { id: 'airport', label: 'Airport-Wise' },
  { id: 'flight', label: 'Flight-Wise' },
  { id: 'agents', label: 'Agent Executions' },
  { id: 'recovery', label: 'Recovery Performance' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'audit', label: 'Audit Trail' },
];

export const ReportsView: React.FC<{ currentUser: AuthUser }> = ({ currentUser }) => {
  const [reportType, setReportType] = useState('daily');
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [generatedAt, setGeneratedAt] = useState('');
  const [loading, setLoading] = useState(true);
  const [reportError, setReportError] = useState<string | null>(null);

  // Optional Admin user management
  const [newUsername, setNewUsername] = useState('');
  const [newDisplay, setNewDisplay] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'operations' | 'admin'>('operations');
  const [userMsg, setUserMsg] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setReportError(null);
    apiFetch<{ rows: Array<Record<string, unknown>>; generated_at: string }>(
      `/api/reports?type=${encodeURIComponent(reportType)}`
    )
      .then((res) => {
        setRows(res.rows);
        setGeneratedAt(res.generated_at);
      })
      .catch((err) => setReportError(err instanceof Error ? err.message : 'Unable to load report.'))
      .finally(() => setLoading(false));
  }, [reportType]);

  const handleExportCsv = async () => {
    setReportError(null);
    try {
      await downloadCsvReport(reportType);
    } catch (err) {
      setReportError(err instanceof Error ? err.message : 'Unable to export CSV report.');
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setUserMsg(null);
    try {
      await apiFetch('/api/auth/users', {
        method: 'POST',
        body: JSON.stringify({
          username: newUsername.trim(),
          display_name: newDisplay.trim(),
          password: newPassword,
          role: newRole,
        }),
      });
      setUserMsg(`Created ${newRole} account "${newUsername.trim()}".`);
      setNewUsername('');
      setNewDisplay('');
      setNewPassword('');
    } catch (err) {
      setUserMsg(err instanceof Error ? err.message : 'Unable to create user.');
    }
  };

  const columns = rows.length > 0 ? Object.keys(rows[0]) : [];

  return (
    <div className="space-y-8">
      {/* Report Selector & Export Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 no-print">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-[#111827] border border-slate-800 rounded-md">
          {REPORT_TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setReportType(t.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                reportType === t.id ? 'bg-sky-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={handleExportCsv}
            className="px-3.5 py-2 bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            onClick={() => window.print()}
            className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5" />
            Print / PDF
          </button>
        </div>
      </div>

      {reportError && (
        <div className="p-3 rounded-md bg-red-950/50 border border-red-800/70 text-xs text-red-200 no-print">
          {reportError}
        </div>
      )}

      {/* Report Data Grid */}
      <div className="bg-[#111827] border border-slate-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-display font-semibold text-white">
              AeroNexus Operational Report — {REPORT_TABS.find((t) => t.id === reportType)?.label}
            </h3>
            {generatedAt && (
              <div className="mt-0.5 text-xs font-mono-tabular text-slate-400">
                Generated {new Date(generatedAt).toLocaleString()} · {rows.length} rows
              </div>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          {loading ? (
            <div className="p-10 text-center text-xs text-slate-400">Generating report...</div>
          ) : rows.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-400">No records found for this report category.</div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  {columns.map((col) => (
                    <th key={col} className="py-2.5 px-4 font-medium whitespace-nowrap">
                      {col.replace(/_/g, ' ')}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {rows.map((row, idx) => (
                  <tr key={idx} className="hover:bg-slate-800/30">
                    {columns.map((col) => (
                      <td key={col} className="py-2.5 px-4 font-mono-tabular text-slate-200 max-w-xs truncate">
                        {row[col] === null || row[col] === undefined ? '—' : String(row[col])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Admin Role Provisioning Section */}
      {currentUser.role === 'admin' && (
        <section className="bg-[#111827] border border-slate-800 rounded-lg p-6 no-print">
          <div className="flex items-center gap-2 text-sm font-display font-semibold text-white">
            <UserPlus className="w-4 h-4 text-sky-400" />
            Role-Based Access Provisioning (Admin Only)
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Create additional Operations Officer or Administrator accounts to verify role-based recovery approval restrictions.
          </p>

          <form onSubmit={handleCreateUser} className="mt-4 grid grid-cols-1 md:grid-cols-5 gap-3">
            <input
              type="text"
              required
              minLength={3}
              placeholder="Username"
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
              className="px-3 py-2 bg-[#0B1120] border border-slate-700 rounded-md text-xs text-white"
            />
            <input
              type="text"
              required
              minLength={2}
              placeholder="Display Name"
              value={newDisplay}
              onChange={(e) => setNewDisplay(e.target.value)}
              className="px-3 py-2 bg-[#0B1120] border border-slate-700 rounded-md text-xs text-white"
            />
            <input
              type="password"
              required
              minLength={8}
              placeholder="Password (8+ chars)"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="px-3 py-2 bg-[#0B1120] border border-slate-700 rounded-md text-xs text-white"
            />
            <select
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as 'operations' | 'admin')}
              className="px-3 py-2 bg-[#0B1120] border border-slate-700 rounded-md text-xs text-white"
            >
              <option value="operations">Operations User</option>
              <option value="admin">Administrator</option>
            </select>
            <button
              type="submit"
              className="px-4 py-2 bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium rounded-md whitespace-nowrap"
            >
              Add Operator
            </button>
          </form>
          {userMsg && <div className="mt-3 text-xs text-sky-300">{userMsg}</div>}
        </section>
      )}
    </div>
  );
};
