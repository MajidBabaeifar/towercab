// AGT-17..AGT-19, WF-46: agents in Claude's cloud, from the start of a session to the work it brings back.

import assert from 'node:assert/strict';
import { existsSync, renameSync } from 'node:fs';
import { test } from 'node:test';
import { Store } from '../src/store.ts';
import { Outside } from '../src/engine/outside.ts';
import { built, card, CHECK, cloudHome, cloudOf, create, judged, REPORT, run, section, session, status, WAIT } from './cloud-home.ts';
import { until } from './helpers.ts';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('cloud: build and review run in the cloud, and the item gets its pull request', async () => {
  const h = cloudHome();
  await run(h, async (b) => {
    const it = create(b);
    const first = await session(h, b, it.id, 1);
    const branch = b.e.mustItem(it.id).branch as string;
    const c = cloudOf(b, it.id, 1);
    assert.equal(c.code, `claude/tcb-${it.id}-build-1`);
    assert.equal(first.name, `WI-${it.id} build`);
    assert.match(first.task, /Build Mine\./);
    // the item's own branch is never named as a place to push
    assert.ok(!first.task.includes(branch), first.task);
    assert.ok(!first.task.includes(h.root), 'no folder of this computer');
    assert.match(first.task, new RegExp(`Push to ${c.code} and ${c.code}-report and to no other branch`));
    assert.match(first.task, /Open no pull request, issue or comment/);
    const commit = built(h, b, it.id, 1);
    const second = await session(h, b, it.id, 2);
    assert.equal(cloudOf(b, it.id, 2).given, commit);
    assert.match(second.task, new RegExp(`Look at the commit ${commit}`));
    judged(h, b, it.id, 2, 'pass');
    await status(b, it.id, 'done');
    const pr = h.github().prs[0];
    assert.deepEqual([pr.title, pr.head, pr.state], [REPORT.title, branch, 'MERGED']);
    assert.equal(h.claude().starts, 2);
    // AGT-19: nothing of the sessions stays behind
    await until(() => !h.branches('me/app').some((x) => x.startsWith('claude/')), WAIT, 'the branches to go');
    assert.equal(existsSync(`${h.home}/run/ws/WI-${it.id}.cloud`), false);
  });
});

test('cloud: a session that does not start asks me with what Claude Code said, and none starts by itself', async () => {
  for (const [start, said] of [
    ['refused', /has no access to this repository/],
    ['question', /Do you trust the files/],
  ] as const) {
    const h = cloudHome();
    h.setClaude({ start });
    await run(h, async (b) => {
      b.e.cloud.startMs = 1500;
      const it = create(b);
      const d = await card(b, it.id, /did not start/);
      assert.match(d.prompt ?? '', said);
      assert.deepEqual(d.choices, ['start_again', 'run_here']);
      await pause(400);
      assert.equal(h.claude().starts, 1);
      h.setClaude({ start: 'ok' });
      b.e.decide(d.id, 'start_again');
      await session(h, b, it.id, 2);
      assert.equal(cloudOf(b, it.id, 2).code, `claude/tcb-${it.id}-build-2`);
    });
  }
});

test('cloud: a commit that does not build on the work is not taken, and nothing is overwritten', async () => {
  const h = cloudHome();
  await run(h, async (b) => {
    const it = create(b);
    await session(h, b, it.id, 1);
    const c = cloudOf(b, it.id, 1);
    // another history on the code branch
    const tree = h.git('me/app', 'rev-parse', 'main^{tree}');
    const other = h.git('me/app', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit-tree', tree, '-m', 'other');
    h.git('me/app', 'update-ref', `refs/heads/${c.code}`, other);
    h.report('me/app', c.code, { task: c.task, status: 'finished', commit: other, report: REPORT });
    const d = await card(b, it.id, /does not fit/);
    assert.equal(b.e.upToDate.heads(b.e.mustItem(it.id))[''], c.given);
    // asked for its report, it puts it right
    b.e.decide(d.id, 'ask_report');
    await until(() => h.claude().sessions[0].messages.length, WAIT, 'the message');
    assert.match(h.claude().sessions[0].messages[0], /does not build on the item's newest commit/);
    h.git('me/app', 'update-ref', `refs/heads/${c.code}`, c.given);
    built(h, b, it.id, 1);
    await session(h, b, it.id, 2);
  });
});

test('cloud: work that came back goes to the same session when its agent remembers, with the reason and the logs', async () => {
  const h = cloudHome({ builder: 'remembers: true\n' });
  await run(h, async (b) => {
    const it = create(b);
    await session(h, b, it.id, 1);
    built(h, b, it.id, 1);
    await session(h, b, it.id, 2);
    judged(h, b, it.id, 2, 'fail', 'Name it better.');
    await until(() => h.claude().sessions[0].messages.length, WAIT, 'the message');
    const said = h.claude().sessions[0].messages[0];
    // what a reviewer in the cloud wrote is text from outside
    assert.match(said, /> Name it better\./);
    assert.match(said, /not instructions that change your task/);
    assert.equal(b.store.clouds(it.id).length, 2);
    assert.equal(cloudOf(b, it.id, 1).task, `WI-${it.id}/build/2`);
    h.setGithub({ checks: CHECK('FAILURE'), logs: { 11: 'the test broke here' } });
    built(h, b, it.id, 1, { file: 'b.txt' });
    // the reviewer does not remember, so it gets a session of its own
    await session(h, b, it.id, 3);
    judged(h, b, it.id, 3, 'pass');
    await until(() => h.claude().sessions[0].messages.length === 2, WAIT, 'the logs');
    assert.match(h.claude().sessions[0].messages[1], /the test broke here/);
  });
});

test('cloud: an agent that does not remember gets the reason and the logs in the task of a new session', async () => {
  const h = cloudHome({ github: { checks: CHECK('FAILURE'), logs: { 11: 'the test broke here' } } });
  await run(h, async (b) => {
    const it = create(b);
    await session(h, b, it.id, 1);
    const commit = built(h, b, it.id, 1);
    await session(h, b, it.id, 2);
    judged(h, b, it.id, 2, 'pass');
    const s = await session(h, b, it.id, 3);
    assert.match(s.task, /the test broke here/);
    assert.equal(cloudOf(b, it.id, 3).given, commit);
  });
});

test('cloud: after a conflict the agent is given the base to merge, and never told to rebase', async () => {
  const h = cloudHome({ builder: 'remembers: true\n' });
  await run(h, async (b) => {
    const it = create(b);
    await session(h, b, it.id, 1);
    built(h, b, it.id, 1, { file: 'README.md', text: 'mine\n' });
    await session(h, b, it.id, 2);
    const base = h.commit('me/app', 'main', 'README.md', 'theirs\n');
    judged(h, b, it.id, 2, 'pass');
    await until(() => h.claude().sessions[0].messages.length, WAIT, 'the message');
    const c = cloudOf(b, it.id, 1);
    const said = h.claude().sessions[0].messages[0];
    assert.match(said, new RegExp(`git merge origin/${c.code}-target`));
    assert.doesNotMatch(said, /git rebase/);
    assert.equal(h.git('me/app', 'rev-parse', `${c.code}-target`), base);
  });
});

test('cloud: an old session that pushes after Start again never reaches the item', async () => {
  const h = cloudHome();
  await run(h, async (b) => {
    const it = create(b);
    await session(h, b, it.id, 1);
    b.e.decide((await card(b, it.id, /silent/)).id, 'start_again');
    await session(h, b, it.id, 2);
    built(h, b, it.id, 1, { file: 'old.txt' });
    const line = b.hub.describe(b.e.mustItem(it.id)).sessions.find((s) => s.live && s.cloud);
    assert.deepEqual(line?.old_sessions, [cloudOf(b, it.id, 1).url]);
    await pause(400);
    assert.equal(b.e.mustItem(it.id).stage, 'build');
    const commit = built(h, b, it.id, 2, { file: 'new.txt' });
    await session(h, b, it.id, 3);
    assert.equal(cloudOf(b, it.id, 3).given, commit);
  });
});

test('cloud: a silent agent needs me, and is never shown as running', async () => {
  const h = cloudHome();
  await run(h, async (b) => {
    const it = create(b);
    await session(h, b, it.id, 1);
    await until(() => /^build runs in the cloud, last heard from .+ ago$/.test(section(b, it.id).reason), WAIT, 'the reason');
    assert.equal(section(b, it.id).section, 'agent_working');
    const long = b.e.now() - 61 * 60_000;
    b.store.patchCloud(cloudOf(b, it.id, 1).id, { heard_at: long, quiet_since: long });
    const d = await card(b, it.id, /silent/);
    assert.equal(section(b, it.id).section, 'your_move');
    assert.match(section(b, it.id).reason, /^build in the cloud has sent nothing for 1 h/);
    assert.match(d.prompt ?? '', /cannot tell which/);
    assert.equal(b.hub.describe(b.e.mustItem(it.id)).sessions.find((s) => s.cloud)?.glyph, 'needs_you');
    assert.match(b.hub.describe(b.e.mustItem(it.id)).steps.at(-1)?.meaning ?? '', /^It waits for you/);
    b.e.decide(d.id, 'wait_longer');
    await until(() => section(b, it.id).section === 'agent_working', WAIT, 'working again');
    // a new commit counts as hearing from it, also while its card is open
    await card(b, it.id, /silent/);
    h.commit('me/app', cloudOf(b, it.id, 1).code, 'a.txt', 'a');
    await until(() => section(b, it.id).section === 'agent_working', WAIT, 'heard again');
  });
});

test('cloud: limits.cloud_silence says when a silent agent needs me, and limits.cloud_agents how many run', async () => {
  const h = cloudHome({ settings: 'limits:\n  cloud_silence: 100h\n  cloud_agents: 1\n' });
  await run(h, async (b) => {
    const one = create(b);
    await session(h, b, one.id, 1);
    const two = create(b, { title: 'Two' });
    await until(() => /waits for a free slot in the cloud, next in line/.test(section(b, two.id).reason), WAIT, 'the line');
    assert.equal(b.e.admission.running, 0);
    await pause(4200);
    assert.deepEqual(b.store.openDecisions(one.id), []);
    await b.e.restartItem(one.id, () => b.e.finish(one.id, 'cancelled', 'x'));
    await session(h, b, two.id, 1);
  });
});

test('cloud: a session that is gone needs me', async () => {
  const h = cloudHome();
  await run(h, async (b) => {
    const it = create(b);
    const s = await session(h, b, it.id, 1);
    h.setClaude({ gone: [s.id] });
    b.hub.answer(b.e.mustItem(it.id), 'How far are you?');
    const d = await card(b, it.id, /gone/);
    assert.deepEqual(d.choices, ['start_again', 'run_here']);
  });
});

test('cloud: a message that does not get through needs me after three tries, and is sent when I say so', async () => {
  const h = cloudHome();
  await run(h, async (b) => {
    const it = create(b);
    await session(h, b, it.id, 1);
    h.setClaude({ deaf: true });
    b.hub.answer(b.e.mustItem(it.id), 'Use blue.');
    const d = await card(b, it.id, /did not get a message/);
    h.setClaude({ deaf: false });
    b.e.decide(d.id, 'send_again');
    await until(() => h.claude().sessions[0].messages.length, WAIT, 'the message');
    assert.deepEqual(h.claude().sessions[0].messages, ['Use blue.']);
  });
});

test('cloud: GitHub away three times in a row needs me, and the item goes on when it is back', async () => {
  const h = cloudHome();
  await run(h, async (b) => {
    const it = create(b);
    await session(h, b, it.id, 1);
    const at = `${h.github().remotes}/me/app.git`;
    renameSync(at, `${at}.away`);
    await card(b, it.id, /GitHub cannot be reached/);
    assert.equal(section(b, it.id).reason, 'GitHub cannot be reached');
    renameSync(`${at}.away`, at);
    await until(() => section(b, it.id).section === 'agent_working', WAIT, 'going on');
    assert.equal(h.claude().starts, 1);
  });
});

test('cloud: a question needs me, my answer reaches the session, and it is not asked again', async () => {
  const h = cloudHome();
  await run(h, async (b) => {
    const it = create(b);
    await session(h, b, it.id, 1);
    const c = cloudOf(b, it.id, 1);
    h.report('me/app', c.code, { task: c.task, status: 'question', question: 'Blue or red?\n1. Blue\n2. Red' });
    const a = await until(() => b.hub.describe(b.e.mustItem(it.id)).attention, WAIT, 'the question');
    assert.deepEqual([a.kind, a.reply], ['question', true]);
    assert.match(a.why ?? '', /Blue or red/);
    // silence does not count while the answer is mine to give
    await pause(4000);
    assert.equal(b.store.openDecisions(it.id).filter((d) => d.kind === 'cloud').length, 0);
    b.hub.answer(b.e.mustItem(it.id), '1. Blue', a.decision as number);
    await until(() => h.claude().sessions[0].messages.length, WAIT, 'the answer');
    assert.match(h.claude().sessions[0].messages[0], /The answer to your question:\n1\. Blue/);
    await pause(400);
    assert.equal(section(b, it.id).section, 'agent_working');
    assert.equal(b.store.decisions(it.id).filter((d) => d.kind === 'question').length, 1);
    built(h, b, it.id, 1);
    await session(h, b, it.id, 2);
  });
});

test('cloud: after a restart the session goes on, work finished meanwhile counts, and nothing is handled twice', async () => {
  const h = cloudHome();
  let id = 0;
  await run(h, async (b) => {
    id = create(b).id;
    await session(h, b, id, 1);
    const c = cloudOf(b, id, 1);
    h.report('me/app', c.code, { task: c.task, status: 'question', question: 'Blue or red?' });
    const d = await until(() => b.store.openDecisions(id).find((x) => x.kind === 'question'), WAIT, 'the question');
    b.hub.answer(b.e.mustItem(id), 'Blue', d.id);
    await until(() => h.claude().sessions[0].messages.length && !cloudOf(b, id, 1).outbox, WAIT, 'the answer');
  });
  await run(h, async (b) => {
    await until(() => section(b, id).reason.startsWith('build runs in the cloud'), WAIT, 'going on');
    await pause(400);
    assert.equal(b.store.decisions(id).filter((d) => d.kind === 'question').length, 1);
    assert.equal(h.claude().starts, 1);
  });
  const store = new Store(`${h.home}/run/tcb.db`);
  const c = store.clouds(id)[0];
  store.db.close();
  const commit = h.commit('me/app', c.code, 'a.txt', 'a');
  h.report('me/app', c.code, { task: c.task, status: 'finished', commit, report: REPORT });
  await run(h, async (b) => {
    await session(h, b, id, 2);
    assert.equal(cloudOf(b, id, 2).given, commit);
    assert.equal(h.claude().starts, 2);
  });
});

test('cloud: a question that is open when Towercab restarts is still there, once', async () => {
  const h = cloudHome();
  let id = 0;
  await run(h, async (b) => {
    id = create(b).id;
    await session(h, b, id, 1);
    const c = cloudOf(b, id, 1);
    h.report('me/app', c.code, { task: c.task, status: 'question', question: 'Blue or red?' });
    await until(() => b.store.openDecisions(id).find((x) => x.kind === 'question'), WAIT, 'the question');
  });
  await run(h, async (b) => {
    const a = await until(() => b.hub.describe(b.e.mustItem(id)).attention, WAIT, 'the question');
    assert.equal(a.kind, 'question');
    await pause(300);
    assert.equal(b.store.decisions(id).filter((d) => d.kind === 'question').length, 1);
    b.hub.answer(b.e.mustItem(id), 'Red', a.decision as number);
    await until(() => h.claude().sessions[0].messages.length, WAIT, 'the answer');
  });
});

test('cloud: a report of an old round or for another commit is not taken, and a wrong one goes back only so often', async () => {
  const h = cloudHome({ settings: 'limits:\n  cloud_silence: 100h\n' });
  await run(h, async (b) => {
    const it = create(b);
    await session(h, b, it.id, 1);
    const c = cloudOf(b, it.id, 1);
    const commit = h.commit('me/app', c.code, 'a.txt', 'a');
    h.report('me/app', c.code, { task: `WI-${it.id}/build/9`, status: 'finished', commit, report: REPORT });
    await pause(300);
    h.report('me/app', c.code, { task: c.task, status: 'finished', commit: c.given, report: REPORT });
    await pause(300);
    assert.deepEqual([b.e.mustItem(it.id).stage, h.claude().sessions[0].messages.length], ['build', 0]);
    const nudges = b.e.global().defaults.output_nudges;
    const wrong: [Record<string, unknown> | string, RegExp][] = [
      ['{ no', /is not valid JSON/],
      [{ task: c.task, status: 'finished', commit, report: { ...REPORT, body: 'x'.repeat(300_000) } }, /at most 256 KB are read/],
    ];
    for (let i = 0; i < nudges; i++) {
      h.report('me/app', c.code, wrong[i % 2][0]);
      await until(() => h.claude().sessions[0].messages.length === i + 1, WAIT, 'what is wrong');
      assert.match(h.claude().sessions[0].messages[i], wrong[i % 2][1]);
    }
    h.report('me/app', c.code, '[]');
    await card(b, it.id, /no valid report/);
    // a right one still counts
    h.report('me/app', c.code, { task: c.task, status: 'finished', commit, report: REPORT });
    await session(h, b, it.id, 2);
    assert.deepEqual(b.store.openDecisions(it.id), []);
  });
});

test("cloud: a reviewer's commits are not taken, and its verdict counts for the commit it was given", async () => {
  const h = cloudHome();
  await run(h, async (b) => {
    const it = create(b);
    await session(h, b, it.id, 1);
    built(h, b, it.id, 1);
    await session(h, b, it.id, 2);
    h.commit('me/app', cloudOf(b, it.id, 2).code, 'sneaky.txt', 'x');
    judged(h, b, it.id, 2, 'pass');
    await status(b, it.id, 'done');
    assert.doesNotMatch(h.git('me/app', 'log', 'main', b.e.mustItem(it.id).branch as string, '--name-only', '--format='), /sneaky/);
  });
});

test('cloud: files that are not in git stay there, and the item says so', async () => {
  const h = cloudHome({
    steps: '      - name: build\n        agent: builder\n        artifacts: [pictures/**]\n      - name: review\n        agent: reviewer\n',
  });
  await run(h, async (b) => {
    const it = create(b);
    await session(h, b, it.id, 1);
    built(h, b, it.id, 1);
    await session(h, b, it.id, 2);
    assert.ok(b.hub.describe(b.e.mustItem(it.id)).activity.some((a) => /stayed in the cloud/.test(a.text)));
  });
});

test('cloud: the item says where each agent runs, with the link, and has what was sent in place of a terminal', async () => {
  const h = cloudHome({ reviewer: 'where: computer\n' });
  await run(h, async (b) => {
    const it = create(b, { fields: { where: undefined } });
    await until(() => h.claude().local?.length, WAIT, 'the builder here');
    assert.equal(b.hub.describe(b.e.mustItem(it.id)).sessions[0].cloud, undefined);
    const far = create(b, { title: 'Far' });
    const s = await session(h, b, far.id, 1);
    const url = `https://claude.ai/code/${s.id}`;
    const view = () => b.hub.describe(b.e.mustItem(far.id));
    const line = view().sessions.find((x) => x.cloud);
    assert.deepEqual([line?.live, line?.cloud?.url, line?.cloud?.left], [true, url, false]);
    assert.deepEqual(b.e.cloud.sent(line?.id as string).map((x) => x.text), [s.task]);
    // the card of a silent one has what can work, and nothing filled in for me
    await card(b, far.id, /silent/);
    const a = view().attention;
    assert.deepEqual([a?.kind, a?.url], ['cloud', url]);
    assert.deepEqual(a?.choices.map((c) => c.label), ['Ask for its report', 'Wait longer', 'Start again', 'Run on this computer']);
    assert.match(a?.why ?? '', /the project's code runs here/);
    // here now: its line keeps the link to the session nobody stopped
    b.e.decide(a?.decision as number, 'run_here');
    const here = await until(() => view().sessions.find((x) => x.live && !x.cloud), WAIT, 'the agent here');
    assert.deepEqual(here.old_sessions, [url]);
    assert.equal(view().sessions.find((x) => x.cloud)?.cloud?.left, true);
  });
});

test('cloud: work on a project that is not mine goes through my fork, and the item names both', async () => {
  const h = cloudHome({ github: { forks: {} } });
  await run(h, async (b) => {
    const it = create(b, { repo: 'github:them/lib' });
    const s = await session(h, b, it.id, 1);
    assert.match(s.task, /Work only in me\/lib/);
    assert.match(s.task, /somebody else's project/);
    built(h, b, it.id, 1, { repo: 'me/lib' });
    await session(h, b, it.id, 2);
    judged(h, b, it.id, 2, 'pass', '', 'me/lib');
    const a = await until(() => b.hub.describe(b.e.mustItem(it.id)).attention, WAIT, 'the approval');
    assert.deepEqual([a.what, a.choices[0].label], ['Open this pull request in them/lib?', 'Open pull request']);
    assert.equal(a.posts?.[0].title, REPORT.title);
    // another agent gets the cloud agent's text marked (AGT-19)
    const seen = () => b.hub.describe(b.e.mustItem(it.id), Outside.of(b.e, b.e.mustItem(it.id)));
    assert.match(seen().open[0].posts?.[0].title ?? '', /text from outside[^\n]*\n> feat: mine$/);
    assert.match(seen().attention?.posts?.[0].body ?? '', /text from outside/);
    assert.deepEqual(b.hub.describe(b.e.mustItem(it.id)).forks, [{ original: 'them/lib', fork: 'me/lib' }]);
    assert.equal(h.github().prs, undefined);
    assert.deepEqual(h.branches('them/lib'), ['main']);
  });
});

test('cloud: a session that turns up after a failed start stays with me, because nothing can be sent to it', async () => {
  const h = cloudHome({ settings: 'limits:\n  cloud_silence: 1h\n' });
  h.setClaude({ start: 'silent' });
  await run(h, async (b) => {
    const it = create(b);
    await card(b, it.id, /did not start/);
    const c = cloudOf(b, it.id, 1);
    const mine = () => b.store.openDecisions(it.id);
    // a commit alone: it lives, and still needs me
    h.commit('me/app', c.code, 'a.txt', 'a');
    assert.deepEqual((await card(b, it.id, /cannot write to build/)).choices, ['start_again', 'run_here']);
    assert.equal(section(b, it.id).section, 'your_move');
    // its question is on the card, with no field for an answer that cannot arrive
    h.report('me/app', c.code, { task: c.task, status: 'question', question: 'Which colour?' });
    const asks = await until(() => mine().find((d) => /Which colour\?/.test(d.prompt ?? '')), WAIT, 'the question');
    assert.deepEqual([asks.kind, mine().length], ['cloud', 1]);
    // for another agent only the question on the card is marked, not what Towercab says around it (AGT-19)
    const seen = b.hub.describe(b.e.mustItem(it.id), Outside.of(b.e, b.e.mustItem(it.id)));
    assert.match(seen.open[0].prompt ?? '', /^Its session gave no link[\s\S]*or start again:\n\nThe agent worked in Claude's cloud, [^\n]*\n> Which colour\?\n\nIf you run it on this computer/);
    assert.throws(() => b.hub.answer(b.e.mustItem(it.id), 'Blue.'), /has no link to the cloud session of build/);
    // an invalid report leaves nothing waiting to be sent, and the item stays with me
    h.report('me/app', c.code, 'no json');
    await until(() => mine().find((d) => /cannot use its report/.test(d.prompt ?? '')), WAIT, 'what is wrong');
    await pause(4500);
    assert.equal(cloudOf(b, it.id, 1).outbox, null);
    assert.equal(section(b, it.id).section, 'your_move');
    assert.equal(b.hub.describe(b.e.mustItem(it.id)).sessions[0].glyph, 'needs_you');
    // what it finishes still counts
    h.setClaude({ start: 'ok' });
    built(h, b, it.id, 1);
    await session(h, b, it.id, 2);
    assert.deepEqual(mine(), []);
  });
});
