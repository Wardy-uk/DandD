// Phase 5b: the What you know panel. What this adventurer has seen, heard or
// come to believe, grouped by how sure they are, each with where it came from
// and when (real UK time until the 5f clock; "about" for a migrated time).
// Read only. Some of it may be wrong, and nothing here says which: the
// payload carries no truth. Opening the panel clears the "N new" badge.
// Phase 5c: Open questions at the top, one per thread this adventurer has
// opened: what they found, what went nowhere (only what they themselves ruled
// out), their guesses, and, once answered, the answer as they learned it.
import { useEffect } from 'react';
import { knowMeta, knowTime, threadMeta, threadOrder, threadSince } from './know.ts';
import type { KnowledgeLine, ThreadView, WorldStore } from './store.ts';

const GROUPS: Array<[KnowledgeLine['status'], string, string]> = [
  ['known', 'Known', 'you saw it yourself'],
  ['suspected', 'Suspected', 'your own hunch'],
  ['rumour', 'Rumours', 'heard, nobody stands behind it'],
  ['claim', 'Claims', 'someone told you'],
  ['contradicted', 'Contradicted', 'something since says otherwise'],
];

export function KnowledgeView({ store, onClose }: { store: WorldStore; onClose: () => void }) {
  const me = store.myAdvId === null ? null : store.advs.get(store.myAdvId);
  useEffect(() => {
    void store.loadKnowledge();
  }, [store, store.myAdvId]);
  // Open is seen: anything that lands while the panel is open is seen too.
  useEffect(() => {
    if (store.knowledgeFresh > 0) void store.markKnowledgeSeen();
  }, [store, store.knowledgeFresh]);
  const now = Date.now();
  return (
    <div className="know">
      <div className="sheet-head">
        <button type="button" className="button button-quiet" onClick={onClose}>
          Back
        </button>
        <h2>What you know</h2>
      </div>
      <p className="small muted">What {me?.name ?? 'your adventurer'} has seen, heard or come to believe. Some of it may be wrong.</p>
      {store.knowledge.length === 0 && store.threads.length === 0 ? <p className="small muted">Nothing yet. Look about, listen, ask people.</p> : null}
      {store.threads.length ? (
        <section className="know-group" aria-label="Open questions">
          <h3 className="know-head">
            Open questions <span>what you are trying to work out</span>
          </h3>
          {threadOrder(store.threads).map((t) => (
            <Thread key={t.id} t={t} now={now} />
          ))}
        </section>
      ) : null}
      {GROUPS.map(([status, title, sub]) => {
        const lines = store.knowledge.filter((l) => l.status === status);
        if (!lines.length) return null;
        return (
          <section key={status} className="know-group" aria-label={title}>
            <h3 className="know-head">
              {title} <span>{sub}</span>
            </h3>
            {lines.map((l) => (
              <div key={l.id} className={`know-line${l.contradicted ? ' is-contradicted' : ''}`}>
                <p className="know-text">{l.text}</p>
                <p className="know-meta">
                  {knowMeta(l, now)}
                  {l.contradicted ? (
                    <>
                      <br />
                      Contradicted: {l.contradicted.by} · {knowTime(l.contradicted.at, false, now)}
                    </>
                  ) : null}
                </p>
              </div>
            ))}
          </section>
        );
      })}
    </div>
  );
}

function Thread({ t, now }: { t: ThreadView; now: number }) {
  if (t.answered) {
    return (
      <div className="know-line know-thread is-answered">
        <p className="know-q">
          {t.question} <span>Answered · {knowTime(t.answered.at, false, now)}</span>
        </p>
        <p className="know-meta">{t.answered.text}</p>
      </div>
    );
  }
  return (
    <div className="know-line know-thread">
      <p className="know-q">{t.question}</p>
      <p className="know-meta">{threadSince(t, now)}</p>
      {t.found.length ? <p className="know-sub">Found</p> : null}
      {t.found.map((l) => (
        <p key={l.id} className="know-li">
          {l.text} <span>{threadMeta(l.source, l.at, now)}</span>
        </p>
      ))}
      {t.nowhere.length ? <p className="know-sub">Went nowhere</p> : null}
      {t.nowhere.map((l) => (
        <p key={l.id} className="know-li is-nowhere">
          {l.text} <span>{threadMeta(l.by, l.at, now)}</span>
        </p>
      ))}
      <p className="know-sub">Your guesses</p>
      {t.guesses.length ? (
        t.guesses.map((l) => (
          <p key={l.id} className="know-li">
            {l.text} <span>{threadMeta(l.source, l.at, now)}</span>
          </p>
        ))
      ) : (
        <p className="know-meta">None yet. Tell the DM what you think and it is kept here.</p>
      )}
    </div>
  );
}
