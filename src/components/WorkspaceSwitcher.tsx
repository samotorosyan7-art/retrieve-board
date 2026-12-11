'use client';

import { isOpen } from '@/lib/helpers';
import { TEAMS, teamById } from '@/lib/teams';
import { useStore } from './store';
import { ShieldCheckIcon } from 'lucide-react';

/** Admins only: the large tab bar that moves between team workspaces. */
export function WorkspaceSwitcher() {
  const { currentUser, workspace, setWorkspace, workspaceMembers, allProjects, unseenForTeam, toast } = useStore();
  if (!currentUser?.isAdmin) return null;

  return (
    <div className="ws-switcher" role="tablist" aria-label="Team workspaces">
      {TEAMS.map(t => {
        const active = t.id === workspace;
        const members = workspaceMembers(t.id).length;
        const open = allProjects.filter(p => (p.team ?? 'legal') === t.id && isOpen(p)).length;
        // New notifications waiting in the other team's workspace.
        const unseen = active ? 0 : unseenForTeam(t.id);
        return (
          <button
            key={t.id}
            role="tab"
            aria-selected={active}
            className={`ws-tab${active ? ' active' : ''}`}
            style={{ '--ws-color': t.color } as React.CSSProperties}
            onClick={() => {
              if (active) return;
              setWorkspace(t.id);
              toast(t.icon, `${t.name} workspace`, `You're now viewing the ${t.name} team's boards.`);
            }}
          >
            <span className="ws-tab-icon"><t.icon size={17} /></span>
            <span className="ws-tab-text">
              <span className="ws-tab-name">
                {t.name}
                {unseen > 0 && <span className="ws-tab-badge" title={`${unseen} unseen ${unseen === 1 ? 'notification' : 'notifications'} in ${t.name}`}>{unseen > 99 ? '99+' : unseen}</span>}
              </span>
              <span className="ws-tab-meta">{members} {members === 1 ? 'member' : 'members'} · {open} open {open === 1 ? 'task' : 'tasks'}</span>
            </span>
          </button>
        );
      })}
      <div className="ws-admin-note" title="Only admins can see every team's workspace">
        <ShieldCheckIcon size={13} /> Admin · all teams
      </div>
    </div>
  );
}

/** The current workspace as a coloured label (breadcrumb, sidebar). */
export function WorkspaceBadge({ compact }: { compact?: boolean }) {
  const { workspace } = useStore();
  const t = teamById(workspace);
  return (
    <span className={`ws-badge${compact ? ' compact' : ''}`} style={{ '--ws-color': t.color } as React.CSSProperties}>
      <t.icon size={compact ? 11 : 12} /> {t.name}{!compact && ' team'}
    </span>
  );
}
