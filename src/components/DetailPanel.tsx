'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import { FILE_ACCEPT, MATTER_TYPES, MAX_FILE_BYTES, PRIORITIES, STATUSES } from '@/lib/constants';
import { canDeleteMatter, canEditTitle, canMakePrivate, canSeeMatter, fmtAgo, fmtBytes, fmtDate, fmtDue, isOD, pri, progColor, splitMentions, stat, today } from '@/lib/helpers';
import type { Member, Project } from '@/lib/types';
import { FileRow } from './Attachments';
import { TaskLinks } from './TaskLinks';
import { useStore } from './store';
import { Av, Photo } from './ui';
import { ArchiveIcon, CalendarIcon, CircleCheckIcon, CopyIcon, FlagIcon, HistoryIcon, MessageSquareIcon, PaperclipIcon, SendIcon, GlobeIcon, LinkIcon, ThumbsUpIcon, LockIcon, PencilIcon, SaveIcon, TagIcon, TimerIcon, Trash2Icon, TriangleAlertIcon, UserCheckIcon, UserPlusIcon, XIcon } from 'lucide-react';

export function DetailPanel() {
  // Any task this member can see — an admin may open another team's task from a notification.
  const { allProjects, selectedPid } = useStore();
  const p = selectedPid ? allProjects.find(x => x.id === selectedPid) : undefined;
  return (
    <div className={`detail-panel${p ? ' open' : ''}`}>
      {p && <PanelContent key={p.id} p={p} />}
    </div>
  );
}

function PanelContent({ p }: { p: Project }) {
  const {
    currentUser, team, teamFor, emp, closePanel, togglePrivacy, setProgress, setStatus, patchProject,
    addTimeLog, removeTimeLog, setAssignees, setSupervisor, renameProject, addActivity, archiveProject, deleteProject, toast, setModal,
    comments, loadTaskComments, removeComment, toggleLike,
    taskFiles, loadFilesFor, uploadTaskFiles, removeTaskFile,
  } = useStore();
  const st = stat(p.status), pr = pri(p.priority), od = isOD(p);
  const isOwner = !p.createdBy || p.createdBy === currentUser?.id;
  const canTogglePrivacy = isOwner && (p.isPrivate || canMakePrivate(currentUser));
  // Admins log time for anyone; everyone else only for themselves, and only on tasks they're assigned to.
  const isAdmin = !!currentUser?.isAdmin;
  const canLogTime = isAdmin || (!!currentUser && p.assignees.includes(currentUser.id));
  const canRename = canEditTitle(p, currentUser);

  const [notes, setNotes] = useState(p.notes || '');
  const [formOpen, setFormOpen] = useState(false);
  const [editAssignees, setEditAssignees] = useState(false);
  const [tfDesc, setTfDesc] = useState('');
  const [tfHours, setTfHours] = useState('');
  const [tfWho, setTfWho] = useState(currentUser?.id || '');
  const [tfBillable, setTfBillable] = useState(true);
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const taskComments = comments[p.id] || [];

  useEffect(() => { loadTaskComments(p.id); }, [p.id, loadTaskComments]);
  useEffect(() => { loadFilesFor(p.id); }, [p.id, loadFilesFor]);

  const files = taskFiles[p.id] || [];
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [upload, setUpload] = useState<{ done: number; total: number } | null>(null);
  async function attach(list: FileList | null) {
    if (!list?.length || upload) return;
    await uploadTaskFiles(p.id, [...list], (done, total) => setUpload(total ? { done, total } : null));
    setUpload(null);
    if (fileInput.current) fileInput.current.value = '';
  }

  /** Members newly @mentioned in the notes are notified (migration 022); saving again doesn't re-notify the others. */
  function saveNotes() {
    const text = notes.trim();
    patchProject(p.id, { notes: text, notesMentions: mentionIds(text, mentionable(p, currentUser, team)) });
    toast(SaveIcon, 'Notes saved', 'Task notes updated.');
  }

  function saveTitle() {
    const title = (titleDraft ?? '').trim();
    setTitleDraft(null);
    if (!title) { toast(TriangleAlertIcon, 'Missing info', 'Task title cannot be empty.'); return; }
    if (renameProject(p.id, title)) toast(PencilIcon, 'Task renamed', title);
  }

  function addTimeEntry() {
    const hours = parseFloat(tfHours || '0');
    const desc = tfDesc.trim();
    const who = isAdmin ? tfWho : currentUser?.id || '';
    if (!canLogTime) return;
    if (!desc || !hours || !who) { toast(TriangleAlertIcon, 'Missing info', 'Please fill in all fields.'); return; }
    addTimeLog(p.id, { who, hours, desc, date: today(), month: new Date().getMonth() + 1, billable: tfBillable });
    addActivity(currentUser?.id || who, `logged <b>${hours}h</b>${tfBillable ? '' : ' (non-billable)'} on <b>${p.title}</b>`, [p]);
    toast(TimerIcon, 'Time logged', `${hours}h${tfBillable ? '' : ' non-billable'} added to ${p.title}`);
    setTfDesc(''); setTfHours(''); setTfBillable(true); setFormOpen(false);
  }

  /** A link that opens All Tasks with this task's panel (see OpenTaskFromUrl). Only people who can see the task can open it. */
  async function copyLink() {
    const url = `${location.origin}/list?task=${encodeURIComponent(p.id)}`;
    try {
      await navigator.clipboard.writeText(url);
      toast(CopyIcon, 'Link copied', 'Paste it anywhere to share this task.');
    } catch {
      window.prompt('Copy this link:', url);
    }
  }

  return (
    <>
      <div className="dp-header">
        <div className="dp-close-row">
          <div className="dp-tags">
            {od && <span className="tag" style={{ background: 'rgba(248,113,113,0.12)', color: '#F87171' }}><TriangleAlertIcon size={11} /> Overdue</span>}
          </div>
          <button className="dp-close" onClick={closePanel}><XIcon size={14} /></button>
        </div>
        {titleDraft !== null ? (
          <input
            className="input dp-title" autoFocus value={titleDraft} style={{ padding: '4px 8px' }}
            onChange={e => setTitleDraft(e.target.value)}
            onBlur={saveTitle}
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setTitleDraft(null); }}
          />
        ) : (
          <div className="dp-title" style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
            <span>{p.title}</span>
            {canRename && (
              <button className="btn-ghost" title="Rename task" style={{ padding: '2px 6px', marginTop: 1 }} onClick={() => setTitleDraft(p.title)}>
                <PencilIcon size={12} />
              </button>
            )}
            {canTogglePrivacy ? (
              <button
                className="btn-ghost" style={{ padding: '2px 6px', marginTop: 1, color: p.isPrivate ? '#7C6FF7' : undefined }}
                title={p.isPrivate ? 'Private — only you, its supervisor and admins see it. Click to make public.' : 'Public — the whole team sees it. Click to make private.'}
                onClick={() => togglePrivacy(p.id)}
              >
                {p.isPrivate ? <LockIcon size={12} /> : <GlobeIcon size={12} />}
              </button>
            ) : p.isPrivate && (
              <span title="Private task" style={{ padding: '2px 6px', marginTop: 1, color: '#7C6FF7', display: 'inline-flex' }}><LockIcon size={12} /></span>
            )}
          </div>
        )}
        <div className="dp-client">{p.client} · {p.area}</div>
      </div>

      <div className="dp-body">
        {/* PROGRESS */}
        <div className="dp-section">
          <div className="dp-section-label">Progress</div>
          <div className="dp-prog-val">{p.progress}% complete</div>
          <div className="pbar"><div className="pbar-fill" style={{ width: `${p.progress}%`, background: progColor(p.progress) }} /></div>
          <input type="range" min={0} max={100} value={p.progress} className="prog-slider" onChange={e => setProgress(p.id, +e.target.value)} />
        </div>

        {/* DATES */}
        <div className="dp-section">
          <div className="date-grid">
            <div className="date-box"><div className="db-label">Created</div><div className="db-val">{fmtDate(p.created)}</div></div>
            <div className="date-box" style={od ? { borderColor: 'rgba(248,113,113,0.3)' } : undefined}>
              <div className="db-label">Due Date</div>
              <input
                type="date" value={p.due || ''}
                style={{ ...dueInput, color: od ? 'var(--p-high)' : 'var(--text-primary)' }}
                onChange={e => {
                  const due = e.target.value;
                  // A time only means something with a date.
                  patchProject(p.id, due ? { due } : { due, dueTime: undefined });
                  toast(CalendarIcon, 'Due date updated', fmtDue({ due, dueTime: due ? p.dueTime : undefined }));
                }}
              />
              {p.due && (
                <input
                  type="time" value={p.dueTime || ''} title="Due time (optional)"
                  style={{ ...dueInput, marginTop: 4, color: od ? 'var(--p-high)' : 'var(--text-secondary)' }}
                  onChange={e => {
                    const dueTime = e.target.value || undefined;
                    patchProject(p.id, { dueTime });
                    toast(CalendarIcon, 'Due time updated', fmtDue({ due: p.due, dueTime }));
                  }}
                />
              )}
            </div>
          </div>
        </div>

        {/* ASSIGNEES */}
        <div className="dp-section">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 9 }}>
            <div className="dp-section-label" style={{ marginBottom: 0 }}>Assigned to</div>
            {isAdmin && (
              <button className="btn-ghost" style={{ fontSize: 10.5, padding: '3px 9px' }} onClick={() => setEditAssignees(v => !v)}>
                {editAssignees ? 'Done' : <><UserPlusIcon size={12} /> Reassign</>}
              </button>
            )}
          </div>
          {editAssignees && (
            <div className="assign-row" style={{ marginBottom: 10 }}>
              {teamFor(p.team).map(e => {
                const on = p.assignees.includes(e.id);
                return (
                  <div
                    key={e.id} className={`assign-chip${on ? ' sel' : ''}`}
                    onClick={() => { setAssignees(p.id, on ? [] : [e.id]); setEditAssignees(false); }}
                  >
                    <div className="ac-mini-av"><Photo src={e.img} /></div>
                    <span>{e.name.split(' ')[0]}</span>
                  </div>
                );
              })}
            </div>
          )}
          {p.assignees.length === 0 && <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>Nobody assigned yet.</div>}
          {p.assignees.map(id => {
            const e = emp(id);
            if (!e) return null;
            return (
              <div className="assignee-chip" key={id}>
                <div className="ac-av"><Photo src={e.img} /></div>
                <div><div className="ac-name">{e.name}</div><div className="ac-meta">{e.role}</div></div>
              </div>
            );
          })}
        </div>

        {/* STATUS + PRIORITY */}
        <div className="dp-section">
          <div className="form-grid">
            <div>
              <div className="dp-section-label">Status</div>
              {/* Supervisor Review asks who reviews it first, so the dropdown keeps showing the saved status until then. */}
              <select
                className="input sel" value={p.status} style={{ color: st.col, fontWeight: 600 }}
                onChange={e => {
                  const s = STATUSES.find(x => x.id === e.target.value)!;
                  if (setStatus(p.id, s.id)) toast(CircleCheckIcon, 'Status updated', `Moved to "${s.label}"`);
                }}
              >
                {STATUSES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
            </div>
            <div>
              <div className="dp-section-label">Priority</div>
              <select
                className="input sel" value={p.priority} style={{ color: pr.col, fontWeight: 600 }}
                onChange={e => {
                  const x = PRIORITIES.find(y => y.id === e.target.value)!;
                  patchProject(p.id, { priority: x.id });
                  toast(FlagIcon, 'Priority updated', x.label);
                }}
              >
                {PRIORITIES.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}
              </select>
            </div>
          </div>
        </div>

        {/* SUPERVISOR (can be set any time; also asked for when the task moves to Supervisor Review) + TASK TYPE */}
        <div className="dp-section">
          <div className="form-grid">
            <div>
              <div className="dp-section-label">Supervisor</div>
              <select
                className="input sel" value={p.supervisor || ''}
                onChange={e => { setSupervisor(p.id, e.target.value); toast(UserCheckIcon, 'Supervisor updated', emp(e.target.value)?.name || 'None'); }}
              >
                <option value="">— Not set —</option>
                {teamFor(p.team).filter(e => !p.assignees.includes(e.id) || e.id === p.supervisor).map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
              </select>
            </div>
            <div>
              <div className="dp-section-label">Task Type</div>
              <select
                className="input sel" value={p.matterType || ''}
                onChange={e => { patchProject(p.id, { matterType: e.target.value }); toast(TagIcon, 'Task type updated', e.target.value || 'None'); }}
              >
                <option value="">— Not set —</option>
                {MATTER_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
          </div>
        </div>

        {/* TIME LOG */}
        <div className="dp-section">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 9 }}>
            <div className="dp-section-label" style={{ marginBottom: 0 }}>Time Log</div>
            {canLogTime && (
              <button className="btn-ghost" style={{ fontSize: 11, padding: '3px 9px' }} onClick={() => setFormOpen(o => !o)}>+ Log Time</button>
            )}
          </div>
          <div className={`time-entry-form${formOpen ? ' open' : ''}`}>
            <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 8 }}>Log Time Entry</div>
            <div className="form-row">
              <label className="form-label">Description</label>
              <input className="input" placeholder="What did you work on?" value={tfDesc} onChange={e => setTfDesc(e.target.value)} />
            </div>
            <label className="form-row" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-secondary)', cursor: 'pointer' }}>
              <input type="checkbox" checked={tfBillable} onChange={e => setTfBillable(e.target.checked)} />
              Billable — include in Billing &amp; Invoices
            </label>
            <div className="time-form-row">
              <div>
                <label className="form-label">Hours</label>
                <input className="input" type="number" step="0.5" min="0.5" placeholder="2.5" value={tfHours} onChange={e => setTfHours(e.target.value)} />
              </div>
              {isAdmin && (
                <div>
                  <label className="form-label">Attorney</label>
                  <select className="input sel" value={tfWho} onChange={e => setTfWho(e.target.value)}>
                    {team.map(e => <option key={e.id} value={e.id}>{e.name.split(' ')[0]}</option>)}
                  </select>
                </div>
              )}
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6 }}>
                <button className="btn-solid" style={{ whiteSpace: 'nowrap' }} onClick={addTimeEntry}>Add</button>
                <button className="btn-cancel" onClick={() => setFormOpen(false)}><XIcon size={14} /></button>
              </div>
            </div>
          </div>
          {p.timeLogs.length ? (
            <div className="time-log-wrap">
              {p.timeLogs.map((l, i) => (
                <div className="tl-row" key={i}>
                  <div className="tl-left">
                    <div className="tl-desc">{l.desc}</div>
                    <div className="tl-meta">{emp(l.who)?.name.split(' ')[0] || ''} · {fmtDate(l.date)}{l.billable === false && ' · Non-billable'}</div>
                  </div>
                  <div className="tl-right" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <div className="tl-hours">{l.hours}h</div>
                    {currentUser && (
                      <>
                        <button className="btn-ghost" title="Edit time entry" style={{ padding: '1px 5px', marginLeft: 4 }} onClick={() => setModal({ kind: 'logTime', pid: p.id, index: i })}>
                          <PencilIcon size={11} />
                        </button>
                        <button className="btn-ghost" title="Delete time entry" style={{ padding: '1px 5px' }} onClick={() => removeTimeLog(p.id, i, l)}>
                          <Trash2Icon size={11} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>No time logged yet.</div>
          )}
        </div>

        {/* NOTES */}
        <div className="dp-section">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 9 }}>
            <div className="dp-section-label" style={{ marginBottom: 0 }}>Notes</div>
            <button
              className="btn-ghost" style={{ fontSize: 10.5, padding: '3px 9px' }}
              onClick={saveNotes}
            >
              Save
            </button>
          </div>
          <MentionTextarea
            value={notes} onChange={setNotes} candidates={mentionable(p, currentUser, team)} onSubmit={saveNotes} rows={3}
            placeholder="Add notes… @ to mention someone (⌘/Ctrl + Enter to save)"
          />
        </div>

        {/* LINKS (migration 027) */}
        <div className="dp-section">
          <div className="dp-section-label">Links{p.links?.length ? ` · ${p.links.length}` : ''}</div>
          <TaskLinks
            links={p.links || []}
            onChange={links => {
              const added = links.length > (p.links?.length || 0);
              patchProject(p.id, { links });
              if (added) addActivity(currentUser?.id || '', `added a link to <b>${p.title}</b>`, [p]);
              toast(LinkIcon, added ? 'Link added' : 'Link removed', p.title);
            }}
          />
        </div>

        {/* COMMENTS */}
        <div className="dp-section">
          <div className="dp-section-label">Comments{taskComments.length ? ` · ${taskComments.length}` : ''}</div>
          {taskComments.length === 0 && <div style={{ fontSize: 12, color: 'var(--text-tertiary)', marginBottom: 10 }}>No comments yet.</div>}
          {taskComments.map(c => {
            const e = emp(c.who);
            const canDelete = isAdmin || c.who === currentUser?.id;
            return (
              <div key={c.id} className="feed-item">
                <div className="feed-av" style={{ background: e?.color }}><Photo src={e?.img} /></div>
                <div className="feed-content" style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                    <span className="feed-text"><span className="bold">{e?.name || 'Former member'}</span></span>
                    <span className="feed-time" title={new Date(c.time).toLocaleString('en-GB')}>{fmtAgo(c.time)}</span>
                    {canDelete && (
                      <button className="btn-ghost" title="Delete comment" style={{ marginLeft: 'auto', padding: '1px 5px' }} onClick={() => removeComment(p.id, c.id)}>
                        <Trash2Icon size={11} />
                      </button>
                    )}
                  </div>
                  <div className="feed-text" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                    {splitMentions(c.text, team.filter(m => c.mentions.includes(m.id))).map((part, i) => (
                      <Fragment key={i}>{typeof part === 'string' ? part : <span className="mention">@{part.name}</span>}</Fragment>
                    ))}
                  </div>
                  <CommentLikes likes={c.likes} onToggle={() => toggleLike(p.id, c.id)} />
                </div>
              </div>
            );
          })}
          <CommentBox p={p} />
        </div>

        {/* FILES */}
        <div className="dp-section">
          <div className="dp-section-label">Attachments{files.length ? ` · ${files.length}` : ''}</div>
          <div
            className={`file-drop-zone${dragOver ? ' dragging' : ''}${upload ? ' busy' : ''}`}
            onClick={() => !upload && fileInput.current?.click()}
            onDragOver={e => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={e => { e.preventDefault(); setDragOver(false); attach(e.dataTransfer.files); }}
          >
            <div className="fdz-icon"><PaperclipIcon size={20} /></div>
            <div className="fdz-txt">{upload ? `Uploading ${Math.min(upload.done + 1, upload.total)} of ${upload.total}…` : 'Drop files here or click to attach'}</div>
            <div className="fdz-limit">Max {fmtBytes(MAX_FILE_BYTES)} per file</div>
            <div className="fdz-sub">PDF, Office, text, ZIP or images</div>
          </div>
          <input ref={fileInput} type="file" multiple accept={FILE_ACCEPT} hidden onChange={e => attach(e.target.files)} />
          {files.length ? files.map(f => (
            <FileRow
              key={f.id} a={f}
              meta={`${emp(f.who)?.name.split(' ')[0] || 'Former member'} · ${fmtAgo(f.time)}`}
              onDelete={isAdmin || f.who === currentUser?.id ? () => removeTaskFile(p.id, f) : undefined}
            />
          )) : <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)' }}>No files attached.</div>}
        </div>

        {/* ACTIONS */}
        <div className="dp-section" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <button className="dp-action-btn default" onClick={() => setModal({ kind: 'history', pid: p.id })}><HistoryIcon size={14} /> View History</button>
          <button className="dp-action-btn default" onClick={copyLink}><LinkIcon size={14} /> Copy Link</button>
          {p.status !== 'archive' && (
            <button className="dp-action-btn default" onClick={() => archiveProject(p.id)}><ArchiveIcon size={14} /> Archive Task</button>
          )}
          {canDeleteMatter(p, currentUser) && (
            <button className="dp-action-btn danger" onClick={() => deleteProject(p.id)}><Trash2Icon size={14} /> Delete Task</button>
          )}
        </div>
      </div>
    </>
  );
}

const dueInput: React.CSSProperties = {
  background: 'transparent', border: 'none', outline: 'none', fontSize: 13, fontWeight: 600,
  fontFamily: 'var(--font-sans)', width: '100%', cursor: 'pointer', display: 'block',
};

/** Members who can be @mentioned on a task: everyone who can see it (same rules as can_see_task), except me. */
const mentionable = (p: Project, me: Member | null, team: Member[]) =>
  team.filter(m => m.id !== me?.id && canSeeMatter(p, m, team));

/** 👍 under a comment, followed by the initials of everyone who gave it one. */
function CommentLikes({ likes, onToggle }: { likes: string[]; onToggle: () => void }) {
  const { currentUser, emp } = useStore();
  const mine = !!currentUser && likes.includes(currentUser.id);
  const names = likes.map(id => emp(id)?.name || 'Former member');
  return (
    <div className="cm-likes">
      <button
        type="button" className={`cm-like-btn${mine ? ' on' : ''}`} onClick={onToggle}
        title={mine ? 'Remove your thumbs up' : 'Thumbs up'} aria-pressed={mine}
      >
        <ThumbsUpIcon size={12} />{likes.length > 0 && <span>{likes.length}</span>}
      </button>
      {likes.map((id, i) => {
        const m = emp(id);
        return (
          <span key={id} className="cm-liker" style={{ background: m?.color || 'var(--bg-overlay)' }} title={`${names[i]} 👍`}>
            {m?.init || '?'}
          </span>
        );
      })}
    </div>
  );
}

/** Ids of the members whose "@Full Name" is in the text. */
const mentionIds = (text: string, members: Member[]) =>
  [...new Set(splitMentions(text, members).flatMap(x => (typeof x === 'string' ? [] : [x.id])))];

/** A textarea where typing "@" lists `candidates`; picking one inserts "@Full Name". ⌘/Ctrl + Enter calls onSubmit. */
function MentionTextarea({ value, onChange, candidates, onSubmit, rows, placeholder, style }: {
  value: string; onChange: (value: string) => void; candidates: Member[]; onSubmit: () => void;
  rows: number; placeholder: string; style?: React.CSSProperties;
}) {
  // The "@…" being typed: where its "@" is and the text after it. null when the list is closed.
  const [query, setQuery] = useState<{ start: number; text: string } | null>(null);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);

  // Keep the highlighted member in view when moving through a list longer than it shows.
  useEffect(() => { list.current?.children[active]?.scrollIntoView({ block: 'nearest' }); }, [active, query]);

  const q = query?.text.toLowerCase() ?? '';
  const matches = query
    ? candidates.filter(m => m.name.toLowerCase().startsWith(q) || m.name.toLowerCase().split(/\s+/).some(w => w.startsWith(q)))
    : [];

  /** Opens the list while the caret is right after "@…" (at the start or after a space), closes it otherwise. */
  function track(el: HTMLTextAreaElement) {
    const caret = el.selectionStart;
    const m = el.selectionEnd === caret ? /(?:^|\s)@([^@\n]{0,30})$/.exec(el.value.slice(0, caret)) : null;
    const next = m ? { start: caret - m[1].length - 1, text: m[1] } : null;
    if (next?.start !== query?.start || next?.text !== query?.text) { setQuery(next); setActive(0); }
  }

  function pick(m: Member) {
    const el = box.current;
    if (!el || !query) return;
    const end = query.start + 1 + query.text.length;
    onChange(value.slice(0, query.start) + `@${m.name} ` + value.slice(end));
    setQuery(null);
    const caret = query.start + m.name.length + 2;
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(caret, caret); });
  }

  return (
    <div className="mention-wrap">
      <textarea
        ref={box} className="input" rows={rows} placeholder={placeholder}
        style={{ resize: 'vertical', fontSize: 12.5, lineHeight: 1.6, ...style }}
        value={value}
        onChange={e => { onChange(e.target.value); track(e.target); }}
        onSelect={e => track(e.currentTarget)}
        onBlur={() => setQuery(null)}
        onKeyDown={e => {
          if (matches.length) {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((active + 1) % matches.length); return; }
            if (e.key === 'ArrowUp') { e.preventDefault(); setActive((active - 1 + matches.length) % matches.length); return; }
            if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey) || e.key === 'Tab') { e.preventDefault(); pick(matches[active]); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setQuery(null); return; }
          }
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); setQuery(null); onSubmit(); }
        }}
      />
      {matches.length > 0 && (
        <div ref={list} className="mention-list" role="listbox">
          {matches.map((m, i) => (
            <div
              key={m.id} role="option" aria-selected={i === active}
              className={`mention-opt${i === active ? ' active' : ''}`}
              onMouseDown={e => { e.preventDefault(); pick(m); }}
              onMouseEnter={() => setActive(i)}
            >
              <Av e={m} size={20} />
              <span className="mention-name">{m.name}</span>
              <span className="mention-role">{m.role}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Every "@Full Name" still in the text when it's posted is sent as a mention, and those members are notified (migration 021). */
function CommentBox({ p }: { p: Project }) {
  const { currentUser, team, postComment } = useStore();
  const [draft, setDraft] = useState('');
  const [posting, setPosting] = useState(false);
  const candidates = mentionable(p, currentUser, team);

  async function submit() {
    if (!draft.trim() || posting) return;
    setPosting(true);
    if (await postComment(p.id, draft, mentionIds(draft, candidates))) setDraft('');
    setPosting(false);
  }

  return (
    <>
      <MentionTextarea
        value={draft} onChange={setDraft} candidates={candidates} onSubmit={submit} rows={2}
        placeholder="Write a comment… @ to mention someone (⌘/Ctrl + Enter to post)" style={{ marginTop: 8 }}
      />
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
        <button className="btn-solid" style={{ fontSize: 12, padding: '6px 12px' }} disabled={!draft.trim() || posting} onClick={submit}>
          {posting ? <MessageSquareIcon size={12} /> : <SendIcon size={12} />} Add comment
        </button>
      </div>
    </>
  );
}
