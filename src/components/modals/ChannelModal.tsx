'use client';

import { useState } from 'react';
import { CHANNEL_ICONS } from '@/lib/constants';
import { channelMembers } from '@/lib/helpers';
import { TEAMS, type TeamId } from '@/lib/teams';
import type { ChatChannel, Member } from '@/lib/types';
import { useStore } from '../store';
import { Photo } from '../ui';
import { ModalHeader } from './ModalHost';
import { CheckIcon, CircleCheckIcon, ShieldCheckIcon, Trash2Icon, TriangleAlertIcon } from 'lucide-react';

/** Admins: create a channel, or rename one and choose who's in it — whole teams and/or people one by one. */
export function ChannelModal({ id, onSaved }: { id: string | null; onSaved?: (id: string) => void }) {
  const { chatChannels, team, saveChannel, deleteChannel, toast, closeModal } = useStore();
  const existing = id ? chatChannels.find(c => c.id === id) : undefined;
  const [name, setName] = useState(existing?.name ?? '');
  const [description, setDescription] = useState(existing?.description ?? '');
  const [icon, setIcon] = useState(existing?.icon ?? 'hash');
  // New channels start open to everyone; admins narrow them down from there.
  const [teams, setTeams] = useState<TeamId[]>(existing?.teams ?? TEAMS.map(t => t.id));
  const [members, setMembers] = useState<string[]>(existing?.members ?? []);
  const [busy, setBusy] = useState(false);

  const viaTeam = (m: Member) => !m.isAdmin && teams.includes(m.team);
  const toggleTeam = (t: TeamId) => setTeams(ts => (ts.includes(t) ? ts.filter(x => x !== t) : [...ts, t]));
  const toggleMember = (mid: string) => setMembers(ms => (ms.includes(mid) ? ms.filter(x => x !== mid) : [...ms, mid]));
  const inChannel = channelMembers({ teams, members }, team);
  const admins = team.filter(m => m.isAdmin);

  async function submit() {
    const n = name.trim().replace(/^#+\s*/, '');
    if (!n) { toast(TriangleAlertIcon, 'Name required', 'Give the channel a name.'); return; }
    if (chatChannels.some(c => c.id !== id && c.name.toLowerCase() === n.toLowerCase())) {
      toast(TriangleAlertIcon, 'Name in use', `There is already a #${n} channel.`); return;
    }
    const channel: ChatChannel = {
      id: existing?.id ?? `ch-${Date.now().toString(36)}`,
      name: n.slice(0, 40), description: description.trim().slice(0, 200), icon,
      teams,
      // People already covered by a chosen team don't need to be listed one by one.
      members: members.filter(mid => { const m = team.find(x => x.id === mid); return !!m && !m.isAdmin && !teams.includes(m.team); }),
      position: existing?.position ?? Math.max(-1, ...chatChannels.map(c => c.position)) + 1,
    };
    setBusy(true);
    const ok = await saveChannel(channel);
    setBusy(false);
    if (!ok) return;
    toast(CircleCheckIcon, existing ? 'Channel updated' : 'Channel created', `#${channel.name} · ${inChannel.length} ${inChannel.length === 1 ? 'person' : 'people'}`);
    closeModal();
    onSaved?.(channel.id);
  }

  return (
    <>
      <ModalHeader
        title={existing ? `Edit #${existing.name}` : 'New Channel'}
        sub={existing ? 'Rename the channel and choose who is in it' : 'A shared conversation for whole teams or chosen people'}
      />
      <div className="modal-body">
        <div className="form-grid">
          <div>
            <label className="form-label">Channel Name *</label>
            <div className="ch-name-input">
              <span>#</span>
              <input className="input" value={name} maxLength={40} placeholder="e.g. Tax deadlines" onChange={e => setName(e.target.value)} autoFocus />
            </div>
          </div>
          <div>
            <label className="form-label">Description</label>
            <input className="input" value={description} maxLength={200} placeholder="What is it for?" onChange={e => setDescription(e.target.value)} />
          </div>
        </div>

        <div>
          <label className="form-label">Icon</label>
          <div className="ch-icons">
            {Object.entries(CHANNEL_ICONS).map(([key, Icon]) => (
              <button key={key} type="button" className={`ch-icon${icon === key ? ' on' : ''}`} onClick={() => setIcon(key)} title={key}>
                <Icon size={15} />
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="form-label">Whole teams</label>
          <div className="team-pick">
            {TEAMS.map(t => {
              const on = teams.includes(t.id);
              const count = team.filter(m => !m.isAdmin && m.team === t.id).length;
              return (
                <button
                  key={t.id} type="button" role="checkbox" aria-checked={on}
                  className={`team-pick-card${on ? ' on' : ''}`}
                  style={{ '--ws-color': t.color } as React.CSSProperties}
                  onClick={() => toggleTeam(t.id)}
                >
                  <span className="tpc-icon"><t.icon size={16} /></span>
                  <span className="tpc-text">
                    <span className="tpc-name">Everyone in {t.name}</span>
                    <span className="tpc-sub">{count} {count === 1 ? 'member' : 'members'} · new {t.name} members join automatically</span>
                  </span>
                  {on && <CheckIcon size={14} className="tpc-check" />}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <label className="form-label">People <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>(add anyone else one by one)</span></label>
          <div className="ch-people">
            {TEAMS.map(t => {
              const people = team.filter(m => !m.isAdmin && m.team === t.id);
              if (!people.length) return null;
              return (
                <div key={t.id} className="ch-people-group">
                  <div className="ch-people-hdr" style={{ color: t.color }}><t.icon size={11} /> {t.name}</div>
                  {people.map(m => {
                    const covered = viaTeam(m);
                    const on = covered || members.includes(m.id);
                    return (
                      <label key={m.id} className={`ch-person${on ? ' on' : ''}${covered ? ' locked' : ''}`} title={covered ? `In the channel as part of ${t.name}` : undefined}>
                        <input type="checkbox" checked={on} disabled={covered} onChange={() => toggleMember(m.id)} />
                        <span className="ch-person-av" style={{ background: m.color }}>{m.init}<Photo src={m.img} /></span>
                        <span className="ch-person-name">{m.name}</span>
                        {covered && <span className="ch-person-via">via {t.name}</span>}
                      </label>
                    );
                  })}
                </div>
              );
            })}
            {admins.length > 0 && (
              <div className="ch-people-group">
                <div className="ch-people-hdr"><ShieldCheckIcon size={11} /> Admins</div>
                {admins.map(m => (
                  <label key={m.id} className="ch-person on locked" title="Admins can open every channel">
                    <input type="checkbox" checked disabled readOnly />
                    <span className="ch-person-av" style={{ background: m.color }}>{m.init}<Photo src={m.img} /></span>
                    <span className="ch-person-name">{m.name}</span>
                    <span className="ch-person-via">always</span>
                  </label>
                ))}
              </div>
            )}
          </div>
          <div className="ch-summary">
            {inChannel.length} {inChannel.length === 1 ? 'person' : 'people'} can read and post in this channel.
            {teams.length === 0 && members.length === 0 && ' Only admins — choose a team or people to open it up.'}
          </div>
        </div>

        <div className="modal-foot">
          {existing && (
            <button className="btn-cancel ch-delete" onClick={() => deleteChannel(existing, closeModal)} disabled={busy}>
              <Trash2Icon size={13} /> Delete channel
            </button>
          )}
          <button className="btn-cancel" onClick={closeModal}>Cancel</button>
          <button className="btn-submit" onClick={submit} disabled={busy}>{busy ? 'Saving…' : existing ? 'Save Changes' : 'Create Channel'}</button>
        </div>
      </div>
    </>
  );
}
