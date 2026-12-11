'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_CHANNELS, DEFAULT_FIRM } from '@/lib/constants';
import {
  addComment, addTaskFile, deleteComment, deleteMessage, deleteTaskFile, loadAll, loadTaskFiles, removeAttachment, rowToTaskFile, uploadAttachment, loadChatUnread, loadRows, loadClientBilling, loadComments, loadFirmSettings, loadLastLogins, loadMessages, loadNotifications, markChatRead, markNotificationsSeen, saveClientBilling as writeClientBilling, saveFirmSettings, touchLastSeen,
  rowToActivity, rowToChannel, rowToClient, rowToComment, rowToMember, rowToMessage, rowToNotification, rowToProject, write, type Mutation,
  loadChannels, saveChannel as writeChannel, deleteChannel as removeChannel, toggleCommentLike,
} from '@/lib/db';
import { sendCommentEmail, sendMatterAssignmentEmail } from '@/lib/email';
import { checkFile, canDeleteMatter, canEditTitle, canMakePrivate, canSeeMatter, dmRoom, isAdministrationTask, stat, today } from '@/lib/helpers';
import { getSupabase } from '@/lib/supabase';
import { DEFAULT_TEAM, TEAMS, teamById, type TeamId } from '@/lib/teams';
import type {
  Activity, ChatChannel, ChatMessage, Client, ClientBilling, Currency, FirmSettings, Member, Project, StatusId, SyncState, TaskComment, TaskFile, TaskNotification, TimeLog,
} from '@/lib/types';
import { ArchiveIcon, AtSignIcon, BellRingIcon, MessageSquareIcon, NotebookPenIcon, PaperclipIcon, GlobeIcon, LockIcon, MailIcon, Trash2Icon, TriangleAlertIcon } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/* ── localStorage: theme (always) + a per-user data cache for instant paint, wiped on sign-out ── */
const THEME_KEY = 'retrieve_theme';
const WORKSPACE_KEY = 'retrieve_workspace';
const CACHE_KEY = 'retrieve_cache_v2';
const LEGACY_KEYS = ['retrieve_pm_v1', 'retrieve_session']; // pre-auth versions — removed on load
const DESKTOP_NOTIFY_KEY = 'retrieve_desktop_notify'; // JSON list of the teams whose desktop alerts are turned off here

/** Desktop notifications in this browser: shown by the open app while its tab is in the background.
 *  'ask' = never asked yet; 'blocked' = the browser was told to deny them (only its site settings can undo that). */
export type DesktopNotify = 'unsupported' | 'ask' | 'blocked' | 'granted';
function readDesktopNotify(): DesktopNotify {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission === 'denied' ? 'blocked' : Notification.permission === 'default' ? 'ask' : 'granted';
}
/** Teams (Legal, Accounting) whose desktop alerts are turned off in this browser. Each team is switched separately. */
function readMutedTeams(): TeamId[] {
  try {
    const v = localStorage.getItem(DESKTOP_NOTIFY_KEY);
    if (v === 'off') return TEAMS.map(t => t.id); // the earlier single switch, turned off
    const list = JSON.parse(v || '[]');
    return Array.isArray(list) ? list.filter((id: string) => TEAMS.some(t => t.id === id)) : [];
  } catch { return []; }
}
type Snapshot = { owner: string; team: Member[]; projects: Project[]; clients: Client[]; activity: Activity[] };

function readCache(owner: string): Snapshot | null {
  try {
    const snap = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null') as Snapshot | null;
    return snap?.owner === owner ? snap : null;
  } catch { return null; }
}

/* ── Live updates (migration 018): the database broadcasts only { table, op, id } on a private channel. Changed rows
   are then read through the API (batched per table), so row-level security still decides what each member sees. ── */
type LiveChange = { table: string; op: 'INSERT' | 'UPDATE' | 'DELETE'; id: string | number };
type LiveRow = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** `apply` gets the row as this member can see it now, or null if it's deleted or hidden from them. */
function subscribeLive(topic: string, apply: (c: LiveChange, row: LiveRow | null) => void, onSubscribed: () => void) {
  const sb = getSupabase()!;
  const queued = new Map<string, Map<string, LiveChange>>(); // table → id → change
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const flush = () => {
    timer = undefined;
    const batches = [...queued];
    queued.clear();
    for (const [table, changes] of batches) {
      loadRows(table, [...changes.values()].map(c => c.id))
        .then(rows => {
          if (closed) return;
          const byId = new Map(rows.map(r => [String(r.id), r]));
          changes.forEach((c, id) => apply(c, byId.get(id) ?? null));
        })
        .catch(e => console.warn('Live update failed', e));
    }
  };
  const channel = sb.channel(topic, { config: { private: true } })
    .on('broadcast', { event: 'change' }, ({ payload }) => {
      const c = payload as LiveChange;
      const id = String(c.id);
      if (c.op === 'DELETE') { queued.get(c.table)?.delete(id); apply(c, null); return; }
      const changes = queued.get(c.table) ?? new Map<string, LiveChange>();
      queued.set(c.table, changes);
      if (changes.get(id)?.op !== 'INSERT') changes.set(id, c); // an insert + its edits still count as an insert
      timer ??= setTimeout(flush, 100);
    })
    .subscribe((status, err) => {
      if (status === 'SUBSCRIBED') onSubscribed();
      else if (status === 'CHANNEL_ERROR') console.warn(`Live updates unavailable on ${topic} (has migration 018 been run?)`, err);
    });
  return () => { closed = true; clearTimeout(timer); sb.removeChannel(channel); };
}

/** `run()` calls `fn` now if the tab is visible; otherwise once when it's next shown (repeat calls while hidden
 *  collapse into one). Used for catch-up reads after a reconnect, so background tabs don't re-read the database. */
function whenVisible(fn: () => void) {
  let pending = false;
  const onVisible = () => { if (pending && !document.hidden) { pending = false; fn(); } };
  document.addEventListener('visibilitychange', onVisible);
  return {
    run: () => { if (document.hidden) pending = true; else fn(); },
    stop: () => document.removeEventListener('visibilitychange', onVisible),
  };
}

/** Icon and wording per notification kind ("Vache commented"). */
export const NOTIFICATION_KINDS: Record<TaskNotification['kind'], [LucideIcon, string]> = {
  comment: [MessageSquareIcon, 'commented'],
  file: [PaperclipIcon, 'attached a file'],
  notes: [NotebookPenIcon, 'updated the notes'],
  mention: [AtSignIcon, 'mentioned you'],
  notes_mention: [AtSignIcon, 'mentioned you in the notes'],
};

/** 'loading' until the session is known and (if signed in) the team is loaded.
 *  'noAccess' = signed in to Supabase but not listed in team_members. */
export type AuthStatus = 'loading' | 'signedOut' | 'noAccess' | 'signedIn';

export type ModalState =
  | { kind: 'matter'; client?: string }
  /** With `pid` and `index`, edits that existing entry instead of logging a new one. */
  | { kind: 'logTime'; pid?: string; index?: number }
  | { kind: 'client'; id: string | null; onSaved?: (id: string) => void }
  | { kind: 'member'; id: string | null; team?: TeamId }
  | { kind: 'channel'; id: string | null; onSaved?: (id: string) => void }
  | { kind: 'supervisor'; pid: string }
  | { kind: 'history'; pid: string };

export type ConfirmState = { title: string; msg: string; confirmLabel?: string; onConfirm: () => void };

type Toast = { id: number; icon: LucideIcon; title: string; msg: string; leaving: boolean };

function useStoreValue() {
  const [sessionEmail, setSessionEmail] = useState<string | null | undefined>(undefined); // undefined = not checked yet
  const [teamLoaded, setTeamLoaded] = useState(false);
  const [team, setTeam] = useState<Member[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [isDark, setIsDark] = useState(true);
  // The team workspace an admin is looking at (members always see their own team's).
  const [adminWorkspace, setAdminWorkspace] = useState<TeamId>(DEFAULT_TEAM);
  // Chat channels this member is in (migration 027). null until loaded; the built-in list is used if they can't be.
  const [channels, setChannels] = useState<ChatChannel[] | null>(null);
  const [sync, setSync] = useState<SyncState>('hidden');
  const [selectedPid, setSelectedPid] = useState<string | null>(null);
  const [modal, setModal] = useState<ModalState | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [search, setSearch] = useState('');
  const [billingCurrency, setBillingCurrency] = useState<Currency>('AMD');
  // Firm profile + billing config from Settings (migration 006); exchange rates come from it.
  const [firm, setFirm] = useState<FirmSettings>(DEFAULT_FIRM);
  const fx: Record<Currency, number> = { USD: 1, EUR: firm.fxEUR, AMD: firm.fxAMD };
  const [chatMessages, setChatMessages] = useState<Record<string, ChatMessage[]>>({});
  // Unread messages per room (channel id or dm_<a>__<b>), from chat_reads (migration 005) + live updates.
  // Signed in from a password-reset link and hasn't chosen a new password yet (see /reset-password).
  const [passwordRecovery, setPasswordRecovery] = useState(false);
  const [chatUnreadByRoom, setChatUnreadByRoom] = useState<Record<string, number>>({});
  // Comments per task, loaded when its panel opens (migration 011) and kept live by realtime.
  const [comments, setComments] = useState<Record<string, TaskComment[]>>({});
  // Files per task, loaded when its panel opens (migration 013) and kept live by realtime.
  const [taskFiles, setTaskFiles] = useState<Record<string, TaskFile[]>>({});
  // Member id → last sign-in time (admins only, migration 011). null until loaded.
  const [lastLogins, setLastLogins] = useState<Record<string, string> | null>(null);
  // Client id → billing terms (admins only, migration 024). Never cached in the browser.
  const [clientBilling, setClientBilling] = useState<Record<string, ClientBilling>>({});
  // Comments, files and notes changes on my tasks by others (migration 020), newest first. null until loaded.
  const [notifications, setNotifications] = useState<TaskNotification[] | null>(null);
  // Why notifications couldn't be loaded (shown on the Notifications page with a Retry button), or null.
  const [notificationsError, setNotificationsError] = useState<string | null>(null);
  const loadNotificationsRef = useRef<() => void>(() => {});
  // Read after mount (the server can't know it), and again whenever the tab is shown, in case site settings changed.
  const [desktopNotify, setDesktopNotify] = useState<DesktopNotify>('unsupported');
  const [mutedTeams, setMutedTeams] = useState<TeamId[]>([]);

  const currentUser = (sessionEmail && team.find(e => e.email.toLowerCase() === sessionEmail)) || null;
  const currentUserId = currentUser?.id ?? null;
  const authStatus: AuthStatus =
    sessionEmail === undefined ? 'loading'
    : sessionEmail === null ? 'signedOut'
    : !teamLoaded ? 'loading'
    : currentUser ? 'signedIn' : 'noAccess';
  const hydrated = authStatus !== 'loading';

  // Refs so async callbacks (realtime, debounces) always see fresh state.
  const state = useRef({ projects, clients, currentUser, team, clientBilling, workspace: DEFAULT_TEAM as TeamId });
  const sessionRef = useRef(sessionEmail);
  sessionRef.current = sessionEmail;
  // The team workspace on screen: admins switch between teams, members always see their own (migration 027).
  const workspace: TeamId = currentUser?.isAdmin ? adminWorkspace : (currentUser?.team ?? DEFAULT_TEAM);
  state.current = { projects, clients, currentUser, team, clientBilling, workspace };
  // The chat room currently on screen, if any — its messages are read as they arrive.
  const activeChatRoom = useRef<string | null>(null);

  /** Take unread counts from the database. The open room is marked read instead. */
  const refreshChatUnread = useCallback(() => {
    loadChatUnread()
      .then(counts => {
        const open = activeChatRoom.current;
        if (open && !document.hidden) { delete counts[open]; markChatRead(open).catch(() => {}); }
        setChatUnreadByRoom(counts);
      })
      .catch(e => console.warn('Unread counts unavailable (has migration 005 been run?)', e));
  }, []);

  /* ── Toasts ── */
  const toastSeq = useRef(0);
  const toast = useCallback((icon: LucideIcon, title: string, msg = '') => {
    const id = ++toastSeq.current;
    setToasts(ts => [...ts, { id, icon, title, msg, leaving: false }]);
    setTimeout(() => {
      setToasts(ts => ts.map(t => (t.id === id ? { ...t, leaving: true } : t)));
      setTimeout(() => setToasts(ts => ts.filter(t => t.id !== id)), 350);
    }, 3500);
  }, []);

  /* ── Desktop notifications ── */
  useEffect(() => {
    const read = () => { setDesktopNotify(readDesktopNotify()); setMutedTeams(readMutedTeams()); };
    read();
    document.addEventListener('visibilitychange', read);
    return () => document.removeEventListener('visibilitychange', read);
  }, []);
  /** Turn one team's desktop alerts on or off in this browser, asking the browser's permission the first time. */
  const setDesktopNotifyTeam = useCallback(async (t: TeamId, on: boolean) => {
    if (!('Notification' in window)) return;
    if (on && Notification.permission === 'default') await Notification.requestPermission().catch(() => {});
    const muted = readMutedTeams().filter(id => id !== t).concat(on ? [] : [t]);
    try { localStorage.setItem(DESKTOP_NOTIFY_KEY, JSON.stringify(muted)); } catch {}
    const now = readDesktopNotify();
    setDesktopNotify(now);
    setMutedTeams(muted);
    if (on && now === 'granted') toast(BellRingIcon, `${teamById(t).name} desktop alerts on`, 'You’ll get them while this tab is open in the background.');
  }, [toast]);

  /* ── Sync indicator ── */
  useEffect(() => {
    if (sync !== 'ok') return;
    const t = setTimeout(() => setSync('hidden'), 2000);
    return () => clearTimeout(t);
  }, [sync]);

  /* ── Database ── */
  // Rows with a local change still being saved. Realtime updates for them are ignored so an older
  // echo from the server can't overwrite what the user is editing (e.g. while dragging the progress slider).
  const dirty = useRef(new Map<string, number>());
  const markDirty = (key: string, d: 1 | -1) => {
    const n = (dirty.current.get(key) || 0) + d;
    if (n > 0) dirty.current.set(key, n); else dirty.current.delete(key);
  };
  const mutationKey = (m: Mutation) => {
    const table = { project: 'projects', project_delete: 'projects', client: 'clients', client_delete: 'clients', member: 'team_members', member_delete: 'team_members' }[m.type as string];
    const id = 'entity' in m ? (m.entity as { id?: string }).id : 'id' in m ? m.id : undefined;
    return table && id ? `${table}:${id}` : null;
  };
  // Our own activity rows, so their realtime echo isn't added a second time.
  const ownActivity = useRef<string[]>([]);
  const reloadRef = useRef<() => void>(() => {});

  const persist = useCallback(async (m: Mutation) => {
    const key = mutationKey(m);
    if (key) markDirty(key, 1);
    // Only show the saving indicator if the write is noticeably slow.
    const slow = setTimeout(() => setSync('syncing'), 600);
    try {
      await write(m);
      setSync(s => (s === 'syncing' ? 'ok' : s === 'error' ? 'hidden' : s));
      return true;
    } catch (e) {
      console.warn('Save error', e);
      setSync('error');
      const denied = (e as { code?: string })?.code === '42501';
      if (m.type === 'project' && denied) {
        // Rejected by a permission rule (migration 003) — show why and restore the saved copy.
        toast(TriangleAlertIcon, 'Not allowed', (e as { message?: string }).message || 'You do not have permission to make that change.');
        reloadRef.current();
      } else if (m.type === 'member' || m.type === 'member_delete') toast(TriangleAlertIcon, 'Not saved', 'Only admins can change the team.');
      else if (m.type.endsWith('_delete')) toast(TriangleAlertIcon, 'Delete failed', 'The database did not remove it — it has been restored.');
      else toast(TriangleAlertIcon, 'Sync issue', 'Changes saved locally. Will retry on next action.');
      return false;
    } finally {
      clearTimeout(slow);
      // Keep the row protected briefly so the echo of this very write is absorbed quietly.
      if (key) setTimeout(() => markDirty(key, -1), 1500);
    }
  }, [toast]);

  /** Background refetch (initial load, reconnect, failed delete). Never shows a loading state. */
  const reload = useCallback(async () => {
    try {
      const data = await loadAll();
      setTeam(data.team);
      setTeamLoaded(true);
      // isPrivate / createdBy have no DB columns — keep what this browser knows.
      const prev = new Map(state.current.projects.map(p => [p.id, p]));
      setProjects(data.projects.map(p => {
        const old = prev.get(p.id);
        // Columns missing from the DB (before the migration) fall back to this browser's copy.
        return old ? { matterType: old.matterType, isPrivate: old.isPrivate, createdBy: old.createdBy, supervisor: old.supervisor, dueTime: old.dueTime, statusChangedAt: old.statusChangedAt, team: old.team, links: old.links, ...p } : p;
      }));
      setClients(data.clients);
      setActivity(data.activity);
      // Separate from loadAll so the app still works before migration 006 is run.
      loadFirmSettings().then(setFirm).catch(e => console.warn('Firm settings unavailable (has migration 006 been run?)', e));
      loadChannels().then(setChannels).catch(e => console.warn('Chat channels unavailable (has migration 027 been run?)', e));
      const user = data.team.find(m => m.email === sessionRef.current);
      if (user?.isAdmin) loadLastLogins().then(setLastLogins).catch(e => console.warn('Last logins unavailable (has migration 011 been run?)', e));
      if (user?.isAdmin) loadClientBilling().then(setClientBilling).catch(e => console.warn('Client billing unavailable (has migration 024 been run?)', e));
    } catch (e) {
      console.warn('DB load error — using local cache', e);
      setSync('error');
      // Don't hang on "loading" if the team list can't be read (e.g. migration 002 not run yet).
      setTeamLoaded(true);
    }
  }, []);
  reloadRef.current = reload;

  // Mount: theme, then follow the Supabase Auth session.
  useEffect(() => {
    try {
      LEGACY_KEYS.forEach(k => { localStorage.removeItem(k); sessionStorage.removeItem(k); });
      if (localStorage.getItem(THEME_KEY) === 'light') setIsDark(false);
      const ws = localStorage.getItem(WORKSPACE_KEY);
      if (TEAMS.some(t => t.id === ws)) setAdminWorkspace(ws as TeamId);
    } catch {}
    // A password-reset link signs the user in; they must set a new password before going anywhere.
    // Checked before the client reads the link (it clears the hash), and via its PASSWORD_RECOVERY event.
    if (/type=recovery/.test(location.hash)) setPasswordRecovery(true);
    const sb = getSupabase();
    if (!sb) { setSessionEmail(null); return; }
    sb.auth.getSession().then(({ data }) => setSessionEmail(data.session?.user.email?.toLowerCase() ?? null));
    const { data: sub } = sb.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') setPasswordRecovery(true);
      if (event === 'SIGNED_OUT') setPasswordRecovery(false);
      setSessionEmail(session?.user.email?.toLowerCase() ?? null);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  // While signed in: cached data → live data → realtime. On sign-out: clear everything.
  useEffect(() => {
    if (!sessionEmail) {
      setTeam([]); setProjects([]); setClients([]); setActivity([]); setChatMessages({}); setChatUnreadByRoom({}); setComments({}); setTaskFiles({}); setLastLogins(null); setClientBilling({}); setChannels(null);
      setTeamLoaded(false); setSelectedPid(null); setModal(null);
      return;
    }
    const snap = readCache(sessionEmail);
    if (snap) {
      setTeam(snap.team); setProjects(snap.projects); setClients(snap.clients); setActivity(snap.activity);
      setTeamLoaded(true);
    }
    reload();

    if (!getSupabase()) return;
    let connectedOnce = false;
    const catchUp = whenVisible(reload);
    const unsubscribe = subscribeLive('live:board', (c, row) => {
      // A task, client or member we can no longer see is removed like a deleted one; other vanished rows are skipped.
      if (!row && c.op !== 'DELETE' && !['projects', 'clients', 'team_members'].includes(c.table)) return;
      applyRealtime(c.table, { eventType: row ? c.op : 'DELETE', new: row ?? {}, old: { id: c.id } });
    }, () => {
      // After a dropped connection, quietly catch up on anything missed (in a background tab: once it's shown again).
      if (connectedOnce) catchUp.run();
      connectedOnce = true;
    });
    return () => { unsubscribe(); catchUp.stop(); };
  }, [sessionEmail, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Apply one realtime change to local state — only the affected row re-renders. */
  function applyRealtime(table: string, payload: { eventType: string; new: Record<string, unknown>; old: Record<string, unknown> }) {
    const row = payload.new as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const id = (payload.eventType === 'DELETE' ? payload.old?.id : row?.id) as string | undefined;

    if (table === 'activity') {
      if (payload.eventType !== 'INSERT') return;
      const i = ownActivity.current.indexOf(`${row.who}|${row.text}`);
      if (i > -1) { ownActivity.current.splice(i, 1); return; } // echo of our own entry
      setActivity(list => [rowToActivity(row), ...list].slice(0, 20));
      return;
    }
    if (table === 'task_files') {
      if (payload.eventType === 'DELETE') {
        setTaskFiles(all => Object.fromEntries(Object.entries(all).map(([pid, list]) => [pid, list.filter(f => f.id !== id)])));
      } else if (payload.eventType === 'INSERT') {
        const f = rowToTaskFile(row);
        setTaskFiles(all => (!all[f.projectId] || all[f.projectId].some(x => x.id === f.id) ? all
          : { ...all, [f.projectId]: [...all[f.projectId], f] }));
      }
      return;
    }
    if (table === 'task_comments') {
      if (payload.eventType === 'DELETE') {
        setComments(all => Object.fromEntries(Object.entries(all).map(([pid, list]) => [pid, list.filter(c => c.id !== id)])));
      } else if (payload.eventType === 'INSERT') {
        const c = rowToComment(row);
        // Only tasks whose comments are loaded; the rest load fresh when opened.
        setComments(all => (!all[c.projectId] || all[c.projectId].some(x => x.id === c.id) ? all
          : { ...all, [c.projectId]: [...all[c.projectId], c] }));
      } else if (payload.eventType === 'UPDATE') {
        // Likes changed (migration 027) — the only edit a comment gets.
        const c = rowToComment(row);
        if (likePending.current.has(c.id)) return; // our own toggle is still on its way
        setComments(all => (all[c.projectId] ? { ...all, [c.projectId]: all[c.projectId].map(x => (x.id === c.id ? c : x)) } : all));
      }
      return;
    }
    if (!id || dirty.current.has(`${table}:${id}`)) return;

    const upsertOrDelete = <T extends { id: string }>(list: T[], item: T | null): T[] => {
      if (!item) return list.filter(x => x.id !== id);
      const i = list.findIndex(x => x.id === id);
      if (i === -1) return [...list, item];
      if (JSON.stringify(list[i]) === JSON.stringify(item)) return list; // nothing actually changed
      return list.map(x => (x.id === id ? item : x));
    };
    const isDelete = payload.eventType === 'DELETE';

    if (table === 'team_members') {
      const next = isDelete ? null : rowToMember(row);
      const me = state.current.currentUser;
      setTeam(ms => upsertOrDelete(ms, next));
      // Moved to another team (migration 027): the tasks and activity this member may see changed.
      if (next && me && next.id === me.id && next.team !== me.team) reloadRef.current();
    } else if (table === 'projects') {
      setProjects(ps => {
        const old = ps.find(x => x.id === id);
        const next = isDelete ? null : rowToProject(row);
        return upsertOrDelete(ps, next && old ? { matterType: old.matterType, isPrivate: old.isPrivate, createdBy: old.createdBy, supervisor: old.supervisor, dueTime: old.dueTime, statusChangedAt: old.statusChangedAt, team: old.team, links: old.links, ...next } : next);
      });
      if (isDelete) setSelectedPid(cur => (cur === id ? null : cur));
    } else if (table === 'clients') {
      setClients(cs => upsertOrDelete(cs, isDelete ? null : rowToClient(row)));
    }
  }

  // Keep the per-user cache fresh (only once real data for a member is loaded).
  useEffect(() => {
    if (authStatus !== 'signedIn' || !sessionEmail) return;
    try {
      const snap: Snapshot = { owner: sessionEmail, team, projects, clients, activity };
      localStorage.setItem(CACHE_KEY, JSON.stringify(snap));
    } catch {}
  }, [authStatus, sessionEmail, team, projects, activity, clients]);

  // Theme attribute.
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
    try { localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light'); } catch {}
  }, [isDark]);

  // Chat realtime — only while signed in.
  useEffect(() => {
    if (!getSupabase() || !currentUserId) return;
    let connectedOnce = false;
    const catchUp = whenVisible(refreshChatUnread);
    const unsubscribe = subscribeLive('live:chat', (c, row) => {
      if (c.table === 'chat_channels') {
        // Created, renamed, members changed or deleted — or this member was taken out of it (row hidden).
        const id = String(c.id);
        setChannels(list => {
          if (!list) return list;
          const rest = list.filter(x => x.id !== id);
          return row ? [...rest, rowToChannel(row)].sort((a, b) => a.position - b.position) : rest;
        });
        if (row) refreshChatUnread();
        else {
          setChatUnreadByRoom(u => { const { [id]: _gone, ...others } = u; void _gone; return others; });
          setChatMessages(all => { const { [id]: _gone, ...others } = all; void _gone; return others; });
        }
        return;
      }
      if (c.table === 'messages' && c.op === 'DELETE') return; // only a whole channel's messages are ever removed
      if (!row) return; // a room this member can't see
      const msg = rowToMessage(row);
      if (c.op === 'INSERT') {
        setChatMessages(all => {
          const list = all[msg.room] || [];
          if (list.some(m => m.id === msg.id)) return all;
          // Replace our own optimistic copy instead of showing it twice.
          const optIdx = list.findIndex(m => String(m.id).startsWith('opt_') && m.who === msg.who && m.text === msg.text);
          const next = optIdx > -1 ? list.map((m, i) => (i === optIdx ? msg : m)) : [...list, msg];
          return { ...all, [msg.room]: next };
        });
        if (msg.who === currentUserId || msg.deleted) return;
        if (activeChatRoom.current === msg.room && !document.hidden) markChatRead(msg.room).catch(() => {});
        else setChatUnreadByRoom(u => ({ ...u, [msg.room]: (u[msg.room] || 0) + 1 }));
      } else {
        // A message deleted by its sender becomes a placeholder for everyone; it no longer counts as unread.
        setChatMessages(all => (all[msg.room] ? { ...all, [msg.room]: all[msg.room].map(m => (m.id === msg.id ? msg : m)) } : all));
        if (msg.deleted && msg.who !== currentUserId) refreshChatUnread();
      }
    }, () => {
      // On a reconnect, re-read the counts so nothing missed while offline is lost (the first connect is covered below).
      if (connectedOnce) catchUp.run();
      connectedOnce = true;
    });
    // Counts don't depend on realtime connecting; also re-read them when the tab comes back — at most once a minute,
    // since live updates keep them current in between and switching tabs often would otherwise recount every time.
    refreshChatUnread();
    let lastVisibleRefresh = Date.now();
    const onVisible = () => {
      if (document.hidden || Date.now() - lastVisibleRefresh < 60_000) return;
      lastVisibleRefresh = Date.now();
      refreshChatUnread();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => { unsubscribe(); catchUp.stop(); document.removeEventListener('visibilitychange', onVisible); };
  }, [currentUserId, refreshChatUnread]);

  // Notifications (migration 020): loaded on sign-in, then kept live on this member's own channel.
  useEffect(() => {
    if (!getSupabase() || !currentUserId) { setNotifications(null); setNotificationsError(null); return; }
    let live = true;
    const load = () => loadNotifications()
      .then(list => { if (live) { setNotifications(list); setNotificationsError(null); } })
      .catch(e => {
        console.warn('Notifications unavailable (has migration 020 been run?)', e);
        if (live) setNotificationsError((e as { message?: string })?.message || 'Unknown error');
      });
    loadNotificationsRef.current = () => { setNotificationsError(null); load(); };
    load();
    let connectedOnce = false;
    const catchUp = whenVisible(load);
    const unsubscribe = subscribeLive(`live:member:${currentUserId}`, (c, row) => {
      if (c.table !== 'notifications' || !row) return;
      const n = rowToNotification(row);
      setNotifications(list => [n, ...(list || []).filter(x => x.id !== n.id)].sort((a, b) => b.time.localeCompare(a.time)));
      if (c.op !== 'INSERT') return;
      const { projects: ps, team: t, workspace: ws } = state.current;
      const task = ps.find(p => p.id === n.projectId);
      const title = task?.title ?? 'a task';
      const who = t.find(m => m.id === n.actor)?.name.split(' ')[0] ?? 'Someone';
      const [icon, what] = NOTIFICATION_KINDS[n.kind];
      // Admins: say when it's about the other team's task, since it isn't counted in this workspace.
      const other = task && (task.team ?? DEFAULT_TEAM) !== ws ? ` · ${teamById(task.team ?? DEFAULT_TEAM).name}` : '';
      toast(icon, `${who} ${what}${other}`, title);
      // Desktop notification when the app isn't in front. The tag makes several open tabs show it only once.
      // Each team's alerts are switched separately; admins see which team it's from.
      const team = task?.team ?? state.current.currentUser?.team ?? DEFAULT_TEAM;
      if (readDesktopNotify() === 'granted' && !readMutedTeams().includes(team)
        && (document.visibilityState !== 'visible' || !document.hasFocus())) {
        try {
          const label = state.current.currentUser?.isAdmin ? `${teamById(team).name} · ` : '';
          const sys = new Notification(`${label}${who} ${what}`, { body: title, icon: '/logo.jpg', tag: `retrieve-notification-${n.id}` });
          sys.onclick = () => { window.focus(); if (task) setSelectedPid(task.id); sys.close(); };
        } catch (e) { console.warn('Desktop notification failed', e); } // e.g. mobile browsers, which only allow them from a service worker
      }
    }, () => {
      // After a dropped connection, catch up on anything missed (in a background tab: once it's shown again).
      if (connectedOnce) catchUp.run();
      connectedOnce = true;
    });
    return () => { live = false; unsubscribe(); catchUp.stop(); };
  }, [currentUserId, toast]);

  /** Mark notifications seen (all of them when `ids` is left out). Shown as seen right away. */
  const markSeen = useCallback((ids?: number[]) => {
    if (ids && !ids.length) return;
    setNotifications(list => list && list.map(n => (!ids || ids.includes(n.id) ? { ...n, seen: true } : n)));
    markNotificationsSeen(ids).catch(e => console.warn('Could not mark notifications seen', e));
  }, []);

  // Opening a task counts as seeing what happened on it.
  useEffect(() => {
    if (!selectedPid || !notifications) return;
    markSeen(notifications.filter(n => !n.seen && n.projectId === selectedPid).map(n => n.id));
  }, [selectedPid, notifications, markSeen]);

  // Last seen (migration 019): a saved session never signs in again, so record use of the app while it's open —
  // at most once an hour per tab, however often the tab is switched back to.
  useEffect(() => {
    if (!getSupabase() || !currentUserId) return;
    let last = 0;
    const touch = () => {
      if (document.hidden || Date.now() - last < 60 * 60_000) return;
      last = Date.now();
      touchLastSeen().catch(e => { last = 0; console.warn('Last seen not recorded (has migration 019 been run?)', e); });
    };
    touch();
    // Checked every 5 minutes (no request unless an hour has passed), so a tab left open reports within 5 minutes of the hour.
    const timer = setInterval(touch, 5 * 60_000);
    document.addEventListener('visibilitychange', touch);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', touch); };
  }, [currentUserId]);

  /** Admins: re-read when each member was last seen (the dashboard keeps it current). */
  const refreshLastLogins = useCallback(() => {
    if (!state.current.currentUser?.isAdmin) return;
    loadLastLogins().then(setLastLogins).catch(e => console.warn('Last logins unavailable (has migration 011 been run?)', e));
  }, []);

  /* ── Auth (Supabase Auth — passwords never touch this code) ── */
  /** Returns an error message, or null on success. */
  const login = async (email: string, password: string) => {
    const sb = getSupabase();
    if (!sb) return 'The app is not connected to the database.';
    const { error } = await sb.auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
    if (!error) return null;
    if (/invalid login/i.test(error.message)) return 'Incorrect email or password.';
    if (/rate limit|too many/i.test(error.message)) return 'Too many attempts. Please wait a few minutes and try again.';
    if (/not confirmed/i.test(error.message)) return 'Please accept your invitation email first.';
    return error.message;
  };
  const logout = async () => {
    try { localStorage.removeItem(CACHE_KEY); } catch {}
    await getSupabase()?.auth.signOut();
    setSessionEmail(null);
  };
  /** Emails a link to /reset-password where the user sets a new password. */
  const sendPasswordEmail = async (email: string) => {
    // Always sent by our server through Resend, never Supabase's built-in mailer (it allows only a few emails an hour).
    try {
      const res = await fetch('/api/auth/password-reset', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }),
      });
      if (res.ok) return null;
      const json = await res.json().catch(() => ({}));
      return typeof json.error === 'string' ? json.error : `Request failed (${res.status}).`;
    } catch {
      return 'Could not reach the server. Check your connection and try again.';
    }
  };

  /* ── Activity ── */
  /** `about`: the task(s) the entry mentions — entries about administration tasks are hidden from members (migration 016). */
  const addActivity = (who: string, text: string, about: Project[] = []) => {
    const restricted = about.some(p => isAdministrationTask(p, state.current.team));
    // Shown in the feed of the team whose task it's about (migration 027).
    const team = about[0]?.team ?? state.current.workspace;
    setActivity(list =>
      [{ who, text, time: 'Just now', team }, ...list.map(a => (a.time === 'Just now' ? { ...a, time: 'Minutes ago' } : a))].slice(0, 20),
    );
    ownActivity.current.push(`${who}|${text}`);
    persist({ type: 'activity', entity: { who, text, restricted, team } });
  };
  const me = () => state.current.currentUser?.id ?? '';

  /* ── Projects ── */
  const saveProject = (p: Project) => {
    setProjects(ps => (ps.some(x => x.id === p.id) ? ps.map(x => (x.id === p.id ? p : x)) : [...ps, p]));
    return persist({ type: 'project', entity: p });
  };
  /** Email people newly put on a task — only after the row is saved, since the server reads it back. */
  const notifyAssigned = (saved: Promise<boolean>, pid: string, ids: string[]) => {
    const others = ids.filter(id => id !== me());
    if (!others.length) return;
    saved.then(ok => ok && sendMatterAssignmentEmail(pid, others)).then(n => {
      if (n) toast(MailIcon, 'Assignees notified', `Email sent to ${n} ${n === 1 ? 'person' : 'people'}.`);
    });
  };
  const patchProject = (id: string, patch: Partial<Project>) => {
    const p = state.current.projects.find(x => x.id === id);
    if (!p) return null;
    const next = { ...p, ...patch };
    const saved = saveProject(next);
    if (patch.assignees) notifyAssigned(saved, id, patch.assignees.filter(a => !p.assignees.includes(a)));
    return next;
  };
  /** Returns whether the status changed now. Supervisor Review first asks who reviews it (see sendToReview).
   *  Leaving Supervisor Review removes the supervisor. */
  const setStatus = (id: string, status: StatusId) => {
    if (status === 'review') { setModal({ kind: 'supervisor', pid: id }); return false; }
    const leavingReview = state.current.projects.find(x => x.id === id)?.status === 'review';
    // The database stamps statusChangedAt too; set it here so the card moves to the top of its Kanban column right away.
    const moved = { status, statusChangedAt: new Date().toISOString() };
    const p = patchProject(id, leavingReview ? { ...moved, supervisor: undefined } : moved);
    if (!p) return false;
    addActivity(me(), `moved <b>${p.title}</b> to ${stat(status).label}`, [p]);
    return true;
  };
  const memberName = (id: string) => state.current.team.find(e => e.id === id)?.name.split(' ')[0] || 'someone';
  /** Move a task to Supervisor Review with the chosen supervisor; it then shows in their My Tasks. */
  const sendToReview = (id: string, supervisor: string) => {
    const p = patchProject(id, { status: 'review', supervisor, statusChangedAt: new Date().toISOString() });
    if (!p) return;
    addActivity(me(), `sent <b>${p.title}</b> to ${memberName(supervisor)} for supervisor review`, [p]);
  };
  const setSupervisor = (id: string, supervisor: string) => {
    const p = patchProject(id, { supervisor: supervisor || undefined });
    if (!p) return;
    addActivity(me(), supervisor ? `made ${memberName(supervisor)} supervisor of <b>${p.title}</b>` : `removed the supervisor of <b>${p.title}</b>`, [p]);
  };
  const progressTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const setProgress = (id: string, progress: number) => {
    setProjects(ps => ps.map(p => (p.id === id ? { ...p, progress } : p)));
    // Debounce DB save — only write after the user stops dragging for 800ms.
    // The row stays protected from realtime echoes for the whole drag.
    const timers = progressTimers.current;
    if (timers.has(id)) clearTimeout(timers.get(id));
    else markDirty(`projects:${id}`, 1);
    timers.set(id, setTimeout(() => {
      timers.delete(id);
      const p = state.current.projects.find(x => x.id === id);
      if (p) persist({ type: 'project', entity: p }).finally(() => markDirty(`projects:${id}`, -1));
      else markDirty(`projects:${id}`, -1);
    }, 800));
  };
  const togglePrivacy = (id: string) => {
    const p = state.current.projects.find(x => x.id === id);
    if (!p) return;
    if (p.createdBy && p.createdBy !== state.current.currentUser?.id) {
      toast(LockIcon, 'Cannot change', 'Only the person who created this task can change its visibility.');
      return;
    }
    const priv = !p.isPrivate;
    if (priv && !canMakePrivate(state.current.currentUser)) {
      toast(LockIcon, 'Admins only', 'Only admins can make a task private.');
      return;
    }
    patchProject(id, { isPrivate: priv });
    toast(priv ? LockIcon : GlobeIcon, priv ? 'Task is now private' : 'Task is now public',
      priv ? 'Only you can see this task.' : 'Visible to the whole team.');
  };
  const addTimeLog = (pid: string, log: TimeLog) => {
    const p = state.current.projects.find(x => x.id === pid);
    if (!p) return null;
    return patchProject(pid, { timeLogs: [...p.timeLogs, log] });
  };
  /** The entry at `index`, if it's still `expected` — the list may have changed (realtime) since it was shown. */
  const timeLogAt = (pid: string, index: number, expected: TimeLog) => {
    const p = state.current.projects.find(x => x.id === pid);
    const log = p?.timeLogs[index];
    if (!p || !log) return null;
    if (JSON.stringify(log) !== JSON.stringify(expected)) {
      toast(TriangleAlertIcon, 'Entry changed', 'This time entry was changed by someone else — please try again.');
      return null;
    }
    // Anyone who can see the task edits or deletes its entries (migration 023).
    if (!state.current.currentUser || !canSeeMatter(p, state.current.currentUser, state.current.team)) {
      toast(LockIcon, 'Cannot change', 'You can only change time entries on tasks you can see.');
      return null;
    }
    return p;
  };
  const updateTimeLog = (pid: string, index: number, expected: TimeLog, log: TimeLog) => {
    const p = timeLogAt(pid, index, expected);
    if (!p) return null;
    const next = patchProject(pid, { timeLogs: p.timeLogs.map((l, i) => (i === index ? log : l)) });
    addActivity(me(), `edited a time entry on <b>${p.title}</b>`, [p]);
    return next;
  };
  const removeTimeLog = (pid: string, index: number, expected: TimeLog) => {
    if (!timeLogAt(pid, index, expected)) return;
    setConfirmState({
      title: 'Delete time entry?',
      msg: `${expected.hours}h — "${expected.desc}" will be permanently removed.`,
      confirmLabel: 'Delete',
      onConfirm: () => {
        const p = timeLogAt(pid, index, expected);
        if (!p) return;
        patchProject(pid, { timeLogs: p.timeLogs.filter((_, i) => i !== index) });
        addActivity(me(), `removed <b>${expected.hours}h</b> from <b>${p.title}</b>`, [p]);
        toast(Trash2Icon, 'Time entry deleted', `${expected.hours}h removed from ${p.title}`);
      },
    });
  };
  const setAssignees = (id: string, assignees: string[]) => {
    const user = state.current.currentUser;
    if (!user?.isAdmin) { toast(LockIcon, 'Admins only', 'Only admins can reassign a task.'); return; }
    const before = state.current.projects.find(x => x.id === id);
    const p = patchProject(id, { assignees });
    if (!p || !before) return;
    const names = assignees.map(a => state.current.team.find(e => e.id === a)?.name.split(' ')[0]).filter(Boolean).join(', ');
    addActivity(user.id, `assigned <b>${p.title}</b> to ${names || 'nobody'}`, [before, p]);
  };
  const renameProject = (id: string, title: string) => {
    const p = state.current.projects.find(x => x.id === id);
    if (!p || !title || title === p.title) return false;
    if (!canEditTitle(p, state.current.currentUser)) {
      toast(LockIcon, 'Cannot rename', 'Only admins and the person who created this task can rename it.');
      return false;
    }
    patchProject(id, { title });
    addActivity(me(), `renamed <b>${p.title}</b> to <b>${title}</b>`, [p]);
    return true;
  };
  /** Put a billable time entry on, or take it off, the client's invoice. Admins only. */
  const setLogInInvoice = (pid: string, index: number, inInvoice: boolean) => {
    if (!state.current.currentUser?.isAdmin) { toast(LockIcon, 'Admins only', 'Only admins can choose what goes on an invoice.'); return; }
    const p = state.current.projects.find(x => x.id === pid);
    if (!p?.timeLogs[index]) return;
    patchProject(pid, { timeLogs: p.timeLogs.map((l, i) => (i === index ? { ...l, inInvoice } : l)) });
  };
  const archiveProject = (id: string) => {
    setStatus(id, 'archive');
    toast(ArchiveIcon, 'Task archived', 'Moved to Archive.');
  };
  const deleteProject = (id: string) => {
    const p = state.current.projects.find(x => x.id === id);
    if (!p) return;
    if (!canDeleteMatter(p, state.current.currentUser)) {
      toast(LockIcon, 'Cannot delete', 'Only admins and the person who created this task can delete it.');
      return;
    }
    setConfirmState({
      title: 'Delete task?',
      msg: `"${p.title}" and its time log will be permanently removed. This cannot be undone.`,
      confirmLabel: 'Delete task',
      onConfirm: async () => {
        setProjects(ps => ps.filter(x => x.id !== id));
        setSelectedPid(cur => (cur === id ? null : cur));
        const files = await loadTaskFiles(id).catch(() => [] as TaskFile[]);
        if (await persist({ type: 'project_delete', id })) {
          // The file list goes with the task; also clear the stored files (best effort — storage only lets uploaders and admins).
          files.forEach(f => removeAttachment(f.path).catch(() => {}));
          addActivity(me(), `deleted task <b>${p.title}</b>`, [p]);
          toast(Trash2Icon, 'Task deleted', p.title);
        } else reload();
      },
    });
  };
  const createProject = (data: Pick<Project, 'title' | 'client' | 'area' | 'status' | 'priority' | 'assignees' | 'due' | 'dueTime' | 'notes' | 'isPrivate' | 'matterType' | 'supervisor' | 'links'>) => {
    const p: Project = {
      // New tasks go on the board of the workspace they're created in.
      ...data, team: state.current.workspace, id: 'p' + Date.now(), progress: 0, created: today(), timeLogs: [], files: [], createdBy: me(), statusChangedAt: new Date().toISOString(),
    };
    notifyAssigned(saveProject(p), p.id, p.assignees);
    addActivity(me(), `created task <b>${p.title}</b>`, [p]);
    return p;
  };

  /* ── Task files ── */
  const loadFilesFor = useCallback(async (pid: string) => {
    try {
      const list = await loadTaskFiles(pid);
      setTaskFiles(all => ({ ...all, [pid]: list }));
    } catch (e) { console.warn('Files unavailable (has migration 013 been run?)', e); }
  }, []);
  /** Upload files to a task, one by one. Files over 5 MB or of other types are skipped with a message. */
  const uploadTaskFiles = async (pid: string, files: File[], onProgress?: (done: number, total: number) => void) => {
    const who = me();
    const p = state.current.projects.find(x => x.id === pid);
    if (!who || !p) return 0;
    const ok = files.filter(f => {
      const err = checkFile(f);
      if (err) toast(TriangleAlertIcon, 'File not attached', err);
      return !err;
    });
    let added = 0;
    for (const [i, f] of ok.entries()) {
      onProgress?.(i, ok.length);
      let uploaded: { path: string } | null = null;
      try {
        const a = await uploadAttachment(`tasks/${pid}`, f);
        uploaded = a;
        const row = await addTaskFile(pid, who, a);
        setTaskFiles(all => ({ ...all, [pid]: (all[pid] || []).some(x => x.id === row.id) ? all[pid] : [...(all[pid] || []), row] }));
        added++;
      } catch (e) {
        console.warn('Upload error', e);
        if (uploaded) removeAttachment(uploaded.path).catch(() => {}); // don't leave a file nobody can see
        toast(TriangleAlertIcon, 'Upload failed', `${f.name}: ${(e as { message?: string })?.message || 'please try again.'}`);
      }
    }
    onProgress?.(ok.length, ok.length);
    if (added) {
      addActivity(who, added === 1 ? `attached <b>${ok[0].name}</b> to <b>${p.title}</b>` : `attached ${added} files to <b>${p.title}</b>`, [p]);
      toast(PaperclipIcon, added === 1 ? 'File attached' : `${added} files attached`, p.title);
    }
    return added;
  };
  const removeTaskFile = (pid: string, f: TaskFile) => {
    setConfirmState({
      title: 'Delete file?',
      msg: `"${f.name}" will be permanently removed from this task.`,
      confirmLabel: 'Delete file',
      onConfirm: async () => {
        setTaskFiles(all => ({ ...all, [pid]: (all[pid] || []).filter(x => x.id !== f.id) }));
        try {
          await removeAttachment(f.path);
          await deleteTaskFile(f.id);
          toast(Trash2Icon, 'File deleted', f.name);
        } catch (e) {
          console.warn('File delete error', e);
          toast(TriangleAlertIcon, 'Delete failed', 'Only the person who uploaded a file, or an admin, can delete it.');
          loadFilesFor(pid);
        }
      },
    });
  };

  /* ── Task comments ── */
  const loadTaskComments = useCallback(async (pid: string) => {
    try {
      const list = await loadComments(pid);
      setComments(all => ({ ...all, [pid]: list }));
    } catch (e) { console.warn('Comments unavailable (has migration 011 been run?)', e); }
  }, []);
  /** Returns whether it saved. `mentions`: member ids the comment @mentions (they're notified, migration 021). */
  const postComment = async (pid: string, text: string, mentions: string[] = []) => {
    const who = me();
    const p = state.current.projects.find(x => x.id === pid);
    if (!who || !p || !text.trim()) return false;
    try {
      const c = await addComment(pid, who, text.trim(), mentions);
      setComments(all => ({ ...all, [pid]: (all[pid] || []).some(x => x.id === c.id) ? all[pid] : [...(all[pid] || []), c] }));
      addActivity(who, `commented on <b>${p.title}</b>`, [p]);
      if (p.assignees.some(a => a !== who)) sendCommentEmail(c.id).then(n => {
        if (n) toast(MailIcon, 'Assignees notified', `Email sent to ${n} ${n === 1 ? 'person' : 'people'}.`);
      });
      return true;
    } catch (e) {
      console.warn('Comment error', e);
      toast(TriangleAlertIcon, 'Comment not posted', 'Please try again.');
      return false;
    }
  };
  /** Comments with a like toggle still on its way — their live echoes are skipped. */
  const likePending = useRef(new Set<string>());
  /** Thumbs up a comment, or take it back (migration 027). Shown right away; undone if it fails. */
  const toggleLike = async (pid: string, id: string) => {
    const who = me();
    const c = (comments[pid] || []).find(x => x.id === id);
    if (!who || !c || likePending.current.has(id)) return;
    const setLikes = (likes: string[]) =>
      setComments(all => ({ ...all, [pid]: (all[pid] || []).map(x => (x.id === id ? { ...x, likes } : x)) }));
    setLikes(c.likes.includes(who) ? c.likes.filter(x => x !== who) : [...c.likes, who]);
    likePending.current.add(id);
    try {
      setLikes(await toggleCommentLike(id));
    } catch (e) {
      console.warn('Like error', e);
      setLikes(c.likes);
      toast(TriangleAlertIcon, 'Not saved', 'The like could not be saved. Please try again.');
    } finally {
      likePending.current.delete(id);
    }
  };
  const removeComment = (pid: string, id: string) => {
    setConfirmState({
      title: 'Delete comment?',
      msg: 'This comment will be permanently removed.',
      confirmLabel: 'Delete',
      onConfirm: async () => {
        setComments(all => ({ ...all, [pid]: (all[pid] || []).filter(c => c.id !== id) }));
        try {
          await deleteComment(id);
          toast(MessageSquareIcon, 'Comment deleted');
        } catch (e) {
          console.warn('Comment delete error', e);
          toast(TriangleAlertIcon, 'Delete failed', 'The comment could not be removed — it has been restored.');
          loadTaskComments(pid);
        }
      },
    });
  };

  /* ── Clients ── */
  const saveClient = (c: Client) => {
    setClients(cs => (cs.some(x => x.id === c.id) ? cs.map(x => (x.id === c.id ? c : x)) : [...cs, c]));
    return persist({ type: 'client', entity: c });
  };
  /** Admins: set a client's monthly retainer, regular hours under retainer and hourly rate. The client row must already be saved. */
  const saveClientBilling = async (b: ClientBilling) => {
    const prev = state.current.clientBilling[b.clientId];
    setClientBilling(m => ({ ...m, [b.clientId]: b }));
    try {
      await writeClientBilling(b);
      return true;
    } catch (e) {
      console.warn('Client billing save error', e);
      setClientBilling(m => { const next = { ...m }; if (prev) next[b.clientId] = prev; else delete next[b.clientId]; return next; });
      toast(TriangleAlertIcon, 'Billing terms not saved', 'Has migration 024 been run? Only admins can set billing terms.');
      return false;
    }
  };
  const deleteClient = (id: string, onDeleted?: () => void) => {
    const c = state.current.clients.find(x => x.id === id);
    if (!c) return;
    const n = state.current.projects.filter(p => p.client === c.name).length;
    setConfirmState({
      title: 'Delete client?',
      msg: `"${c.name}" will be permanently removed from your client list.` +
        (n ? ` Its ${n} task${n === 1 ? '' : 's'} will stay on the board under the same client name.` : '') +
        ' This cannot be undone.',
      confirmLabel: 'Delete client',
      onConfirm: async () => {
        setClients(cs => cs.filter(x => x.id !== id));
        onDeleted?.();
        if (await persist({ type: 'client_delete', id })) toast(Trash2Icon, 'Client removed', `${c.name} deleted.`);
        else reload();
      },
    });
  };

  /* ── Team (team_members table — the database only lets admins change it) ── */
  const saveMember = async (m: Member) => {
    const prev = team;
    setTeam(ts => (ts.some(x => x.id === m.id) ? ts.map(x => (x.id === m.id ? m : x)) : [...ts, m]));
    const ok = await persist({ type: 'member', entity: m });
    if (!ok) setTeam(prev);
    return ok;
  };
  const deleteMember = (id: string) => {
    const e = team.find(x => x.id === id);
    if (!e) return;
    if (e.isAdmin) { toast(TriangleAlertIcon, 'Cannot delete', 'Cannot remove the firm admin.'); return; }
    setConfirmState({
      title: 'Remove team member?',
      msg: `Remove ${e.name} from the team? They will lose access immediately. Their tasks and time logs remain.`,
      confirmLabel: 'Remove',
      onConfirm: async () => {
        setTeam(ts => ts.filter(x => x.id !== id));
        if (await persist({ type: 'member_delete', id })) toast(Trash2Icon, 'Member removed', e.name);
        else reload();
      },
    });
  };

  /* ── Chat ── */
  const loadRoom = useCallback(async (room: string) => {
    try {
      const msgs = await loadMessages(room);
      setChatMessages(all => ({ ...all, [room]: msgs }));
    } catch (e) { console.warn('Chat load error', e); }
  }, []);
  const sendMessage = (room: string, text: string, attachment?: ChatMessage['attachment']) => {
    const who = state.current.currentUser?.id;
    if (!who || !text.trim()) return Promise.resolve(false);
    const optimistic: ChatMessage = { id: 'opt_' + Date.now(), room, who, text, time: new Date().toISOString(), ...(attachment ? { attachment } : {}) };
    setChatMessages(all => ({ ...all, [room]: [...(all[room] || []), optimistic] }));
    return write({ type: 'message', entity: { room, who, text, attachment } }).then(() => true, e => {
      console.warn('Chat send error', e);
      setChatMessages(all => ({ ...all, [room]: (all[room] || []).filter(m => m.id !== optimistic.id) }));
      if (attachment) toast(TriangleAlertIcon, 'Not sent', 'The file could not be sent. Please try again.');
      return false;
    });
  };
  /** Delete your own message: everyone then sees "This message was deleted". Its file is removed from storage. */
  const deleteChatMessage = (m: ChatMessage) => {
    if (m.who !== state.current.currentUser?.id || m.deleted || String(m.id).startsWith('opt_')) return;
    setConfirmState({
      title: 'Delete message?',
      msg: `It will be removed for everyone in this conversation${m.attachment ? ', including the attached file' : ''}. They'll see that a message was deleted.`,
      confirmLabel: 'Delete',
      onConfirm: async () => {
        const mark = (deleted: boolean) => setChatMessages(all => ({
          ...all, [m.room]: (all[m.room] || []).map(x => (x.id === m.id ? (deleted ? { ...x, deleted: true, text: '', attachment: undefined } : m) : x)),
        }));
        mark(true);
        try {
          await deleteMessage(m.id);
          if (m.attachment) removeAttachment(m.attachment.path).catch(() => {});
        } catch (e) {
          console.warn('Message delete error', e);
          mark(false);
          toast(TriangleAlertIcon, 'Not deleted', 'The message could not be deleted. Please try again.');
        }
      },
    });
  };
  /** Upload a file to a chat room and post it as a message (the caption, or the file name, is its text). */
  const sendChatFile = async (room: string, file: File, caption = '') => {
    const err = checkFile(file);
    if (err) { toast(TriangleAlertIcon, 'File not sent', err); return false; }
    let a;
    try {
      a = await uploadAttachment(`chat/${room}`, file);
    } catch (e) {
      console.warn('Chat upload error', e);
      toast(TriangleAlertIcon, 'Upload failed', `${file.name}: ${(e as { message?: string })?.message || 'please try again.'}`);
      return false;
    }
    const sent = await sendMessage(room, caption.trim() || a.name, a);
    if (!sent) removeAttachment(a.path).catch(() => {});
    return sent;
  };
  /** Admin-only (enforced by RLS). Returns whether it saved. */
  const saveFirm = async (next: FirmSettings) => {
    try {
      await saveFirmSettings(next);
      setFirm(next);
      return true;
    } catch (e) {
      console.warn('Firm settings save error', e);
      return false;
    }
  };
  /** The chat page reports which room is open (null when it closes); that room counts as read. */
  const setActiveChatRoom = useCallback((room: string | null) => {
    activeChatRoom.current = room;
    if (!room) return;
    setChatUnreadByRoom(u => (u[room] ? { ...u, [room]: 0 } : u));
    markChatRead(room).catch(e => console.warn('Could not mark chat read', e));
  }, []);

  /* ── Chat channels (migration 027, admins manage them) ── */
  /** Returns whether it saved. */
  const saveChannel = async (c: ChatChannel) => {
    const who = me();
    if (!state.current.currentUser?.isAdmin) { toast(LockIcon, 'Admins only', 'Only admins can change channels.'); return false; }
    try {
      const saved = await writeChannel(c, who);
      setChannels(list => [...(list || []).filter(x => x.id !== saved.id), saved].sort((a, b) => a.position - b.position));
      refreshChatUnread();
      return true;
    } catch (e) {
      console.warn('Channel save error', e);
      toast(TriangleAlertIcon, 'Channel not saved', (e as { message?: string })?.message || 'Please try again.');
      return false;
    }
  };
  /** Asks first; `onDeleted` runs once the channel is gone. */
  const deleteChannel = (c: ChatChannel, onDeleted?: () => void) => {
    setConfirmState({
      title: `Delete #${c.name}?`,
      msg: 'The channel and all of its messages will be permanently removed for everyone. This cannot be undone.',
      confirmLabel: 'Delete channel',
      onConfirm: async () => {
        try {
          await removeChannel(c.id);
          setChannels(list => (list || []).filter(x => x.id !== c.id));
          setChatMessages(all => { const { [c.id]: _gone, ...others } = all; void _gone; return others; });
          toast(Trash2Icon, 'Channel deleted', `#${c.name}`);
          onDeleted?.();
        } catch (e) {
          console.warn('Channel delete error', e);
          toast(TriangleAlertIcon, 'Delete failed', 'The channel could not be deleted. Please try again.');
        }
      },
    });
  };

  /* ── Misc ── */
  const emp = (id: string) => team.find(e => e.id === id);
  // Channels this member is in (from the database, migration 027; the built-in list until it has loaded or if it can't).
  const chatChannels: ChatChannel[] = channels ?? DEFAULT_CHANNELS
    .filter(c => !c.billingOnly || !!currentUser?.isAdmin)
    .map(({ billingOnly: _b, ...c }) => { void _b; return c; });
  // Rooms listed on the chat page: those channels plus a DM with each teammate.
  // The sidebar total only counts these, so it always matches the badges on the chat page.
  const chatRoomIds = currentUser ? [
    ...chatChannels.map(c => c.id),
    ...team.filter(e => e.id !== currentUser.id).map(e => dmRoom(currentUser.id, e.id)),
  ] : [];
  const chatUnread = chatRoomIds.reduce((n, id) => n + (chatUnreadByRoom[id] || 0), 0);
  const openPanel = (id: string) => setSelectedPid(cur => (cur === id ? null : id));
  const clearSavedState = () => {
    localStorage.removeItem(CACHE_KEY);
    toast(Trash2Icon, 'Cache cleared', 'Reloading from the database…');
    reload();
  };

  /** Admins: show another team's workspace. */
  const setWorkspace = (id: TeamId) => {
    if (!state.current.currentUser?.isAdmin) return;
    setAdminWorkspace(id);
    setSelectedPid(null);
    try { localStorage.setItem(WORKSPACE_KEY, id); } catch {}
  };
  /** Admins: move a member to another team. Returns whether it saved. */
  const setMemberTeam = (id: string, t: TeamId) => {
    const m = state.current.team.find(x => x.id === id);
    return m ? saveMember({ ...m, team: t }) : Promise.resolve(false);
  };
  // Members only ever receive their own team's tasks (row-level security); admins receive every team's,
  // so the workspace they're looking at picks them out.
  const inWorkspace = (t?: TeamId) => (t ?? DEFAULT_TEAM) === workspace;
  const wsProjects = currentUser?.isAdmin ? projects.filter(p => inWorkspace(p.team)) : projects;
  const wsActivity = currentUser?.isAdmin ? activity.filter(a => inWorkspace(a.team)) : activity;
  // Notifications belong to the team of their task. Admins get both teams' and see each team's in its workspace;
  // one whose task is gone (deleted, or no longer visible) shows in every workspace.
  const taskTeam = new Map(projects.map(p => [p.id, p.team ?? DEFAULT_TEAM]));
  const notificationTeam = (n: TaskNotification) => taskTeam.get(n.projectId);
  const wsNotifications = notifications && currentUser?.isAdmin
    ? notifications.filter(n => { const t = notificationTeam(n); return !t || t === workspace; })
    : notifications;
  const unseenNotifications = (wsNotifications || []).filter(n => !n.seen).length;
  /** Admins: unseen notifications on another team's tasks (shown on that team's tab). */
  const unseenForTeam = (t: TeamId) => (notifications || []).filter(n => !n.seen && notificationTeam(n) === t).length;
  // Each team has its own clients (migration 028); a client of both teams is two separate rows.
  const wsClients = currentUser?.isAdmin ? clients.filter(c => inWorkspace(c.team)) : clients;
  /** Non-admin members of a team (admins see every team and aren't counted in one). */
  const workspaceMembers = (id: TeamId) => team.filter(m => !m.isAdmin && m.team === id);
  /** Who can be put on a task of this team: its members and the admins. */
  const teamFor = (id?: TeamId) => team.filter(m => m.isAdmin || m.team === (id ?? DEFAULT_TEAM));

  return {
    workspace, setWorkspace, workspaceMembers, teamFor, unseenForTeam, setMemberTeam, allProjects: projects,
    chatChannels, channelsLoaded: channels !== null, saveChannel, deleteChannel, toggleLike,
    hydrated, authStatus, team, projects: wsProjects, clients: wsClients, activity: wsActivity, isDark, currentUser, sync,
    selectedPid, modal, toasts, confirmState, setConfirmState, search, billingCurrency, fx, chatMessages, chatUnreadByRoom, chatUnread,
    firm, saveFirm, passwordRecovery, setPasswordRecovery, setSearch, setBillingCurrency, setSelectedPid, setModal,
    toggleTheme: () => setIsDark(d => !d),
    toast, login, logout, sendPasswordEmail, emp, openPanel, closePanel: () => setSelectedPid(null),
    closeModal: () => setModal(null),
    addActivity, saveProject, patchProject, setStatus, sendToReview, setSupervisor, setProgress, togglePrivacy, addTimeLog, updateTimeLog, removeTimeLog, setAssignees, renameProject, setLogInInvoice, createProject, archiveProject, deleteProject,
    saveClient, deleteClient, clientBilling, saveClientBilling, saveMember, deleteMember,
    loadRoom, sendMessage, setActiveChatRoom, clearSavedState,
    comments, loadTaskComments, postComment, removeComment, lastLogins, refreshLastLogins,
    notifications: wsNotifications, notificationsError, retryNotifications: () => loadNotificationsRef.current(), unseenNotifications, markSeen,
    desktopNotify, setDesktopNotifyTeam,
    /** Teams whose desktop alerts this member can switch: every team for admins, their own team otherwise. */
    desktopNotifyTeams: (currentUser?.isAdmin ? TEAMS.map(t => t.id) : [currentUser?.team ?? DEFAULT_TEAM])
      .map(id => ({ team: teamById(id), on: desktopNotify === 'granted' && !mutedTeams.includes(id) })),
    taskFiles, loadFilesFor, uploadTaskFiles, removeTaskFile, sendChatFile, deleteChatMessage,
  };
}

export type Store = ReturnType<typeof useStoreValue>;
const StoreContext = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const value = useStoreValue();
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore() {
  const s = useContext(StoreContext);
  if (!s) throw new Error('useStore must be used inside <StoreProvider>');
  return s;
}
