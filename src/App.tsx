import React, { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Map as MapIcon,
  Plane,
  AlertOctagon,
  GitBranch,
  ShieldCheck,
  Users,
  DoorOpen,
  Briefcase,
  UserCheck,
  FileBarChart,
  LogOut,
  Menu,
  X,
  Zap,
} from 'lucide-react';
import type { AirportCode, AuthUser, FlightRecord } from './shared/types';
import { apiFetch, setAuthToken, setUnauthorizedHandler } from './lib/api';
import { AuthGate } from './components/AuthGate';
import { CheckinDemoPage } from './components/CheckinDemoPage';
import { DashboardView, type DashboardPayload } from './components/DashboardView';
import { LiveMapView } from './components/LiveMapView';
import { FlightsView } from './components/FlightsView';
import { DisruptionsView } from './components/DisruptionsView';
import { AgentPipelineView } from './components/AgentPipelineView';
import { RecoveryCentreView } from './components/RecoveryCentreView';
import { BaggageView, CrewView, GatesView, PassengersView } from './components/OperationsDomainViews';
import { ReportsView } from './components/ReportsView';

type NavTab =
  | 'dashboard'
  | 'map'
  | 'flights'
  | 'disruptions'
  | 'agents'
  | 'recovery'
  | 'passengers'
  | 'gates'
  | 'baggage'
  | 'crew'
  | 'reports';

const NAV_ITEMS: Array<{ id: NavTab; label: string; group: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'dashboard', label: 'Command Overview', group: 'Operations', icon: LayoutDashboard },
  { id: 'map', label: 'Live Telemetry Map', group: 'Operations', icon: MapIcon },
  { id: 'flights', label: 'Flight Monitoring', group: 'Operations', icon: Plane },
  { id: 'disruptions', label: 'Disruption Simulator', group: 'Recovery Engine', icon: AlertOctagon },
  { id: 'agents', label: 'Six-Agent Pipeline', group: 'Recovery Engine', icon: GitBranch },
  { id: 'recovery', label: 'Recovery Centre', group: 'Recovery Engine', icon: ShieldCheck },
  { id: 'passengers', label: 'Passengers & QR', group: 'Airport Digital Twin', icon: Users },
  { id: 'gates', label: 'Gate Allocation', group: 'Airport Digital Twin', icon: DoorOpen },
  { id: 'baggage', label: 'Baggage Tracking', group: 'Airport Digital Twin', icon: Briefcase },
  { id: 'crew', label: 'Crew & Duty Limits', group: 'Airport Digital Twin', icon: UserCheck },
  { id: 'reports', label: 'Reports & Audit', group: 'Governance', icon: FileBarChart },
];

const VALID_TABS = new Set<NavTab>(NAV_ITEMS.map((i) => i.id));

function tabFromPathname(pathname: string): NavTab {
  const seg = pathname.replace(/^\/+|\/+$/g, '').split('/')[0] as NavTab;
  return VALID_TABS.has(seg) ? seg : 'dashboard';
}

export default function App() {
  const [checkinToken, setCheckinToken] = useState<string | null>(() => {
    const match = window.location.pathname.match(/^\/checkin\/([^/]+)$/);
    return match ? decodeURIComponent(match[1]) : null;
  });

  const [user, setUser] = useState<AuthUser | null>(null);
  const [sessionMessage, setSessionMessage] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>(() => tabFromPathname(window.location.pathname));
  const [selectedAirport, setSelectedAirport] = useState<AirportCode | 'ALL'>('ALL');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [dashboardData, setDashboardData] = useState<DashboardPayload | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);

  const [prefillFlight, setPrefillFlight] = useState<FlightRecord | null>(null);
  const [focusDisruptionId, setFocusDisruptionId] = useState<number | null>(null);
  const [focusPlanId, setFocusPlanId] = useState<number | null>(null);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
      setDashboardData(null);
      setSessionMessage('Your session expired. Please sign in again.');
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const loadDashboard = async (airport: AirportCode | 'ALL' = selectedAirport) => {
    if (!user) return;
    setDashboardLoading(true);
    try {
      const qs = airport === 'ALL' ? '' : `?airport=${airport}`;
      const res = await apiFetch<DashboardPayload>(`/api/dashboard${qs}`);
      setDashboardData(res);
    } catch {
      // Unauthorized responses trigger setUnauthorizedHandler; DashboardView shows retry state
    } finally {
      setDashboardLoading(false);
    }
  };

  useEffect(() => {
    if (user && activeTab === 'dashboard') {
      loadDashboard(selectedAirport);
    }
  }, [user, activeTab, selectedAirport]);

  // Public local QR check-in page
  if (checkinToken) {
    return (
      <CheckinDemoPage
        token={checkinToken}
        onBackToApp={() => {
          window.history.pushState({}, '', '/');
          setCheckinToken(null);
        }}
      />
    );
  }

  if (!user) {
    return (
      <AuthGate
        sessionMessage={sessionMessage}
        onAuthenticated={(u) => {
          setSessionMessage(null);
          setUser(u);
          if (window.location.pathname === '/login') {
            window.history.replaceState({}, '', '/dashboard');
          }
        }}
      />
    );
  }

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore network errors on logout
    }
    setAuthToken(null);
    setUser(null);
    setDashboardData(null);
    setSessionMessage(null);
  };

  const navigateTo = (tab: string, focusId?: number) => {
    const nextTab = tab as NavTab;
    if (nextTab === 'agents' && focusId) setFocusDisruptionId(focusId);
    if (nextTab === 'recovery' && focusId) setFocusPlanId(focusId);
    setActiveTab(nextTab);
    setMobileMenuOpen(false);
    const targetPath = nextTab === 'dashboard' ? '/' : `/${nextTab}`;
    if (window.location.pathname !== targetPath) {
      window.history.replaceState({}, '', targetPath);
    }
  };

  const activeNavMeta = NAV_ITEMS.find((n) => n.id === activeTab)!;
  const groups = ['Operations', 'Recovery Engine', 'Airport Digital Twin', 'Governance'];

  return (
    <div className="min-h-screen bg-[#0B1120] text-slate-100 flex">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Left Sidebar Navigation (248px) */}
      <aside
        className={`fixed lg:static inset-y-0 left-0 z-50 w-64 bg-[#0D1424] border-r border-slate-800/90 flex flex-col justify-between transition-transform duration-200 no-print ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="overflow-y-auto">
          <div className="h-16 px-6 flex items-center justify-between border-b border-slate-800/90">
            <button
              onClick={() => navigateTo('dashboard')}
              className="text-lg font-display font-bold tracking-tight text-white whitespace-nowrap"
            >
              AeroNexus
            </button>
            <button
              onClick={() => setMobileMenuOpen(false)}
              className="lg:hidden text-slate-400 hover:text-white"
              aria-label="Close navigation"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <nav className="px-3 py-5 space-y-6">
            {groups.map((grp) => (
              <div key={grp}>
                <div className="px-3 mb-2 text-[11px] font-medium text-slate-500">{grp}</div>
                <div className="space-y-0.5">
                  {NAV_ITEMS.filter((i) => i.group === grp).map((item) => {
                    const Icon = item.icon;
                    const active = activeTab === item.id;
                    return (
                      <button
                        key={item.id}
                        onClick={() => navigateTo(item.id)}
                        className={`w-full px-3 py-2 rounded-md text-xs font-medium flex items-center gap-2.5 transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-sky-600/15 text-sky-400'
                            : 'text-slate-300 hover:text-white hover:bg-slate-800/50'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>
        </div>

        {/* Authenticated Operator Footer */}
        <div className="p-4 border-t border-slate-800/90">
          <div className="text-xs font-medium text-white truncate">{user.display_name}</div>
          <div className="mt-0.5 text-[11px] text-slate-400 flex items-center justify-between">
            <span className="font-mono-tabular">
              {user.username} · {user.role === 'admin' ? 'Administrator' : 'Operations'}
            </span>
            <button
              onClick={handleLogout}
              className="text-slate-400 hover:text-red-400 inline-flex items-center gap-1 transition-colors"
              title="Sign Out"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Operations Viewport */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar Contract: Breadcrumb Left — Airport Filter & Single Primary Action Right */}
        <header className="h-16 px-4 lg:px-8 border-b border-slate-800/90 bg-[#0B1120]/95 backdrop-blur flex items-center justify-between gap-4 sticky top-0 z-30 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-slate-400 hover:text-white"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-400 hidden sm:inline">AeroNexus</span>
              <span className="text-slate-600 hidden sm:inline">/</span>
              <h1 className="font-display font-semibold text-white truncate">{activeNavMeta.label}</h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {/* Segmented Airport Selector */}
            <div className="hidden sm:flex items-center gap-0.5 p-1 bg-[#111827] border border-slate-800 rounded-md">
              {(['ALL', 'HYD', 'BOM', 'VTZ'] as const).map((code) => (
                <button
                  key={code}
                  onClick={() => setSelectedAirport(code)}
                  className={`px-2.5 py-1 text-xs font-mono-tabular font-medium rounded transition-colors whitespace-nowrap ${
                    selectedAirport === code
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {code === 'ALL' ? 'All' : code}
                </button>
              ))}
            </div>

            <button
              onClick={() => navigateTo('disruptions')}
              className="px-3.5 py-2 bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium rounded-md inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              <Zap className="w-3.5 h-3.5" />
              Simulate Disruption
            </button>
          </div>
        </header>

        {/* Active View Content */}
        <main className="flex-1 p-4 lg:p-8 max-w-[1440px] w-full mx-auto">
          {/* Mobile Airport Selector */}
          <div className="sm:hidden mb-4 flex items-center gap-0.5 p-1 bg-[#111827] border border-slate-800 rounded-md w-fit no-print">
            {(['ALL', 'HYD', 'BOM', 'VTZ'] as const).map((code) => (
              <button
                key={code}
                onClick={() => setSelectedAirport(code)}
                className={`px-3 py-1.5 text-xs font-mono-tabular font-medium rounded transition-colors whitespace-nowrap ${
                  selectedAirport === code
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {code === 'ALL' ? 'All' : code}
              </button>
            ))}
          </div>
          {activeTab === 'dashboard' && (
            <DashboardView
              data={dashboardData}
              loading={dashboardLoading}
              onRefresh={() => loadDashboard(selectedAirport)}
              onNavigate={navigateTo}
            />
          )}

          {activeTab === 'map' && <LiveMapView selectedAirport={selectedAirport} />}

          {activeTab === 'flights' && (
            <FlightsView
              selectedAirport={selectedAirport}
              onQuickSimulate={(flight) => {
                setPrefillFlight(flight);
                setActiveTab('disruptions');
              }}
            />
          )}

          {activeTab === 'disruptions' && (
            <DisruptionsView
              selectedAirport={selectedAirport}
              prefillFlight={prefillFlight}
              onClearPrefill={() => setPrefillFlight(null)}
              onWorkflowCompleted={(disId, planId) => {
                setFocusDisruptionId(disId);
                if (planId) setFocusPlanId(planId);
              }}
              onOpenRecovery={(planId) => navigateTo('recovery', planId)}
              onOpenPipeline={(disId) => navigateTo('agents', disId)}
            />
          )}

          {activeTab === 'agents' && (
            <AgentPipelineView
              focusDisruptionId={focusDisruptionId}
              onOpenRecovery={(planId) => navigateTo('recovery', planId)}
            />
          )}

          {activeTab === 'recovery' && (
            <RecoveryCentreView
              selectedAirport={selectedAirport}
              focusPlanId={focusPlanId}
              currentUser={user}
            />
          )}

          {activeTab === 'passengers' && (
            <PassengersView
              selectedAirport={selectedAirport}
              onOpenCheckinToken={(tok) => {
                window.history.pushState({}, '', `/checkin/${tok}`);
                setCheckinToken(tok);
              }}
            />
          )}

          {activeTab === 'gates' && <GatesView selectedAirport={selectedAirport} />}

          {activeTab === 'baggage' && <BaggageView selectedAirport={selectedAirport} />}

          {activeTab === 'crew' && <CrewView selectedAirport={selectedAirport} />}

          {activeTab === 'reports' && <ReportsView currentUser={user} />}
        </main>
      </div>
    </div>
  );
}
