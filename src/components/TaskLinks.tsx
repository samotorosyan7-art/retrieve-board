'use client';

import { useState } from 'react';
import type { TaskLink } from '@/lib/types';
import { ExternalLinkIcon, LinkIcon, PlusIcon, XIcon } from 'lucide-react';

/** "example.com/page" → "https://example.com/page". Only http(s) links are kept (the database allows nothing else). */
export function normalizeUrl(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname.includes('.') && url.hostname !== 'localhost') return null;
    return url.href.length <= 2000 ? url.href : null;
  } catch {
    return null;
  }
}

/** "https://www.example.com/a/b" → "example.com/a/b" */
const shortUrl = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');

/** A task's links, each opening in a new tab, with a small form to add more. */
export function TaskLinks({ links, onChange, emptyText = 'No links yet.' }: {
  links: TaskLink[];
  onChange: (links: TaskLink[]) => void;
  emptyText?: string;
}) {
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');
  const [error, setError] = useState('');

  function add() {
    const href = normalizeUrl(url);
    if (!href) { setError('Enter a web address, e.g. drive.google.com/…'); return; }
    if (links.some(l => l.url === href)) { setError('This link is already on the task.'); return; }
    if (links.length >= 30) { setError('A task can have up to 30 links.'); return; }
    onChange([...links, { url: href, ...(label.trim() ? { label: label.trim().slice(0, 200) } : {}) }]);
    setUrl(''); setLabel(''); setError('');
  }

  return (
    <div className="task-links">
      {links.length === 0 && <div className="tl-empty">{emptyText}</div>}
      {links.map(l => (
        <div key={l.url} className="tl-row">
          <span className="tl-icon"><LinkIcon size={13} /></span>
          <a className="tl-link" href={l.url} target="_blank" rel="noopener noreferrer" title={l.url}>
            <span className="tl-label">{l.label || shortUrl(l.url)}</span>
            {l.label && <span className="tl-url">{shortUrl(l.url)}</span>}
          </a>
          <ExternalLinkIcon size={12} className="tl-ext" />
          <button type="button" className="btn-ghost tl-del" title="Remove link" onClick={() => onChange(links.filter(x => x.url !== l.url))}>
            <XIcon size={11} />
          </button>
        </div>
      ))}
      <div className="tl-form">
        <input
          className="input" value={url} placeholder="Paste a link…" inputMode="url"
          onChange={e => { setUrl(e.target.value); setError(''); }}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
        />
        <input
          className="input" value={label} placeholder="Title (optional)" maxLength={200}
          onChange={e => setLabel(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
        />
        <button type="button" className="btn-outline" onClick={add} disabled={!url.trim()}><PlusIcon size={13} /> Add</button>
      </div>
      {error && <div className="tl-error">{error}</div>}
    </div>
  );
}
