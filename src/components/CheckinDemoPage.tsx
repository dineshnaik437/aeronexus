import React, { useEffect, useState } from 'react';
import { CheckCircle2, AlertTriangle, QrCode, ArrowLeft } from 'lucide-react';
import { apiFetch } from '../lib/api';

interface CheckinDemoPageProps {
  token: string;
  onBackToApp: () => void;
}

interface InspectionResponse {
  valid: boolean;
  reason?: string;
  passenger?: {
    passenger_ref: string;
    booking_ref: string;
    flight_number: string;
    origin_code: string;
    destination_code: string;
    estimated_departure: string;
    gate_number: string | null;
    checkin_status: string;
    expires_at: string;
    already_used: boolean;
  };
}

export const CheckinDemoPage: React.FC<CheckinDemoPageProps> = ({ token, onBackToApp }) => {
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<InspectionResponse | null>(null);
  const [confirmMsg, setConfirmMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [redeeming, setRedeeming] = useState(false);

  const loadToken = () => {
    setLoading(true);
    apiFetch<InspectionResponse>(`/api/checkin/${encodeURIComponent(token)}`)
      .then((res) => setData(res))
      .catch((err) => setErrorMsg(err instanceof Error ? err.message : 'Check-in token not found.'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadToken();
  }, [token]);

  const handleConfirm = async () => {
    setRedeeming(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ success: boolean; message: string }>(
        `/api/checkin/${encodeURIComponent(token)}/confirm`,
        { method: 'POST' }
      );
      setConfirmMsg(res.message);
      loadToken();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not complete check-in.');
    } finally {
      setRedeeming(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B1120] text-slate-100 flex items-center justify-center p-6">
      <div className="w-full max-w-lg bg-[#111827] border border-slate-800 rounded-lg p-8">
        <div className="flex items-center justify-between pb-5 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <QrCode className="w-5 h-5 text-sky-400" />
            <span className="font-display font-semibold text-white">AeroNexus QR Check-In</span>
          </div>
          <span className="text-xs text-slate-400">Local Academic Demo</span>
        </div>

        {loading ? (
          <div className="py-12 text-center text-sm text-slate-400">Validating check-in token...</div>
        ) : !data?.passenger ? (
          <div className="py-8 space-y-4">
            <div className="flex items-start gap-3 text-red-300 text-sm">
              <AlertTriangle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
              <span>{errorMsg || data?.reason || 'Invalid or expired check-in QR token.'}</span>
            </div>
          </div>
        ) : (
          <div className="mt-6 space-y-6">
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <div className="text-xs text-slate-400">Passenger Reference</div>
                <div className="mt-1 font-mono-tabular font-semibold text-white">
                  {data.passenger.passenger_ref}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-400">Booking Reference</div>
                <div className="mt-1 font-mono-tabular font-semibold text-white">
                  {data.passenger.booking_ref}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-400">Flight & Route</div>
                <div className="mt-1 font-mono-tabular text-white">
                  {data.passenger.flight_number} · {data.passenger.origin_code} → {data.passenger.destination_code}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-400">Gate / Status</div>
                <div className="mt-1 font-mono-tabular text-white">
                  {data.passenger.gate_number || 'TBD'} · {data.passenger.checkin_status}
                </div>
              </div>
              <div className="col-span-2">
                <div className="text-xs text-slate-400">Token Expiration</div>
                <div className="mt-1 font-mono-tabular text-xs text-slate-300">
                  {new Date(data.passenger.expires_at).toLocaleString()}
                </div>
              </div>
            </div>

            {confirmMsg && (
              <div className="p-3.5 rounded-md bg-emerald-950/50 border border-emerald-800/70 text-xs text-emerald-200 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>{confirmMsg}</span>
              </div>
            )}

            {errorMsg && (
              <div className="p-3.5 rounded-md bg-red-950/50 border border-red-800/70 text-xs text-red-200 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            {data.valid ? (
              <button
                onClick={handleConfirm}
                disabled={redeeming}
                className="w-full py-2.5 px-4 bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white text-sm font-medium rounded-md transition-colors"
              >
                {redeeming ? 'Confirming Check-In...' : 'Confirm Demonstration Check-In'}
              </button>
            ) : (
              <div className="p-3.5 rounded-md bg-amber-950/40 border border-amber-800/60 text-xs text-amber-200">
                {data.reason || 'Token has already been redeemed or expired.'}
              </div>
            )}
          </div>
        )}

        <div className="mt-8 pt-5 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
          <span>Simulated check-in only — not connected to live DCS.</span>
          <button
            onClick={onBackToApp}
            className="text-sky-400 hover:text-sky-300 inline-flex items-center gap-1 whitespace-nowrap"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Command Centre
          </button>
        </div>
      </div>
    </div>
  );
};
