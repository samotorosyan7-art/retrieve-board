'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { LOGO_SRC } from '@/lib/constants';
import { isOpen } from '@/lib/helpers';
import { useNav } from './nav';
import { useStore } from './store';
import { teamById } from '@/lib/teams';
import { WorkspaceBadge } from './WorkspaceSwitcher';
import { BellIcon, Building2Icon, CalendarIcon, ClipboardCheckIcon, KeyRoundIcon, LayoutDashboardIcon, ListChecksIcon, ListIcon, LogOutIcon, MessagesSquareIcon, MoonIcon, ReceiptIcon, SendIcon, SettingsIcon, SquareKanbanIcon, SunIcon, TimerIcon, UsersIcon } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

type NavItem = { id: string; icon: LucideIcon; label: string; badge?: number; badgeStyle?: React.CSSProperties; hint?: string };

export function Sidebar() {
  const { currentUser, projects, chatUnread, unseenNotifications, desktopNotify, search, setSearch, isDark, toggleTheme, logout, workspace } = useStore();
  const { page, go } = useNav();
  const router = useRouter();
  const [avatarFailed, setAvatarFailed] = useState(false);
  if (!currentUser) return null;

  const isAdmin = !!currentUser.isAdmin;
  // Open tasks assigned to me or supervised by me (matches My Tasks).
  const pendingTasks = projects.filter(p => isOpen(p) && (p.assignees.includes(currentUser.id) || p.supervisor === currentUser.id)).length;
  const myTasks = { id: 'tasks', icon: ListChecksIcon, label: 'My Tasks', badge: pendingTasks };

  const link = (n: NavItem) => (
    <div key={n.id} className={`nav-link${page === n.id ? ' active' : ''}`} onClick={() => go(n.id)} data-page={n.id} title={n.label}>
      <span className="nl-icon"><n.icon size={15} /></span>
      <span className="nl-label">{n.label}</span>
      {!!n.badge && <span className="nl-badge" style={n.badgeStyle}>{n.badge}</span>}
      {!n.badge && n.hint && <span className="nl-hint" title={n.hint} />}
    </div>
  );

  return (
    <nav className="sidebar">
      <div className="sb-top">
        <div className="sb-brand">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="sb-logo-img" src={LOGO_SRC} alt="R" />
          <div className="sb-brand-text"><div className="sb-firm">Retrieve</div><div className="sb-city">{teamById(workspace).tagline}</div></div>
        </div>
        {/* Members see which team's workspace they're in; admins switch teams from the tab bar above the page. */}
        {!isAdmin && <div className="sb-workspace"><WorkspaceBadge /></div>}
        <div className="sb-search">
          <input placeholder="Search tasks…" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
      </div>
      <div className="sb-nav">
        <div className="sb-section">Overview</div>
        {link({ id: 'dashboard', icon: LayoutDashboardIcon, label: 'Dashboard' })}
        {link(myTasks)}
        {link({ id: 'notifications', icon: BellIcon, label: 'Notifications', badge: unseenNotifications,
          hint: desktopNotify === 'ask' ? 'Turn on desktop alerts on the Notifications page' : undefined })}
        <div className="sb-section">Tasks</div>
        {link({ id: 'kanban', icon: SquareKanbanIcon, label: 'Kanban Board' })}
        {link({ id: 'list', icon: ListIcon, label: 'All Tasks' })}
        {link({ id: 'calendar', icon: CalendarIcon, label: 'Calendar' })}
        {link({ id: 'clients', icon: Building2Icon, label: 'Clients' })}
        {link({ id: 'team', icon: UsersIcon, label: 'Team Workload' })}
        {link({ id: 'report', icon: ClipboardCheckIcon, label: 'Report' })}
        {isAdmin && link({ id: 'logs', icon: TimerIcon, label: 'Logs' })}
        {link({ id: 'chat', icon: MessagesSquareIcon, label: 'Team Chat', badge: chatUnread })}
        {isAdmin && (
          <>
            <div className="nav-divider" />
            <div className="sb-section">Finance</div>
            {link({ id: 'billing', icon: ReceiptIcon, label: 'Billing & Invoices' })}
            {link({ id: 'invoices', icon: SendIcon, label: 'Sent Invoices' })}
          </>
        )}
        {isAdmin && (
          <>
            <div className="nav-divider" />
            <div className="sb-section">Admin</div>
            {link({ id: 'settings', icon: SettingsIcon, label: 'Settings & Access' })}
          </>
        )}
      </div>
      <div className="sb-user">
        <div className="sb-user-av">
          {currentUser.img && !avatarFailed ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={currentUser.img} alt="" style={{ display: 'block' }} onError={() => setAvatarFailed(true)} />
          ) : (
            <div style={{ display: 'flex', width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700, color: '#fff', background: currentUser.color || 'var(--bg-overlay)' }}>
              {currentUser.init}
            </div>
          )}
        </div>
        <div className="sb-user-info"><div className="sb-user-name">{currentUser.name}</div><div className="sb-user-role">{currentUser.role}</div></div>
        <div className="sb-actions">
          <button className="sb-icon-btn" onClick={toggleTheme} title="Toggle theme">{isDark ? <MoonIcon size={13} /> : <SunIcon size={13} />}</button>
          <button className="sb-icon-btn" onClick={() => router.push('/reset-password')} title="Change password"><KeyRoundIcon size={13} /></button>
          <button className="sb-icon-btn" onClick={async () => { await logout(); router.replace('/'); }} title="Sign out"><LogOutIcon size={13} /></button>
        </div>
      </div>
    </nav>
  );
}
