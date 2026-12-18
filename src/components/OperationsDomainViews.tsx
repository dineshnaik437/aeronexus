import React, { useEffect, useState } from 'react';
import { QrCode, Send, X, ExternalLink, AlertTriangle } from 'lucide-react';
import type { AirportCode, BaggageRecord, CrewRecord, GateRecord, PassengerRecord } from '../shared/types';
import { apiFetch } from '../lib/api';

/* ==================== PASSENGERS & QR CHECK-IN VIEW ==================== */

interface PassengersViewProps {
  selectedAirport: AirportCode | 'ALL';
  onOpenCheckinToken: (token: string) => void;
}

interface QrPayload {
  passenger_ref: string;
  booking_ref: string;
  flight_number: string;
  token: string;
  expires_at: string;
  checkin_path: string;
  qr_data_url: string;
}

export const PassengersView: React.FC<PassengersViewProps> = ({
  selectedAirport,
  onOpenCheckinToken,
}) => {
  const [passengers, setPassengers] = useState<PassengerRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeQr, setActiveQr] = useState<QrPayload | null>(null);
  const [notifyFeedback, setNotifyFeedback] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const qs = selectedAirport === 'ALL' ? '' : `?airport=${selectedAirport}`;
      const res = await apiFetch<{ passengers: PassengerRecord[] }>(`/api/passengers${qs}`);
      setPassengers(res.passengers);
    } catch {
      // Unauthorized responses redirect via api.ts handler
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [selectedAirport]);

  const handleGenerateQr = async (paxId: number) => {
    setBusyId(paxId);
    setNotifyFeedback(null);
    try {
      const qr = await apiFetch<QrPayload>(`/api/passengers/${paxId}/qr`, { method: 'POST' });
      setActiveQr(qr);
      load();
    } catch (err) {
      setNotifyFeedback(err instanceof Error ? err.message : 'Unable to generate QR code.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSendWhatsApp = async (pax: PassengerRecord) => {
    setBusyId(pax.id);
    setNotifyFeedback(null);
    try {
      const res = await apiFetch<{ channel: string; deliveryStatus: string; duplicateSkipped: boolean }>(
        '/api/notifications/send',
        {
          method: 'POST',
          body: JSON.stringify({
            passenger_id: pax.id,
            template_type: pax.rebooking_status === 'RECOMMENDED' ? 'REBOOKING' : 'DELAY',
            message_body: `[AeroNexus Sandbox] Update for ${pax.passenger_ref} (PNR ${pax.booking_ref}) on ${pax.flight_number}: Status is ${pax.passenger_status}. Check AeroNexus QR link for boarding updates.`,
          }),
        }
      );
      setNotifyFeedback(
        res.duplicateSkipped
          ? `Duplicate notification suppressed for ${pax.passenger_ref}.`
          : `Sent ${res.channel} advisory to ${pax.passenger_ref} (${res.deliveryStatus}).`
      );
      load();
    } catch (err) {
      setNotifyFeedback(err instanceof Error ? err.message : 'Notification failed.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="text-xs text-slate-400 flex flex-wrap items-center justify-between gap-2">
        <span>
          Privacy-minimized manifest · Masked passenger references only · WhatsApp notifications run in safe Sandbox Mode
        </span>
        <span className="font-mono-tabular">{passengers.length} passengers</span>
      </div>

      {notifyFeedback && (
        <div className="p-3 rounded-md bg-sky-950/50 border border-sky-800/70 text-xs text-sky-200">
          {notifyFeedback}
        </div>
      )}

      <div className="bg-[#111827] border border-slate-800 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="py-3 px-4 font-medium">Passenger Ref</th>
                <th className="py-3 px-4 font-medium">Booking PNR</th>
                <th className="py-3 px-4 font-medium">Flight</th>
                <th className="py-3 px-4 font-medium">Connection</th>
                <th className="py-3 px-4 font-medium">Assistance</th>
                <th className="py-3 px-4 font-medium">Status</th>
                <th className="py-3 px-4 font-medium">Rebooking</th>
                <th className="py-3 px-4 font-medium">WhatsApp</th>
                <th className="py-3 px-4 font-medium">Check-In</th>
                <th className="py-3 px-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {loading ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-slate-400">
                    Loading passenger manifest...
                  </td>
                </tr>
              ) : (
                passengers.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-800/30">
                    <td className="py-2.5 px-4 font-mono-tabular font-semibold text-white">{p.passenger_ref}</td>
                    <td className="py-2.5 px-4 font-mono-tabular text-slate-300">{p.booking_ref}</td>
                    <td className="py-2.5 px-4 font-mono-tabular text-slate-200">
                      {p.flight_number} · {p.airport_code}
                    </td>
                    <td className="py-2.5 px-4 font-mono-tabular text-slate-300">
                      {p.connecting_flight ? `${p.connecting_flight} (${p.connection_minutes}m)` : 'Direct'}
                    </td>
                    <td className="py-2.5 px-4 text-slate-300">{p.assistance_type}</td>
                    <td
                      className={`py-2.5 px-4 font-medium ${
                        p.passenger_status === 'AFFECTED' ? 'text-amber-400' : 'text-emerald-400'
                      }`}
                    >
                      {p.passenger_status}
                    </td>
                    <td className="py-2.5 px-4 text-slate-300">{p.rebooking_status.replace('_', ' ')}</td>
                    <td
                      className={`py-2.5 px-4 font-medium ${
                        p.notification_status === 'SENT'
                          ? 'text-emerald-400'
                          : p.notification_status === 'PENDING'
                            ? 'text-amber-400'
                            : 'text-slate-500'
                      }`}
                    >
                      {p.notification_status}
                    </td>
                    <td className="py-2.5 px-4 text-slate-300">{p.checkin_status.replace('_', ' ')}</td>
                    <td className="py-2.5 px-4 text-right space-x-3 whitespace-nowrap">
                      <button
                        onClick={() => handleGenerateQr(p.id)}
                        disabled={busyId === p.id}
                        className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300"
                      >
                        <QrCode className="w-3.5 h-3.5" />
                        QR
                      </button>
                      <button
                        onClick={() => handleSendWhatsApp(p)}
                        disabled={busyId === p.id}
                        className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300"
                      >
                        <Send className="w-3.5 h-3.5" />
                        Notify
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* QR Code Check-In Modal */}
      {activeQr && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#111827] border border-slate-700 rounded-lg p-6">
            <div className="flex items-center justify-between pb-4 border-b border-slate-800">
              <div className="font-display font-semibold text-white">
                Check-In QR · {activeQr.passenger_ref}
              </div>
              <button onClick={() => setActiveQr(null)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="mt-5 flex flex-col items-center">
              <img
                src={activeQr.qr_data_url}
                alt={`QR check-in code for ${activeQr.passenger_ref}`}
                className="w-52 h-52 rounded-md bg-white p-2"
              />
              <div className="mt-4 text-center space-y-1 text-xs">
                <div className="font-mono-tabular text-white font-semibold">
                  {activeQr.flight_number} · PNR {activeQr.booking_ref}
                </div>
                <div className="font-mono-tabular text-slate-400">
                  Expires {new Date(activeQr.expires_at).toLocaleTimeString()} · Single-use token
                </div>
              </div>
              <button
                onClick={() => {
                  const tok = activeQr.token;
                  setActiveQr(null);
                  onOpenCheckinToken(tok);
                }}
                className="mt-5 w-full py-2 px-4 bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium rounded-md inline-flex items-center justify-center gap-1.5"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Open Demo Check-In Page
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

/* ==================== GATES VIEW ==================== */

export const GatesView: React.FC<{ selectedAirport: AirportCode | 'ALL' }> = ({ selectedAirport }) => {
  const [gates, setGates] = useState<GateRecord[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    const qs = selectedAirport === 'ALL' ? '' : `?airport=${selectedAirport}`;
    apiFetch<{ gates: GateRecord[] }>(`/api/gates${qs}`)
      .then((res) => setGates(res.gates))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [selectedAirport]);

  return (
    <div className="bg-[#111827] border border-slate-800 rounded-lg overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
        <h3 className="text-sm font-display font-semibold text-white">Terminal Gate Allocation & Conflicts</h3>
        <span className="text-xs font-mono-tabular text-slate-400">{gates.length} gates</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-slate-800 text-slate-400">
              <th className="py-3 px-4 font-medium">Gate</th>
              <th className="py-3 px-4 font-medium">Airport</th>
              <th className="py-3 px-4 font-medium">Terminal</th>
              <th className="py-3 px-4 font-medium">Current Assignment</th>
              <th className="py-3 px-4 font-medium">Availability</th>
              <th className="py-3 px-4 font-medium">Aircraft Compatibility</th>
              <th className="py-3 px-4 font-medium text-right">Turnaround</th>
              <th className="py-3 px-4 font-medium">Conflict Check</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {loading ? (
              <tr>
                <td colSpan={8} className="py-10 text-center text-slate-400">
                  Loading gates...
                </td>
              </tr>
            ) : (
              gates.map((g) => (
                <tr key={g.id} className="hover:bg-slate-800/30">
                  <td className="py-3 px-4 font-mono-tabular font-semibold text-white">{g.gate_number}</td>
                  <td className="py-3 px-4 font-mono-tabular text-slate-300">{g.airport_code}</td>
                  <td className="py-3 px-4 font-mono-tabular text-slate-300">{g.terminal}</td>
                  <td className="py-3 px-4 font-mono-tabular text-sky-400">
                    {g.current_flight_number || 'Unassigned'}
                  </td>
                  <td
                    className={`py-3 px-4 font-medium ${
                      g.status === 'AVAILABLE'
                        ? 'text-emerald-400'
                        : g.status === 'MAINTENANCE'
                          ? 'text-red-400'
                          : 'text-amber-400'
                    }`}
                  >
                    {g.status}
                  </td>
                  <td className="py-3 px-4 text-slate-300">{g.compatible_classes}</td>
                  <td className="py-3 px-4 font-mono-tabular text-right text-slate-300">
                    {g.turnaround_minutes} min
                  </td>
                  <td className={`py-3 px-4 font-medium ${g.has_conflict ? 'text-red-400' : 'text-emerald-400'}`}>
                    {g.has_conflict ? g.conflict_detail : 'Clear'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};

/* ==================== BAGGAGE VIEW ==================== */

export const BaggageView: React.FC<{ selectedAirport: AirportCode | 'ALL' }> = ({ selectedAirport }) => {
  const [baggage, setBaggage] = useState<BaggageRecord[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    const qs = selectedAirport === 'ALL' ? '' : `?airport=${selectedAirport}`;
    apiFetch<{ baggage: BaggageRecord[] }>(`/api/baggage${qs}`)
      .then((res) => setBaggage(res.baggage))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [selectedAirport]);

  return (
    <div className="space-y-4">
      <div className="text-xs text-amber-300/90 flex items-center gap-2">
        <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
        Simulated Baggage Handling System dataset (academic demonstration — clearly labelled non-live BHS records).
      </div>
      <div className="bg-[#111827] border border-slate-800 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="py-3 px-4 font-medium">Baggage Ref</th>
                <th className="py-3 px-4 font-medium">Flight</th>
                <th className="py-3 px-4 font-medium">Passenger Ref</th>
                <th className="py-3 px-4 font-medium">Handling Status</th>
                <th className="py-3 px-4 font-medium">Transfer</th>
                <th className="py-3 px-4 font-medium">Special Flag</th>
                <th className="py-3 px-4 font-medium text-right">Weight</th>
                <th className="py-3 px-4 font-medium">Disruption Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {loading ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-400">
                    Loading simulated baggage records...
                  </td>
                </tr>
              ) : (
                baggage.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-800/30">
                    <td className="py-2.5 px-4 font-mono-tabular font-semibold text-white">{b.baggage_ref}</td>
                    <td className="py-2.5 px-4 font-mono-tabular text-slate-200">
                      {b.flight_number} · {b.airport_code}
                    </td>
                    <td className="py-2.5 px-4 font-mono-tabular text-slate-300">{b.passenger_ref}</td>
                    <td className="py-2.5 px-4 text-slate-300">{b.handling_status.replace(/_/g, ' ')}</td>
                    <td className="py-2.5 px-4 font-mono-tabular text-sky-400">
                      {b.is_transfer ? b.transfer_flight : 'Local'}
                    </td>
                    <td className="py-2.5 px-4 text-amber-300">{b.special_handling || '—'}</td>
                    <td className="py-2.5 px-4 font-mono-tabular text-right text-slate-300">{b.weight_kg} kg</td>
                    <td
                      className={`py-2.5 px-4 font-medium ${
                        b.disruption_status === 'TRANSFER_AT_RISK'
                          ? 'text-red-400'
                          : b.disruption_status === 'DELAYED_HOLD'
                            ? 'text-amber-400'
                            : 'text-emerald-400'
                      }`}
                    >
                      {b.disruption_status.replace(/_/g, ' ')}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

/* ==================== CREW VIEW ==================== */

export const CrewView: React.FC<{ selectedAirport: AirportCode | 'ALL' }> = ({ selectedAirport }) => {
  const [crew, setCrew] = useState<Array<CrewRecord & { projected_duty_hours?: number }>>([]);
  const [disclaimer, setDisclaimer] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    const qs = selectedAirport === 'ALL' ? '' : `?airport=${selectedAirport}`;
    apiFetch<{ crew: Array<CrewRecord & { projected_duty_hours?: number }>; regulatory_disclaimer: string }>(
      `/api/crew${qs}`
    )
      .then((res) => {
        setCrew(res.crew);
        setDisclaimer(res.regulatory_disclaimer);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [selectedAirport]);

  return (
    <div className="space-y-4">
      {disclaimer && (
        <div className="text-xs text-slate-400">
          Governance Note: {disclaimer}
        </div>
      )}
      <div className="bg-[#111827] border border-slate-800 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="py-3 px-4 font-medium">Crew ID</th>
                <th className="py-3 px-4 font-medium">Role</th>
                <th className="py-3 px-4 font-medium">Base</th>
                <th className="py-3 px-4 font-medium">Assigned Flight</th>
                <th className="py-3 px-4 font-medium">Availability</th>
                <th className="py-3 px-4 font-medium text-right">Current Duty</th>
                <th className="py-3 px-4 font-medium text-right">Projected / Cap</th>
                <th className="py-3 px-4 font-medium">Duty-Time Risk</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {loading ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-400">
                    Loading crew roster...
                  </td>
                </tr>
              ) : (
                crew.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-800/30">
                    <td className="py-3 px-4 font-mono-tabular font-semibold text-white">{c.crew_code}</td>
                    <td className="py-3 px-4 text-slate-200">{c.role.replace(/_/g, ' ')}</td>
                    <td className="py-3 px-4 font-mono-tabular text-slate-300">{c.airport_code}</td>
                    <td className="py-3 px-4 font-mono-tabular text-sky-400">
                      {c.assigned_flight_number || 'Standby Pool'}
                    </td>
                    <td
                      className={`py-3 px-4 font-medium ${
                        c.availability_status === 'STANDBY' ? 'text-emerald-400' : 'text-slate-300'
                      }`}
                    >
                      {c.availability_status}
                    </td>
                    <td className="py-3 px-4 font-mono-tabular text-right text-slate-300">
                      {c.current_duty_hours.toFixed(1)} h
                    </td>
                    <td className="py-3 px-4 font-mono-tabular text-right text-white">
                      {(c.projected_duty_hours ?? c.current_duty_hours).toFixed(1)} / {c.max_duty_hours.toFixed(1)} h
                    </td>
                    <td
                      className={`py-3 px-4 font-medium ${
                        c.duty_risk_level === 'EXCEEDED'
                          ? 'text-red-400'
                          : c.duty_risk_level === 'APPROACHING'
                            ? 'text-amber-400'
                            : 'text-emerald-400'
                      }`}
                    >
                      {c.duty_risk_level || 'NOMINAL'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
