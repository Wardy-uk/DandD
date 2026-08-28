import { useState } from 'react';

interface Props {
  apiUrl: string;
  campaignId: string;
  token: string;
  onClose: () => void;
}

export default function ChatGptUpdate({ apiUrl, campaignId, token, onClose }: Props) {
  const [update, setUpdate] = useState('');
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!update.trim()) return;
    setSaving(true);
    setStatus('');
    try {
      const response = await fetch(apiUrl + '/api/campaigns/' + campaignId + '/chatgpt-update', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ update }),
      });
      const data = await response.json();
      if (!data.ok) throw new Error(data.error || 'Could not save update');
      setStatus('Saved to the campaign chronicle.');
      window.setTimeout(onClose, 800);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not save update');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end bg-black/40 sm:items-center sm:justify-center" onClick={onClose}>
      <section className="w-full rounded-t-2xl bg-parchment p-4 shadow-2xl sm:max-w-xl sm:rounded-2xl" onClick={event => event.stopPropagation()}>
        <h2 className="font-heading text-lg font-bold text-leather-dark">Bring in ChatGPT session</h2>
        <p className="mt-1 text-sm text-ink-faint">Paste ChatGPT's end-of-session update. Quest will save it to the chronicle without changing character or world state.</p>
        <textarea value={update} onChange={event => setUpdate(event.target.value)} placeholder="Paste the session update here…" rows={12} className="mt-4 w-full rounded border border-leather/25 bg-parchment-light p-3 font-body text-sm text-ink outline-none focus:border-leather" />
        {status && <p className="mt-2 text-sm text-leather-dark">{status}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button onClick={onClose} className="rounded px-3 py-2 text-sm text-leather">Cancel</button>
          <button onClick={save} disabled={saving || !update.trim()} className="rounded bg-leather-dark px-3 py-2 text-sm font-heading text-parchment-light disabled:opacity-50">{saving ? 'Saving…' : 'Save to Quest'}</button>
        </div>
      </section>
    </div>
  );
}
