'use client';

import { useState } from 'react';
import type { Member } from '@/lib/types';
import { sendMemberInvite } from '@/lib/email';
import { makeInitials } from '@/lib/helpers';
import { useStore } from '../store';
import { TEAMS, type TeamId } from '@/lib/teams';
import { ModalFooter, ModalHeader } from './ModalHost';
import { CheckIcon, CircleCheckIcon, MailIcon, ShieldCheckIcon, TriangleAlertIcon } from 'lucide-react';

type Access = 'member' | 'administration' | 'admin';

export function MemberModal({ id, team: presetTeam }: { id: string | null; team?: TeamId }) {
  const { team, saveMember, workspace, toast, closeModal } = useStore();
  const e = id ? team.find(x => x.id === id) : undefined;
  // New members default to the team they were added from, else the workspace the admin is viewing.
  const [teamId, setTeamId] = useState<TeamId>(e?.team ?? presetTeam ?? workspace);
  // Fixed up front: once saved, the new member is in `team` while the invite sends — they mustn't clash with themselves.
  const [memberId] = useState(() => e?.id ?? 'u' + Date.now());
  const [name, setName] = useState(e?.name || '');
  const [init, setInit] = useState(e?.init || '');
  // Initials follow the name until someone types their own.
  const [initEdited, setInitEdited] = useState(!!e?.init);
  const takenInits = team.filter(x => x.id !== memberId).map(x => x.init.toUpperCase()).filter(Boolean);
  const initClash = !!init.trim() && takenInits.includes(init.trim().toUpperCase());
  const changeName = (v: string) => { setName(v); if (!initEdited) setInit(makeInitials(v, takenInits)); };
  const [role, setRole] = useState(e?.role || '');
  const [email, setEmail] = useState(e?.email || '');
  const [rate, setRate] = useState(String(e?.rate || 0));
  const [color, setColor] = useState(e?.color || '#7C6FF7');
  const [img, setImg] = useState(e?.img || '');
  const [access, setAccess] = useState<Access>(
    e?.isAdmin ? 'admin' : e?.isAdministration ? 'administration' : 'member',
  );
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);

  async function submit() {
    const n = name.trim(), r = role.trim(), em = email.trim().toLowerCase();
    if (!n || !r || !em) { toast(TriangleAlertIcon, 'Required', 'Name, role and email are required.'); return; }
    if (initClash) { toast(TriangleAlertIcon, 'Initials in use', `${init.trim().toUpperCase()} already belongs to another member.`); return; }
    if (team.some(x => x.email.toLowerCase() === em && x.id !== memberId)) { toast(TriangleAlertIcon, 'Email in use', `${em} already belongs to another member.`); return; }
    const member: Member = {
      id: memberId,
      name: n, role: r, email: em,
      init: init.trim().toUpperCase() || makeInitials(n, takenInits),
      rate: parseInt(rate || '0') || 0,
      color, img: img.trim(),
      isAdmin: access === 'admin',
      isAdministration: access === 'administration',
      // Admins see every team; theirs only decides which workspace they open first.
      team: access === 'admin' ? (e?.team ?? teamId) : teamId,
    };
    setBusy(true);
    const ok = await saveMember(member);
    if (!ok) { setBusy(false); return; }
    if (e) {
      setBusy(false);
      toast(CircleCheckIcon, 'Member updated', n);
    } else {
      const err = await sendMemberInvite(member.id);
      setBusy(false);
      if (err) toast(TriangleAlertIcon, 'Member added, invite not sent', `${err} Open the member later and use “Send login email”.`);
      else toast(MailIcon, 'Member added', `Invitation sent to ${em}.`);
    }
    closeModal();
  }

  async function sendLink() {
    if (!e) return;
    setSending(true);
    const err = await sendMemberInvite(e.id);
    setSending(false);
    if (err) toast(TriangleAlertIcon, 'Email not sent', err);
    else toast(MailIcon, 'Email sent', `${e.name.split(' ')[0]} will receive a link to set their password.`);
  }

  return (
    <>
      <ModalHeader
        title={e ? 'Edit Team Member' : 'Add Team Member'}
        sub={e ? 'Update details, role and access level' : 'Add a new member to the firm'}
      />
      <div className="modal-body">
        <div className="form-grid">
          <div><label className="form-label">Full Name *</label><input className="input" value={name} onChange={x => changeName(x.target.value)} placeholder="e.g. Mariam Dovlatyan" /></div>
          <div>
            <label className="form-label">Initials</label>
            <input
              className="input" value={init} placeholder="e.g. MD" maxLength={2}
              onChange={x => { setInit(x.target.value.toUpperCase()); setInitEdited(!!x.target.value); }}
              style={initClash ? { borderColor: 'var(--p-high)' } : undefined}
            />
            {initClash && <div style={{ fontSize: 11, color: 'var(--p-high)', marginTop: 4 }}>Already used by {team.find(x => x.id !== memberId && x.init.toUpperCase() === init.trim().toUpperCase())?.name}</div>}
          </div>
        </div>
        <div className="form-grid">
          <div><label className="form-label">Role / Title *</label><input className="input" value={role} onChange={x => setRole(x.target.value)} placeholder="e.g. Associate Attorney" /></div>
          <div>
            <label className="form-label">Work Email * <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>(their login)</span></label>
            <input className="input" type="email" value={email} onChange={x => setEmail(x.target.value)} placeholder="name@retrieve.am" />
          </div>
        </div>
        <div className="form-grid">
          <div><label className="form-label">Hourly Rate (USD)</label><input className="input" type="number" value={rate} onChange={x => setRate(x.target.value)} placeholder="150" /></div>
          <div>
            <label className="form-label">Accent Color</label>
            <input className="input" type="color" value={color} onChange={x => setColor(x.target.value)} style={{ height: 40, padding: '4px 8px', cursor: 'pointer' }} />
          </div>
        </div>
        <div><label className="form-label">Photo URL (optional)</label><input className="input" value={img} onChange={x => setImg(x.target.value)} placeholder="https://…" /></div>
        <div>
          <label className="form-label">Team</label>
          {access === 'admin' ? (
            <div className="team-pick-note"><ShieldCheckIcon size={13} /> Full admins work across all teams and can switch between every workspace.</div>
          ) : (
            <div className="team-pick" role="radiogroup" aria-label="Team">
              {TEAMS.map(t => (
                <button
                  key={t.id} type="button" role="radio" aria-checked={teamId === t.id}
                  className={`team-pick-card${teamId === t.id ? ' on' : ''}`}
                  style={{ '--ws-color': t.color } as React.CSSProperties}
                  onClick={() => setTeamId(t.id)}
                >
                  <span className="tpc-icon"><t.icon size={16} /></span>
                  <span className="tpc-text">
                    <span className="tpc-name">{t.name}</span>
                    <span className="tpc-sub">Sees only {t.name} boards, tasks and clients</span>
                  </span>
                  {teamId === t.id && <CheckIcon size={14} className="tpc-check" />}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="form-grid">
          <div>
            <label className="form-label">Access Level</label>
            <select className="input sel" value={access} onChange={x => setAccess(x.target.value as Access)}>
              <option value="member">Member (standard)</option>
              <option value="administration">Administration</option>
              <option value="admin">Full Admin</option>
            </select>
            {access === 'administration' && (
              <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)', lineHeight: 1.5, marginTop: 6 }}>
                Sees only their own tasks. Tasks assigned to them are hidden from members.
              </div>
            )}
          </div>
          <div>
            <label className="form-label">Password</label>
            {e ? (
              <button type="button" className="btn-outline" style={{ width: '100%' }} onClick={sendLink} disabled={sending}><MailIcon size={14} /> {sending ? 'Sending…' : 'Send login email'}</button>
            ) : (
              <div style={{ fontSize: 11.5, color: 'var(--text-tertiary)', lineHeight: 1.5, paddingTop: 6 }}>
                They’ll get an email invitation to set a password when you add them.
              </div>
            )}
          </div>
        </div>
        <ModalFooter label={busy ? (e ? 'Saving…' : 'Adding & inviting…') : e ? 'Save Changes' : 'Add Member'} onSubmit={submit} />
      </div>
    </>
  );
}
