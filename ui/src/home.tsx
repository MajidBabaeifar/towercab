// The home page (UI-18): everything that needs you, answerable in place; what is moving; what
// finished. It is what you read when you come back, instead of opening items one by one.

import { ago, age, api, besideStage, clock, go, plain, repoNames, type Brief, type Schedule, type State } from './api.ts';
import { NeedsCard } from './needs.tsx';
import { Act, Dot, Empty, Hint, Reason, sectionDot, Stepper, toast, useMore, words } from './parts.tsx';

function BriefRow({ b, now }: { b: Brief; now: number }) {
  const done = b.section === 'done';
  return (
    <div class={`brief go ${b.repos ? 'several' : ''}`}>
      <Dot s={sectionDot(b.section, b.status)} />
      <div class="brief-main">
        {/* the link covers the whole row; the links beside it lie above it */}
        <a class="title" href={`#/${b.id}`}>{b.title}</a>
        {done ? (
          <div class="brief-s">{b.summary ? plain(b.summary) : `${words(b.status)}.`}</div>
        ) : (
          <>
            <div class="brief-s facts">
              {!b.waits_for && <span>{b.stage_title}</span>}
              <span><Reason reason={besideStage(b.stage_title, b.reason)} waits={b.waits_for} /></span>
            </div>
            {!b.waits_for && b.last && b.last.who !== 'tcb' && (
              <div class="brief-s">
                {b.last.who === 'you' ? 'You' : b.last.who} {b.last.text}
              </div>
            )}
            <Stepper progress={b.progress} compact />
          </>
        )}
      </div>
      <div class="brief-side">
        {repoNames(b).map((r) => (
          <span>{r}</span>
        ))}
        {(b.repos ? b.links : b.links.slice(0, 1)).map((l) => (
          <a href={l.url} target="_blank" rel="noreferrer">
            {l.label} ↗
          </a>
        ))}
        <span>{done ? ago(b.updated_at, now) : age(b.section_since, now)}</span>
      </div>
    </div>
  );
}

function Briefs({ list, now }: { list: Brief[]; now: number }) {
  const { shown, more } = useMore(list, 8);
  return (
    <>
      <div class="briefs">
        {shown.map((b) => (
          <BriefRow key={b.id} b={b} now={now} />
        ))}
      </div>
      {more}
    </>
  );
}

/** UI-29: each schedule with its next run in words, and Start now, which makes its item at once. */
export function Schedules({ list, onStart }: { list: Schedule[]; onStart?: () => void }) {
  const { shown, more } = useMore(list, 8);
  const start = async (id: string) => {
    const r = await api<{ created: { id: number; name: string }[] }>('POST', '/api/load', { source: id });
    onStart?.();
    const it = r.created[0];
    if (!it) return;
    toast(`Started WI-${it.id}`);
    go(`/WI-${it.id}`);
  };
  return (
    <>
      <div class="briefs">
        {shown.map((s) => (
          <div class="brief">
            <div class="brief-main">
              <span class="title">{s.source}</span>
              <div class="brief-s facts">
                <span>Every {s.schedule}</span>
                <span>{s.paused ? 'Paused' : `Next: ${s.next_words}`}</span>
              </div>
              {s.error && <div class="bad">Could not start: {s.error}</div>}
              {s.skipped && (
                <a class="brief-s" href={`#/${s.skipped.item}`}>
                  {s.skipped.text}
                </a>
              )}
            </div>
            <div class="brief-side">
              <Act onAct={() => start(s.source)}>Start now</Act>
            </div>
          </div>
        ))}
      </div>
      {more}
    </>
  );
}

function Away({ list, now, seenAt }: { list: State['feed']; now: number; seenAt: number }) {
  const { shown, more } = useMore(list, 8);
  return (
    <section class="block">
      <h2>
        While you were away <span class="muted">since {ago(seenAt, now)}</span>
      </h2>
      <ul class="timeline rows">
        {shown.map((a) => (
          <li class={`${a.tone} go`}>
            <span class="t-time">{now - a.ts < 86400000 ? clock(a.ts) : ago(a.ts, now)}</span>
            <span class="t-dot" />
            <div class="t-body">
              <a class="title" href={`#/${a.item}`}>{a.title}</a>
              <div class="muted">{a.who !== 'tcb' ? `${a.who} ${a.text}` : a.text}</div>
            </div>
          </li>
        ))}
      </ul>
      {more}
    </section>
  );
}

/** UI-56: one stop is one sentence; several share the opening, newest first. */
function Off({ list, reload }: { list: State['off']; reload: () => void }) {
  const { shown, more } = useMore(list, 3);
  return (
    <div class="off">
      <div>
        {list.length === 1 ? (
          <p>Towercab was off unexpectedly from {list[0].text}</p>
        ) : (
          <>
            <p>Towercab was off unexpectedly:</p>
            <ul>
              {shown.map((o) => (
                <li key={o.until}>{o.text}</li>
              ))}
            </ul>
            {more}
          </>
        )}
      </div>
      <Act onAct={() => api('POST', '/api/off/dismiss').then(reload)}>Dismiss</Act>
    </div>
  );
}

export function Home({ state, now, reload, seenAt }: { state: State; now: number; reload: () => void; seenAt: number }) {
  const s = state.system;
  const fresh = seenAt ? state.finished.filter((b) => b.updated_at > seenAt).length : 0;
  const away = seenAt ? state.feed.filter((a) => a.ts > seenAt) : [];
  const [need, moving] = [state.inbox.length, state.running.length];
  const lede = [
    need > 0 && `${need} ${need === 1 ? 'item needs' : 'items need'} you.`,
    moving > 0 && `${moving} ${moving === 1 ? 'item is' : 'items are'} in progress.`,
    fresh > 0 && `${fresh} finished since you last looked.`,
  ].filter(Boolean);
  const poll = s.polls.find((p) => p.error) ?? s.polls[0];
  const inbox = useMore(state.inbox, 8);
  return (
    <div class="page home">
      <header class="page-h">
        <h1>Today</h1>
        {lede.length > 0 && <p class="lede">{lede.join(' ')}</p>}
        <a href="#/observability">Observability</a>
      </header>

      {state.off.length > 0 && <Off list={state.off} reload={reload} />}

      {away.length > 0 && <Away list={away} now={now} seenAt={seenAt} />}

      <section class="block">
        <h2>Needs you</h2>
        {/* one filled button on the page: the main choice of the first card (UI-33) */}
        {need === 0 ? <Empty title="Nothing needs you" /> : inbox.shown.map((d, i) => <NeedsCard key={d.id} d={d} now={now} home main={i === 0} onDone={reload} />)}
        {inbox.more}
      </section>

      <section class="block">
        <h2>In progress</h2>
        {moving === 0 ? (
          <Empty title="Nothing is in progress">
            <button class="link" onClick={() => dispatchEvent(new CustomEvent('tcb:new'))}>
              Create an item
            </button>
          </Empty>
        ) : (
          <Briefs list={state.running} now={now} />
        )}
      </section>

      {state.finished.length > 0 && (
        <section class="block">
          <h2>Recently finished</h2>
          <Briefs list={state.finished} now={now} />
        </section>
      )}

      {s.schedules.length > 0 && (
        <section class="block">
          <h2>Schedules</h2>
          <Schedules list={s.schedules} onStart={reload} />
        </section>
      )}

      <footer class="sys facts">
        <span>
          {s.agents} of {s.max_agents} agents running
        </span>
        {s.queued > 0 && (
          <span>
            {s.queued} {s.queued === 1 ? 'step waits' : 'steps wait'} for a free slot
          </span>
        )}
        {poll &&
          (poll.error ? (
            <span class="bad">
              Could not check {poll.source}: {poll.error}
            </span>
          ) : (
            <Hint text={`Towercab checks ${poll.source} every ${poll.every}.`}>{`${poll.source} ${poll.last_at ? `checked ${ago(poll.last_at, now)}` : 'not checked yet'}`}</Hint>
          ))}
        {s.polls.filter((p) => p.note).map((p) => (
          <span>
            {p.source}: {p.note}
          </span>
        ))}
        {state.workflow && (
          <span>
            Flow {state.workflow.name}, version {state.workflow.version}
          </span>
        )}
      </footer>
    </div>
  );
}
