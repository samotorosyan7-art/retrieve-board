import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { sendMatterEmail } from '@/lib/mail-server';

const SB_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://lvtipqzcupegawhufzsw.supabase.co';
const SB_KEY = process.env.NEXT_PUBLIC_SUPABASE_KEY || 'sb_publishable_J8YC4rtR3fqhkSFFG5cBJg_FRP0jmN7';

type Body = { commentId?: string };

/** Emails a task's assignees about a new comment. Sent by the browser after it saves the comment. */
export async function POST(req: Request) {
  if (!process.env.RESEND_API_KEY) return NextResponse.json({ sent: 0, reason: 'disabled' });
  const APP_URL = process.env.APP_URL || new URL(req.url).origin;

  // Only signed-in team members may trigger emails. Queries run as the caller, so RLS applies.
  const token = req.headers.get('authorization')?.replace(/^Bearer /, '');
  if (!token) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const sb = createClient(SB_URL, SB_KEY, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });
  const { data: auth } = await sb.auth.getUser(token);
  if (!auth.user?.email) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const b = (await req.json().catch(() => ({}))) as Body;
  if (!b.commentId) return NextResponse.json({ error: 'bad request' }, { status: 400 });

  // Comment, task and recipients are read from the database, never taken from the request.
  const { data: c } = await sb.from('task_comments').select('id, project_id, who, text').eq('id', b.commentId).maybeSingle();
  if (!c) return NextResponse.json({ sent: 0, reason: 'not found' });
  const { data: m } = await sb.from('projects').select('*').eq('id', c.project_id).maybeSingle();
  if (!m) return NextResponse.json({ sent: 0, reason: 'not found' });
  const { data: members } = await sb.from('team_members').select('id, name, email, is_admin');
  const sender = members?.find(x => x.email?.toLowerCase() === auth.user!.email!.toLowerCase());
  // Only the comment's author can send its notification, so nobody can re-send someone else's.
  if (!sender || sender.id !== c.who) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

  const onTask = new Set<string>(m.assignees || []);
  const recipients = (members || []).filter(x =>
    onTask.has(x.id) && x.id !== sender.id && x.email
    // Don't reveal a private task to someone who can't open it.
    && (!m.is_private || x.is_admin || x.id === m.created_by));

  let sent = 0;
  for (const to of recipients) {
    const ok = await sendMatterEmail({
      to, matter: m, appUrl: APP_URL, replyTo: auth.user.email,
      intro: `${sender.name} commented on a task you're assigned to:`,
      subject: `New comment: ${String(m.title).slice(0, 200)}`,
      comment: { author: sender.name, text: String(c.text) },
    });
    if (ok) sent++;
  }
  return NextResponse.json({ sent });
}
