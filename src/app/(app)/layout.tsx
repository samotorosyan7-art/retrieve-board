'use client';

import { Suspense, useEffect, useRef } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ADMIN_PAGES, homePath } from '@/lib/helpers';
import { useStore } from '@/components/store';
import { teamById } from '@/lib/teams';
import { Sidebar } from '@/components/Sidebar';
import { Topbar } from '@/components/Topbar';
import { DetailPanel } from '@/components/DetailPanel';
import { ModalHost } from '@/components/modals/ModalHost';
import { ConfirmDialog } from '@/components/modals/ConfirmDialog';
import { LockIcon } from 'lucide-react';

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { authStatus, passwordRecovery, currentUser, toast, workspace } = useStore();
  const router = useRouter();
  const pathname = usePathname();
  const page = pathname.split('/')[1] || 'dashboard';
  const blocked = authStatus === 'signedIn' && !currentUser?.isAdmin && ADMIN_PAGES.includes(page);

  useEffect(() => {
    // Signed-out visitors return here after signing in (e.g. from a copied task link).
    if (authStatus === 'signedOut') router.replace('/?next=' + encodeURIComponent(location.pathname + location.search));
    if (authStatus === 'noAccess') router.replace('/');
    // Signed in from a password-reset link: set the new password before using the app.
    if (passwordRecovery) router.replace('/reset-password');
  }, [authStatus, passwordRecovery, router]);

  // Date and time fields open their picker from a click anywhere in the field, not just on the icon.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const el = e.target as HTMLInputElement;
      if (el instanceof HTMLInputElement && /^(date|time|month|datetime-local)$/.test(el.type) && !el.disabled && !el.readOnly) {
        try { el.showPicker(); } catch {} // unsupported browser, or already open
      }
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);

  // Every move to another section starts at the top of the page.
  useEffect(() => { window.scrollTo({ top: 0, left: 0, behavior: 'instant' }); }, [pathname]);

  // Members can't open admin pages (Logs, Settings).
  useEffect(() => {
    if (!blocked) return;
    toast(LockIcon, 'Access denied', 'That section is for admins only.');
    router.replace(homePath(currentUser));
  }, [blocked, currentUser, router, toast]);

  if (authStatus !== 'signedIn' || passwordRecovery || blocked) return null;

  return (
    <>
      {/* Kanban needs the width: the sidebar shrinks to icons so all columns fit on screen. */}
      {/* Admins get the team switcher above the topbar (ws-admin makes the topbar taller); every view carries its team's accent. */}
      <div
        id="screen-app"
        className={`screen active${page === 'kanban' ? ' sb-collapsed' : ''}${currentUser?.isAdmin ? ' ws-admin' : ''}`}
        data-workspace={workspace}
        style={{ '--ws-accent': teamById(workspace).color } as React.CSSProperties}
      >
        <Sidebar />
        <div className="app-main">
          <Topbar />
          {/* Pages read the URL's ?query with useSearchParams, which needs a Suspense boundary to build. */}
          <Suspense fallback={null}>
            {children}
            <OpenTaskFromUrl />
          </Suspense>
        </div>
      </div>
      <DetailPanel />
      <ModalHost />
      <ConfirmDialog />
    </>
  );
}

/** ?task=<id> (from a task's Copy Link) opens that task's panel once it has loaded. */
function OpenTaskFromUrl() {
  const taskId = useSearchParams().get('task');
  const { allProjects, workspace, setWorkspace, setSelectedPid } = useStore();
  const opened = useRef<string | null>(null);
  // Admins may follow a link to another team's task: switch to that team's workspace first.
  const task = taskId ? allProjects.find(p => p.id === taskId) : undefined;
  const taskTeam = task ? (task.team ?? 'legal') : null;
  useEffect(() => {
    if (!taskId || !taskTeam || opened.current === taskId) return;
    if (taskTeam !== workspace) { setWorkspace(taskTeam); return; }
    opened.current = taskId;
    setSelectedPid(taskId);
  }, [taskId, taskTeam, workspace, setWorkspace, setSelectedPid]);
  return null;
}
