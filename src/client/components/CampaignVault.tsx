import { useEffect, useState } from 'react';

interface Props { apiUrl: string; token: string; onBack: () => void; }

export default function CampaignVault({ apiUrl, token, onBack }: Props) {
  const [data, setData] = useState<{ campaign: string; currentState: string; openThreads: string } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    fetch(apiUrl + '/api/campaign-vault/overview', { headers: { Authorization: 'Bearer ' + token } })
      .then(response => response.json())
      .then(result => result.ok ? setData(result.data) : setError(result.error || 'Campaign vault unavailable'))
      .catch(() => setError('Campaign vault unavailable'));
  }, [apiUrl, token]);
  return <main className="mx-auto max-w-3xl px-4 py-5">
    <button onClick={onBack} className="text-sm text-leather">← Back to Quest</button>
    <h1 className="mt-3 font-heading text-2xl font-bold text-leather-dark">Campaign</h1>
    {error && <p className="mt-4 text-blood">{error}</p>}
    {!data && !error && <p className="mt-4 text-ink-faint">Loading campaign…</p>}
    {data && <div className="mt-4 space-y-4">
      <Document title="Current State" text={data.currentState} />
      <Document title="Open Threads" text={data.openThreads} />
      <Document title="Campaign" text={data.campaign} />
    </div>}
  </main>;
}

function Document({ title, text }: { title: string; text: string }) {
  return <section className="rounded-lg border border-leather/20 bg-parchment-light p-4">
    <h2 className="font-heading text-lg font-bold text-leather-dark">{title}</h2>
    <pre className="mt-2 whitespace-pre-wrap font-body text-sm text-ink">{text || 'No content yet.'}</pre>
  </section>;
}
