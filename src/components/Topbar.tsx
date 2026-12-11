'use client';

import { PAGE_LABELS } from '@/lib/constants';
import { useNav } from './nav';
import { useStore } from './store';
import { WorkspaceBadge, WorkspaceSwitcher } from './WorkspaceSwitcher';
import { PlusIcon, TimerIcon } from 'lucide-react';

export function Topbar() {
  const { currentUser, setModal } = useStore();
  const { page } = useNav();

  return (
    <div className="topbar">
      <WorkspaceSwitcher />
      <div className="tb-row">
        <div className="tb-breadcrumb">
          <span>Retrieve</span><span className="tb-sep">/</span>
          <WorkspaceBadge compact /><span className="tb-sep">/</span>
          <span className="tb-page">{PAGE_LABELS[page] || page}</span>
        </div>
        <div className="topbar-actions">
          {currentUser && <button className="btn-outline" onClick={() => setModal({ kind: 'logTime' })}><TimerIcon size={14} /> Log Time</button>}
          {currentUser && <button className="btn-solid" onClick={() => setModal({ kind: 'matter' })}><PlusIcon size={14} /> New Task</button>}
        </div>
      </div>
    </div>
  );
}
