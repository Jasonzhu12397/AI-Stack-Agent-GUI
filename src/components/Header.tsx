import React, { useState } from 'react';
import { Principal, TenantInfo } from '../contracts/types';
import { Shield, Activity, User, ChevronDown, Check, Server, Terminal, Lock, Globe } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';

interface HeaderProps {
  currentPrincipal: Principal | null;
  principals: Principal[];
  tenants: TenantInfo[];
  onSwitchPrincipal: (actorId: string) => void;
  health: any;
  activeTab: string;
  onSelectTab: (tab: string) => void;
}

export const Header: React.FC<HeaderProps> = ({
  currentPrincipal,
  principals,
  tenants,
  onSwitchPrincipal,
  health,
  activeTab,
  onSelectTab,
}) => {
  const [showUserDropdown, setShowUserDropdown] = useState(false);
  const { language, setLanguage, t } = useLanguage();

  const navItems = [
    { id: 'dashboard', label: t.tabOverview },
    { id: 'agents', label: t.tabAgentStudio },
    { id: 'workflows', label: t.tabWorkflowDAG },
    { id: 'approvals', label: t.tabGovernance },
    { id: 'org', label: t.tabOrgMembers },
    { id: 'tools', label: t.tabIntegrationHub },
    { id: 'metal3', label: t.tabMetal3 },
    { id: 'backend', label: t.tabBackendEngine },
    { id: 'audits', label: t.tabAuditTrail },
    { id: 'matrix', label: t.tabMatrix },
  ];

  return (
    <header className="border-b border-slate-200 bg-white sticky top-0 z-40">
      {/* Top Banner */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16">
          {/* Logo & Platform Info */}
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-[#00A971] flex items-center justify-center shadow-sm">
                <Shield className="w-5 h-5 text-white" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-bold text-base tracking-tight text-slate-900">{t.platformTitle}</span>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#00875A] font-semibold">
                    V2.0-P0-1
                  </span>
                </div>
                <p className="text-[11px] text-slate-500">{t.platformSubtitle}</p>
              </div>
            </div>

            {/* Health pill */}
            <div className="hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-50 border border-emerald-200 text-[#00875A] text-xs font-mono">
              <span className="w-1.5 h-1.5 rounded-full bg-[#00A971]"></span>
              <span>{t.statusHealthy}</span>
              <span className="text-slate-300">|</span>
              <span className="text-slate-600 text-[11px]">{t.policyVersion}</span>
            </div>
          </div>

          {/* Right Controls: Tenant & Identity Switcher & Language Switcher */}
          <div className="flex items-center gap-2.5">
            {/* Language Switcher */}
            <div className="flex items-center bg-slate-100 border border-slate-200 rounded-lg p-0.5 text-xs font-mono">
              <button
                onClick={() => setLanguage('zh')}
                className={`px-2 py-1 rounded flex items-center gap-1 transition cursor-pointer ${
                  language === 'zh'
                    ? 'bg-[#00A971] text-white font-bold shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
                title={language === 'zh' ? '当前语言: 中文' : 'Switch to Chinese'}
              >
                <span>中</span>
              </button>
              <button
                onClick={() => setLanguage('en')}
                className={`px-2 py-1 rounded flex items-center gap-1 transition cursor-pointer ${
                  language === 'en'
                    ? 'bg-[#00A971] text-white font-bold shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
                title="Switch to English"
              >
                <span>EN</span>
              </button>
            </div>

            {/* Tenant indicator */}
            <div className="hidden lg:flex items-center gap-2 px-3 py-1.5 rounded-md bg-slate-50 border border-slate-200 text-xs">
              <Server className="w-3.5 h-3.5 text-slate-500" />
              <span className="text-slate-500">{t.tenantLabel}:</span>
              <span className="font-medium text-slate-800">{currentPrincipal?.tenant_name || 'Acme Enterprise'}</span>
            </div>

            {/* Principal Selector */}
            <div className="relative">
              <button
                onClick={() => setShowUserDropdown(!showUserDropdown)}
                className="flex items-center gap-2.5 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-xs text-left transition cursor-pointer"
              >
                <div className="w-6 h-6 rounded-full bg-emerald-50 border border-emerald-200 flex items-center justify-center text-[#00875A] font-bold text-[11px]">
                  {currentPrincipal?.actor_name?.[0] || 'U'}
                </div>
                <div>
                  <div className="font-medium text-slate-900 text-xs leading-none">
                    {currentPrincipal?.actor_name?.split(' ')[0] || 'User'}
                  </div>
                  <div className="text-[10px] text-[#00875A] font-mono mt-0.5 leading-none">
                    {currentPrincipal?.role}
                  </div>
                </div>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 ml-1" />
              </button>

              {showUserDropdown && (
                <div className="absolute right-0 mt-2 w-72 rounded-xl bg-white border border-slate-200 shadow-lg p-2 z-50">
                  <div className="px-2.5 py-1.5 border-b border-slate-100 mb-1.5">
                    <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">{t.switchPrincipalTitle}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">{t.switchPrincipalDesc}</div>
                  </div>
                  <div className="space-y-1">
                    {principals.map((p) => {
                      const isCurrent = p.actor_id === currentPrincipal?.actor_id;
                      return (
                        <button
                          key={p.actor_id}
                          onClick={() => {
                            onSwitchPrincipal(p.actor_id);
                            setShowUserDropdown(false);
                          }}
                          className={`w-full text-left px-2.5 py-2 rounded-lg text-xs flex items-center justify-between transition cursor-pointer ${
                            isCurrent
                              ? 'bg-emerald-50 border border-emerald-200 text-slate-900'
                              : 'hover:bg-slate-50 text-slate-700'
                          }`}
                        >
                          <div>
                            <div className="font-medium">{p.actor_name}</div>
                            <div className="text-[10px] text-slate-500 font-mono mt-0.5">
                              {t.roleLabel}: <span className="text-[#00875A]">{p.role}</span> | {t.grantsLabel}: {p.grants.join(', ')}
                            </div>
                          </div>
                          {isCurrent && <Check className="w-4 h-4 text-[#00A971]" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Navigation Tabs */}
        <nav className="flex space-x-1 overflow-x-auto py-1.5 scrollbar-none border-t border-slate-100">
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onSelectTab(item.id)}
                className={`px-3.5 py-2 text-xs font-medium rounded-md whitespace-nowrap transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-[#00A971] text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </div>
    </header>
  );
};
