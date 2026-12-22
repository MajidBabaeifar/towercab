// The home page (UI-18): everything that needs you, answerable in place; what is moving; what
// finished. It is what you read when you come back, instead of opening items one by one.

import { ago, age, clock, plain, repoName, type Brief, type State } from './api.ts';
import { NeedsCard } from './needs.tsx';
import { Dot, Empty, sectionDot, Stepper } from './parts.tsx';

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

function BriefRow({ b, now }: { b: Brief; now: number }) {
  const done = b.section === 'done';
  return (
    <a class={`brief ${done ? 'is-done' : ''}`} href={`#/${b.id}`}>
      <Dot s={sectionDot(b.section, b.status)} />
      <div class="brief-main">
        <div class="brief-t">
          <span class="title">{b.title}</span>
          {b.repo && <span class="pill">{repoName(b.repo)}</span>}
        </div>
        <div class="brief-s">
          {done ? (
            (b.summary ? plain(b.summary) : b.status === 'done' ? 'Finished.' : `Ended: ${b.status}.`)
          ) : (
            <>
              <b>{b.stage_title}</b> · {b.reason}
              {b.last && b.last.who !== 'tcb' ? ` · last: ${b.last.who} ${b.last.text}` : ''}
            </>
          )}
        </div>
        {!done && <Stepper progress={b.progress} compact />}
      </div>
      <div class="brief-side">
        {b.links.slice(0, 1).map((l) => (
          <span class="pill link-pill" onClick={(e) => { e.preventDefault(); open(l.url, '_blank', 'noreferrer'); }}>
            {l.label} ↗
          </span>
        ))}
        <span class="muted nowrap">{done ? ago(b.updated_at, now) : age(b.section_since, now)}</span>
      </div>
    </a>
  );
}

export function Home({ state, now, reload, seenAt }: { state: State; now: number; reload: () => void; seenAt: number }) {
  const s = state.system;
  const fresh = seenAt ? state.finished.filter((b) => b.updated_at > seenAt).length : 0;
  const away = seenAt ? state.feed.filter((a) => a.ts > seenAt).slice(0, 8) : [];
  const bits = [
    state.inbox.length ? `${plural(state.inbox.length, 'thing')} ${state.inbox.length === 1 ? 'needs' : 'need'} you` : 'Nothing needs you',
    state.running.length ? `${plural(state.running.length, 'item')} in progress` : 'nothing in progress',
    fresh ? `${fresh} finished since you last looked` : null,
  ].filter(Boolean);
  const poll = s.polls.find((p) => p.error) ?? s.polls[0];
  return (
    <div class="page home">
      <header class="page-h">
        <h1>Today</h1>
        <p class="lede">{bits.join(' · ')}.</p>
      </header>

      {away.length > 0 && (
        <section class="block since">
          <h2>
            While you were away <span class="muted">since {ago(seenAt, now)}</span>
          </h2>
          <ul class="timeline tight">
            {away.map((a) => (
              <li class={a.tone}>
                <span class="t-time">{now - a.ts < 86400000 ? clock(a.ts) : ago(a.ts, now)}</span>
                <span class="t-dot" />
                <div class="t-body">
                  <a href={`#/${a.item}`}>{a.title}</a>
                  <span class="muted">
                    {' '}
                    · {a.who !== 'tcb' ? `${a.who} ` : ''}
                    {a.text.charAt(0).toLowerCase() + a.text.slice(1)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section class="block">
        <h2>
          Needs you <span class="count you">{state.inbox.length}</span>
        </h2>
        {state.inbox.length === 0 ? (
          <Empty title="You're all caught up">Agents will bring questions and approvals here. You can answer them without opening the item.</Empty>
        ) : (
          state.inbox.map((d) => <NeedsCard key={d.id} d={d} now={now} home onDone={reload} />)
        )}
      </section>

      <section class="block">
        <h2>
          In progress <span class="count">{state.running.length}</span>
        </h2>
        {state.running.length === 0 ? (
          <Empty title="Nothing is running">
            Start something with <button class="link" onClick={() => dispatchEvent(new CustomEvent('tcb:new'))}>New item</button>, or merge an intent and it is picked up on its own.
          </Empty>
        ) : (
          <div class="briefs">
            {state.running.map((b) => (
              <BriefRow b={b} now={now} />
            ))}
          </div>
        )}
      </section>

      {state.finished.length > 0 && (
        <section class="block">
          <h2>Recently finished</h2>
          <div class="briefs">
            {state.finished.map((b) => (
              <BriefRow b={b} now={now} />
            ))}
          </div>
        </section>
      )}

      <footer class="sys">
        <span title="Agents running now, out of the most that may run at once">
          <b>{s.agents}</b>/{s.max_agents} agents running
        </span>
        {s.queued > 0 && <span>{plural(s.queued, 'step')} waiting for a free slot</span>}
        {poll && (
          <span class={poll.error ? 'bad' : ''} title={poll.error ?? `Checks every ${poll.every}`}>
            {poll.error ? `Could not check ${poll.source}: ${poll.error}` : `${poll.source} checked ${poll.last_at ? ago(poll.last_at, now) : 'not yet'}`}
          </span>
        )}
        {state.workflow && (
          <span>
            flow {state.workflow.name} · version {state.workflow.version}
          </span>
        )}
      </footer>
    </div>
  );
}
