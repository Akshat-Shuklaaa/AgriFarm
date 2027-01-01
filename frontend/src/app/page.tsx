'use client';
import { Settings } from '../components/WorkspaceTools';

import React, { useState, useEffect } from 'react';
import { AuthProvider, useAuth } from '../lib/authContext';
import { LoginView } from '../components/LoginView';
import { AccessDeniedView } from '../components/AccessDeniedView';
import { UserManagementView } from '../components/UserManagementView';
import { AuditLogsView } from '../components/AuditLogsView';
import { Sidebar } from '../components/Sidebar';
import { Header } from '../components/Header';
import { DashboardView } from '../components/DashboardView';
import { EntityCrudView } from '../components/EntityCrudView';
import { ReportsView } from '../components/ReportsView';
import { ENTITY_CONFIGS } from '../lib/entities';
import { api } from '../lib/api';
import { Wheat } from 'lucide-react';

function AppContent() {
  const { user, loading, isAuthenticated, isAllowedView } = useAuth();
  const [reloadKey, refresh] = useState(0);
  const [activeView, setActiveView] = useState('dashboard');
  const [headerSearch, setHeaderSearch] = useState('');
  const [redisConnected, setRedisConnected] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useEffect(() => {
    checkHealth();
    const interval = setInterval(checkHealth, 30000);
    return () => clearInterval(interval);
  }, []);

  const checkHealth = async () => {
    try {
      const res = await api.health();
      if (res.success) {
        setRedisConnected(true);
      } else {
        setRedisConnected(false);
      }
    } catch {
      setRedisConnected(false);
    }
  };

  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    refresh((v) => v + 1);
    await checkHealth();
    setTimeout(() => setIsRefreshing(false), 600);
  };

  // If still checking auth session
  if (loading) {
    return (
      <div className="min-h-screen bg-[#f7f9f6] flex flex-col items-center justify-center p-4">
        <div className="w-12 h-12 rounded-2xl bg-[#2d5a3f] flex items-center justify-center text-white shadow-lg shadow-[#2d5a3f]/25 mb-4 animate-bounce">
          <Wheat className="w-6 h-6" />
        </div>
        <p className="text-sm font-semibold text-[#1c2720]">AgriFarm</p>
        <p className="text-xs text-[#5e7063] mt-1">Opening your workspace…</p>
      </div>
    );
  }

  // If not logged in, render the secure login view
  if (
    !isAuthenticated ||
    (typeof window !== 'undefined' && /^#(reset|invite|verify)=/.test(window.location.hash))
  ) {
    return <LoginView />;
  }

  // Determine current entity config if browsing an entity
  const currentEntityConfig = ENTITY_CONFIGS[activeView];

  const getPageTitle = () => {
    if (activeView === 'dashboard') return 'Overview';
    if (activeView === 'reports') return 'System Reports & Analytics';
    if (activeView === 'userManagement') return 'User & Access Directory';
    if (activeView === 'auditLogs') return 'Security & Operation Audit Logs';
    if (activeView === 'settings') return 'Settings';
    if (currentEntityConfig) return currentEntityConfig.pluralLabel;
    return activeView;
  };

  const getCategory = () => {
    if (activeView === 'dashboard' || activeView === 'reports') return 'Analytics';
    if (activeView === 'userManagement' || activeView === 'auditLogs' || activeView === 'settings')
      return 'Administration';
    if (currentEntityConfig) return currentEntityConfig.category;
    return 'Entities';
  };

  const isViewPermitted = isAllowedView(activeView);

  return (
    <div className="flex min-h-screen bg-[#f7f9f6] w-full overflow-x-hidden">
      {/* Sidebar: persistent on desktop (lg+), responsive slide-out drawer on mobile/tablet */}
      <Sidebar
        activeView={activeView}
        onSelectView={(view) => {
          setActiveView(view);
          setHeaderSearch('');
          setMobileNavOpen(false);
        }}
        redisConnected={redisConnected}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 w-full overflow-x-hidden">
        <Header
          title={getPageTitle()}
          category={getCategory()}
          onRefresh={handleManualRefresh}
          isRefreshing={isRefreshing}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          searchValue={headerSearch}
          onSearchChange={currentEntityConfig ? setHeaderSearch : undefined}
          searchPlaceholder={
            currentEntityConfig
              ? `Search ${currentEntityConfig.pluralLabel.toLowerCase()}...`
              : undefined
          }
        />

        <main key={reloadKey} className="flex-1 pb-16 min-w-0 w-full">
          {!isViewPermitted ? (
            <AccessDeniedView
              onReturnDashboard={() => setActiveView('dashboard')}
              attemptedView={activeView}
            />
          ) : (
            <>
              {activeView === 'dashboard' && (
                <DashboardView onNavigate={(view) => setActiveView(view)} />
              )}

              {activeView === 'reports' && <ReportsView />}

              {activeView === 'userManagement' && <UserManagementView />}

              {activeView === 'auditLogs' && <AuditLogsView />}

              {activeView === 'settings' && <Settings />}
              {/* Any of the 28 Entity CRUD Views */}
              {currentEntityConfig && (
                <EntityCrudView
                  key={currentEntityConfig.key}
                  config={currentEntityConfig}
                  externalSearch={headerSearch}
                  onSearchChange={setHeaderSearch}
                  onNavigateToEntity={(entityKey) => {
                    setActiveView(entityKey);
                    setHeaderSearch('');
                  }}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}

export default function Home() {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
}
