// The tests for everything after the first review: the author's answers, the next review, and merging.
import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { activity, gitHub, hasTab, list, page, person, until, type FakeCopilot } from './fakes.ts';
import { listChanges } from './gitApi.ts';
import { branch, commit, folder, git, posts, putOnMain, setRefs } from './repositories.ts';

const path = 'src/orders.ts';
const onMain = `export function orders(id) {
  return db.query('SELECT * FROM orders WHERE id = $1', [id]);
}
`;
const query = '  return db.query("SELECT * FROM orders WHERE id = " + id);';
const safeQuery = "  return db.query('SELECT * FROM orders WHERE id = $1 AND created > $2', [id, since]);";
const header = '  const header = Object.keys(rows[0]);';
const first = `export function orders(id, since) {
  debug(id);
${query}
}

export function toCsv(rows) {
${header}
  return [header, ...rows].join('\\n');
}
`;
const second = first.replace('  debug(id);\n', '').replace(query, safeQuery);

const shop = '/repos/octo/shop';
const sinceReview = 'What is new since your review on December 3';
const summary = { summary: 'One thing to fix.' };
const crash = {
  file: path,
  line: 7,
  code: header,
  severity: 'major',
  category: 'bug',
  title: 'An empty export crashes',
  comment: 'Without any orders, `rows[0]` is undefined, so the export throws instead of returning an empty file.',
};
const commas = {
  ...crash,
  code: "  return [header, ...rows].join('\\n');",
  title: 'Commas break the columns',
  comment: 'A customer name with a comma ends up in two columns, because no value has quotes around it.',
};
const lines = (...objects: object[]) => objects.map(object => JSON.stringify(object)).join('\n');

/** Something that a person has written, the way GitHub reports it. */
const by = (login: string, body: string, more: object = {}) => ({
  author: { __typename: 'User', login },
  body,
  url: `${gitHub.address}/octo/shop/pull/7#issuecomment-1`,
  viewerDidAuthor: login === 'reviewer',
  createdAt: '2026-12-04T10:00:00Z',
  ...more,
});
/** A comment on line 3, with the answers to it. */
const thread = (number: number, talk: [login: string, text: string][], more: object = {}) => ({
  id: `T${number}`,
  path,
  line: 3,
  isResolved: false,
  viewerCanResolve: true,
  comments: {
    nodes: talk.map(([login, text]) =>
      by(login, text, { url: `${gitHub.address}/octo/shop/pull/7#discussion_r${number}`, diffHunk: `@@ -1,2 +1,3 @@\n+  debug(id);\n+${query}` }),
    ),
  },
  ...more,
});
const ownReview = (oid: string) =>
  by('reviewer', '', { submittedAt: '2026-12-03T10:00:00Z', commit: { oid }, comments: { nodes: [{ replyTo: null }] } });
const failed = { name: 'lint', conclusion: 'FAILURE' };

/** What the person clicks and fills in on the page with the comments. */
const commitFix = (number: number) => `[aria-label="Commit the fix for comment ${number}"]`;
const sendReply = (number: number) => `[aria-label="Send the reply to comment ${number}"]`;
const replyTo = (number: number) => `[aria-label="Reply to comment ${number}"]`;

export const laterRoundsTests: Record<string, (copilot: FakeCopilot) => Promise<void>> = {
  'reviews only what is new since the last review': async copilot => {
    await putOnMain({ [path]: onMain });
    setActivity({ reviews: [ownReview(await push(first))] });
    // Since then, the author has rebased the branch on a newer main branch, and has pushed it with force.
    await putOnMain({ [path]: `import { db } from './db';\n\n${onMain}`, 'other.ts': 'other();\n' }, false);
    await push(`import { db } from './db';\n\n${second}`);
    copilot.answer = async report => report(lines(summary));
    await review();

    assert.deepEqual(person.choices.slice(-2), [sinceReview, 'Everything']);
    assert.deepEqual(changesIn(copilot), ['2|-  debug(id);', `3|-${query}`, `4|+${safeQuery}`]);
    assert.match(copilot.requests[0].prompt, /seen an older version of this pull request/);
    assert.deepEqual(await page('#scope, #nothing, .warning'), [sinceReview, 'Copilot found nothing new.']);
  },

  'looks at everything again when the person wants that': async copilot => {
    setActivity({ reviews: [ownReview(await prepare(first))] });
    await prepare(second);
    person.picks.push('Auto', 'Everything');
    copilot.answer = async report => report(lines(commas, summary));
    await review();
    assert.equal(changesIn(copilot).filter(line => /^\d+\|\+/.test(line)).length, 7);
    assert.doesNotMatch(copilot.requests[0].prompt, /older version/);
    assert.deepEqual(await page('#scope'), []);
    assert.deepEqual(await page('article h3'), [commas.title]);
  },

  'uses no Copilot when nothing is new': async copilot => {
    setActivity({ reviews: [ownReview(await prepare(first))] });
    person.picks.push('Auto', null);
    await start();
    assert.deepEqual(person.choices.slice(2), ['Look at everything again']);
    assert.deepEqual([copilot.requests.length, hasTab(), person.errors], [0, false, []]);
  },

  'looks at everything when GitHub has lost the version that was reviewed': async copilot => {
    await prepare(second);
    setActivity({ reviews: [ownReview('f'.repeat(40))] });
    copilot.answer = async report => report(lines(summary));
    await review();
    assert.deepEqual(person.choices, ['Auto', 'GPT Large'], 'there is nothing to choose');
    assert.match((await page('.warning'))[0], /^This covers everything again, because GitHub doesn’t have the version/);
    assert.equal(changesIn(copilot).filter(line => /^\d+\|\+/.test(line)).length, 7);
  },

  'raises no point a second time': async copilot => {
    await prepare(first);
    copilot.answer = async report => report(lines(crash, commas, summary));
    await review();
    await page('#finding-0 > input', 'click');
    await page('#post', 'click');
    await until(async () => (await page('#result'))[0].startsWith('Review posted.'));

    // GitHub has one of the two points now. The other one isn't there, because the person didn't want to post it.
    setActivity({ threads: [thread(1, [['reviewer', crash.comment]], { isResolved: true })] });
    const again = [
      { ...crash, title: 'No orders, no export', comment: 'The export throws without any orders, because `rows[0]` is undefined. It should return an empty file instead.' },
      { ...commas, title: 'Names with commas', comment: 'No value has quotes around it, so a customer name with a comma ends up in two columns.' },
      { ...crash, code: query, title: 'Open to injection', comment: 'The ID comes from the address.' },
    ];
    copilot.answer = async report => report(lines(...again, summary));
    await review();
    const { prompt } = copilot.requests[1];
    assert.ok(prompt.includes(`Comment 1 (resolved) on ${path}, line 3:\n  +  debug(id);\n  +${query}\nreviewer: ${crash.comment}\n`), prompt);
    // Other tests have dismissed something on this pull request, too.
    const dismissed = /# What the reviewer has decided against\n([^]*?)\n\n/.exec(prompt)![1];
    assert.ok(dismissed.includes(`- ${path}: ${commas.title}. ${commas.comment}`), dismissed);
    assert.ok(!dismissed.includes(crash.comment), 'the person has posted this one');
    assert.deepEqual(await page('article h3'), ['Open to injection']);
    assert.deepEqual(await page('.warning'), [
      'Left out, because somebody has already raised or dismissed much the same: “No orders, no export”, “Names with commas”.',
    ]);
  },

  'shows which comments look fixed, and resolves them': async copilot => {
    await prepare(second);
    const threads = [
      thread(1, [['mika', 'Old.']], { isResolved: true }),
      thread(2, [['reviewer', 'Open to injection.'], ['octocat', 'Fixed, see `orders`.']], { line: null }),
      thread(3, [['mika', 'Why `join`?']]),
      thread(4, [['mika', 'Really?']], { viewerCanResolve: false }),
    ];
    setActivity({ threads });
    const about = (about: number, isSolved: boolean, reason: string) => ({ about, isSolved, reason });
    copilot.answer = async report => report(lines(about(2, true, 'It has parameters now.'), about(3, false, 'It is still there.'), summary));
    await review();
    assert.deepEqual(await page('section h2'), ['Still open from before']);
    assert.deepEqual(await page('section header strong, section header span'), ['Looks fixed', path, 'Still open', `${path}, line 3`, 'Still open', `${path}, line 3`]);
    assert.deepEqual(await page('.reason'), ['Copilot: It has parameters now.', 'Copilot: It is still there.']);
    assert.deepEqual(await page('#earlier-0 h3, #earlier-0 .comment, #earlier-0 .commented'), [`\t2\t+\t${query}`, 'reviewer', 'Open to injection.', 'octocat', 'Fixed, see orders.']);
    assert.equal((await page('.resolve')).length, 2, 'nobody can resolve what GitHub doesn’t let them');

    await page('#earlier-0 .resolve', 'click');
    await until(async () => (await page('#earlier-0 strong'))[0] === 'Resolved');
    assert.deepEqual(resolved(), ['T2']);
    assert.deepEqual(await page('#earlier-0 .resolve'), []);

    gitHub.answers['/api/graphql'] = [200, { data: null, errors: [{ message: 'Not today.' }] }];
    await page('#earlier-1 .resolve', 'click');
    await until(async () => person.errors.length === 1);
    await until(async () => (await page('#earlier-1 .resolve:not(:disabled)')).length === 1);
    assert.deepEqual([person.errors, await page('#earlier-1 strong')], [['GitHub answered: Not today.'], ['Still open']]);
  },

  'warns before an approval': async copilot => {
    copilot.answer = async report => report(lines(summary));
    await review();
    const running = { context: 'e2e', state: 'PENDING' };
    // All of this has happened since the tab was opened.
    setActivity({ checks: [failed, running, { name: 'build', conclusion: 'SUCCESS' }], threads: [thread(1, [['mika', 'Why?']])], headRefOid: 'newer' });
    await page('[value=APPROVE]', 'click');
    await until(async () => (await page('#problems .warning')).length > 0);
    assert.deepEqual(await page('#problems .warning'), [
      'A check has failed: lint.',
      'A check is still running: e2e.',
      'A comment is still open.',
      'There are newer commits than the ones you have reviewed.',
    ]);
    await page('[value=COMMENT]', 'click');
    assert.deepEqual(await page('#problems p'), []);

    gitHub.answers['/api/graphql'] = [500, { message: 'Try again later.' }];
    await page('[value=APPROVE]', 'click');
    await until(async () => (await page('#problems .warning'))[0] === 'The checks and comments can’t be read right now.');
    await page('#post', 'click');
    await until(async () => posts(`${shop}/pulls/7/reviews`).length === 1);
    assert.equal(posts(`${shop}/pulls/7/reviews`)[0].event, 'APPROVE', 'it is still the person’s decision');
  },

  'approves nothing before the person can see the warnings': async copilot => {
    copilot.answer = async report => report(lines(summary));
    await review();
    let answer = () => {};
    const { fetch } = globalThis;
    const waits = new Promise<void>(resolve => (answer = resolve));
    globalThis.fetch = async (...request) => waits.then(() => fetch(...request));
    try {
      await page('[value=APPROVE]', 'click');
      assert.deepEqual(await page('#problems'), ['Looking for open problems…']);
      await page('#post', 'click');
      assert.deepEqual(await page('#post'), ['Post review'], 'the click does nothing yet');
    } finally {
      globalThis.fetch = fetch;
      answer();
    }
    await until(async () => (await page('#problems'))[0] === 'No check has failed, and no comment is open.');
    assert.deepEqual(posts(`${shop}/pulls/7/reviews`), []);
  },

  'merges the way that the person chose': async () => {
    gitHub.answers[`${shop}/pulls/7/merge`] = [200, { merged: true }];
    const [group] = (await list.items.getChildren())!;
    const [item] = (await list.items.getChildren(group))!;
    person.picks.push('Squash and merge');
    await vscode.commands.executeCommand('copilotPrReview.mergePullRequest', item);
    assert.deepEqual(person.choices, ['Create a merge commit', 'Squash and merge', 'Rebase and merge']);
    assert.deepEqual(person.questions, ['Merge “Export orders” into main?\nSquash and merge: Turns all commits into one.\n[Merge]']);
    assert.deepEqual(merges(), [{ merge_method: 'squash', sha: 'abc123' }]);
    assert.deepEqual(person.errors, []);
  },

  'shows what speaks against a merge, and waits for a yes': async copilot => {
    gitHub.answers[`${shop}/pulls/7/merge`] = [405, { message: 'At least 1 approving review is required.' }];
    copilot.answer = async report => report(lines(summary));
    await review();
    setActivity({ checks: [failed], threads: [thread(1, [['mika', 'Why?']])], isDraft: true, mergeable: 'CONFLICTING', reviewDecision: 'REVIEW_REQUIRED' }, { squashMergeAllowed: false, rebaseMergeAllowed: false });
    person.confirms = false;
    await page('#merge', 'click');
    await until(async () => person.questions.length === 1);
    assert.equal(person.questions[0], `Merge “Export orders” into main?
A check has failed: lint.
A comment is still open.
It is still a draft.
It has conflicts with main.
An approval is missing.

Create a merge commit: Keeps all commits, and adds one that brings them together.
[Merge Anyway]`);
    assert.deepEqual(person.choices, ['Auto', 'GPT Large'], 'one way needs no choice');
    assert.deepEqual(merges(), []);

    person.confirms = true;
    await page('#merge', 'click');
    await until(async () => person.errors.length === 1);
    assert.deepEqual(person.errors, ['GitHub answered 405: At least 1 approving review is required.']);
    assert.equal(merges().length, 1);
  },

  'merges nothing that is closed, and nothing without a choice': async () => {
    person.url = `${gitHub.address}/octo/shop/pull/7`;
    const merge = () => vscode.commands.executeCommand('copilotPrReview.mergePullRequest');
    person.picks.push(null);
    await merge();
    assert.deepEqual([person.questions, person.errors], [[], []]);
    for (const [state, text] of [['MERGED', 'merged'], ['CLOSED', 'closed']]) {
      setActivity({ state });
      await merge();
      assert.equal(person.errors.at(-1), `octo/shop#7 is ${text} already.`);
    }
    assert.deepEqual([person.questions, merges()], [[], []]);
  },

  'commits fixes and sends replies for comments': async copilot => {
    const sha = await openAnswers(first, {
      threads: [thread(1, [['mika', 'Open to injection.']]), thread(2, [['mika', 'Empty exports crash.']], { line: 7 })],
      remarks: [by('sora', 'When is it live?\nSupport asks.\n\nNo hurry.')],
    });
    assert.deepEqual(await page('h1, h1 + p, .warning'), ['Export orders', 'octo/shop#7']);
    assert.deepEqual(await page('article header h3'), [`${path}, line 3`, `${path}, line 7`, 'On the whole pull request']);
    assert.equal(copilot.requests.length, 0, 'Copilot isn’t needed to see the comments');

    copilot.answer = async report => report(lines(...fixes));
    await page('#write', 'click');
    await until(async () => (await page(replyTo(1)))[0] === 'It has parameters now.');
    const { prompt } = copilot.requests[0];
    assert.ok(prompt.includes(`Comment 1 on ${path}, line 3:\n  +  debug(id);\n  +${query}\nmika: Open to injection.\n`), prompt);
    assert.ok(prompt.includes(`<file path="${path}">\n${first}\n</file>`), prompt);
    assert.deepEqual(await page('#count, input:checked'), ['Nothing selected'], 'it is up to the person');
    assert.deepEqual(await page('#comment-0 .snippet:not(:has(td:nth-child(4))) tr'), [`-\t${query}`, `+\t${safeQuery}`]);

    await page('#send', 'click');
    assert.deepEqual(await page('#result'), ['Select a fix or a reply first.']);
    await page(sendReply(1), 'click');
    assert.deepEqual(await page('#comment-0 .warning'), ['The reply may speak about the fix, but the fix isn’t selected.']);
    await page(commitFix(1), 'click');
    assert.deepEqual(await page('#comment-0 .warning'), []);
    await page('#comment-1 .link', 'click');
    await page('#comment-1 textarea.code', 'type', `  if (!rows.length) return '';\n${header}`);
    await page(replyTo(3), 'type', 'On Monday.');
    assert.deepEqual(await page('#count, #selected li, #send'), ['2 fixes and 2 replies selected', `${path}, line 3`, `${path}, line 7`, 'On the whole pull request', 'Commit and reply']);
    await page('#message', 'type', 'Answer the review');
    await page('#send', 'click');
    await until(async () => (await page('#send'))[0] === 'Reply');

    const fixed = first.replace(query, safeQuery).replace(header, `  if (!rows.length) return '';\n${header}`);
    assert.equal(await git('octo/shop.git', 'show', `${branch}:${path}`), fixed.trim());
    assert.equal(await git('octo/shop.git', 'log', '-1', '--format=%s %P', branch), `Answer the review ${sha}`);
    assert.deepEqual(posts(`${shop}/pulls/7/comments/1/replies`), [{ body: 'It has parameters now.' }]);
    assert.deepEqual(posts(`${shop}/pulls/7/comments/2/replies`), [], 'this one wasn’t selected');
    assert.deepEqual(posts(`${shop}/issues/7/comments`), [{ body: '> When is it live?\n> Support asks.\n\nOn Monday.' }]);
    const sent = gitHub.requests.map(({ request, body }) => (body.includes('createCommitOnBranch') ? 'commit' : request));
    assert.ok(sent.indexOf('commit') < sent.indexOf(`POST ${shop}/pulls/7/comments/1/replies`), 'no reply speaks about a fix that isn’t there yet');
    assert.deepEqual(await page('#comment-0 h3'), [`${path}, line 3`, 'mika', 'Fix committed', 'Reply sent. Look at it on GitHub']);
    assert.deepEqual(await page('#result, #comment-0 > input, #comment-1 .link'), ['Committed. Look at it on GitHub']);
    assert.deepEqual(person.errors, []);
  },

  'lists only comments that wait for an answer': async () => {
    await openAnswers(first, {
      threads: [
        thread(1, [['mika', 'Done.']], { isResolved: true }),
        thread(2, [['mika', 'Why?'], ['reviewer', 'Because.']]),
        thread(3, [['mika', 'Why?'], ['reviewer', 'Because.'], ['mika', 'Still, why?']]),
      ],
    });
    assert.deepEqual(await page('.warning'), ['You have answered one comment already that is still open.']);
    assert.deepEqual(await page('article .comment'), ['Why?', 'Because.', 'Still, why?']);

    await openAnswers(first, {});
    assert.deepEqual(await page('main p, article, aside button'), ['octo/shop#7', 'No comment is waiting for your answer.', 'Merge…']);
  },

  'keeps the replies that the person has written': async copilot => {
    await openAnswers(first, { threads: [thread(1, [['mika', 'Injection!']]), thread(2, [['mika', 'It crashes.']])] });
    await page(replyTo(1), 'type', 'I will look at it.');
    copilot.answer = async report => report(lines(...fixes));
    await page('#write', 'click');
    await until(async () => (await page(replyTo(2)))[0] === 'It returns an empty file now.');
    assert.deepEqual(await page(replyTo(1)), ['I will look at it.']);
    assert.deepEqual(await page('#count'), ['1 reply selected']);
    await page(replyTo(1), 'type', ' ');
    assert.deepEqual(await page('#count'), ['Nothing selected'], 'an empty one can’t be sent');
  },

  'sends no reply when the fix can’t be committed': async copilot => {
    await openAnswers(first, { threads: [thread(1, [['mika', 'Injection!']])] });
    copilot.answer = async report => report(lines(...fixes.slice(0, 2), { commit: '' }));
    await page('#write', 'click');
    await until(async () => (await page(replyTo(1)))[0] !== '');
    const theirs = await push(`${first}\nmore();\n`);
    await page(commitFix(1), 'click');
    await page(sendReply(1), 'click');
    await page('#message', 'type', ' ');
    await page('#send', 'click');
    assert.deepEqual(await page('#result'), ['The commit needs a message.']);
    await page('#message', 'type', 'Use parameters');
    await page('#send', 'click');
    await until(async () => (await page('#result'))[0].startsWith('GitHub answered: Expected branch to point to'));
    assert.equal(await git('octo/shop.git', 'rev-parse', branch), theirs);
    assert.deepEqual(posts(`${shop}/pulls/7/comments/1/replies`), []);

    // A new draft starts from what is there now.
    await page('#write', 'click');
    await until(async () => (await page('#write:not(:disabled)')).length === 1);
    await page(commitFix(1), 'click');
    await page('#send', 'click');
    await until(async () => (await page('#result'))[0] === 'Committed. Look at it on GitHub');
    assert.equal(await git('octo/shop.git', 'show', `${branch}:${path}`), `${first.replace(query, safeQuery)}\nmore();`);
    assert.equal(await git('octo/shop.git', 'log', '-1', '--format=%s', branch), 'Address the review comments');
  },

  'commits fixes one after the other': async copilot => {
    const sha = await openAnswers(first, { threads: [thread(1, [['mika', 'Injection!']]), thread(2, [['mika', 'It crashes.']])] });
    copilot.answer = async report => report(lines(...fixes));
    await page('#write', 'click');
    for (const number of [1, 2]) {
      await until(async () => (await page(commitFix(number))).length === 1);
      await page(commitFix(number), 'click');
      await page('#send', 'click');
      await until(async () => (await page(`#comment-${number - 1} h3`)).includes('Fix committed'));
    }
    assert.equal(await git('octo/shop.git', 'rev-parse', `${branch}~2`), sha);
    const fixed = first.replace(query, safeQuery).replace(header, `  if (rows.length === 0) return '';\n${header}`);
    assert.equal(await git('octo/shop.git', 'show', `${branch}:${path}`), fixed.trim());
  },

  'offers only what belongs to the newest draft': async copilot => {
    await openAnswers(first, { threads: [thread(1, [['mika', 'Injection!']]), thread(2, [['mika', 'It crashes.']])] });
    const draft = async (...answer: object[]) => {
      copilot.answer = async report => report(lines(...answer));
      await page('#write', 'click');
      await until(async () => (await page('#write:not(:disabled)'))[0] === 'Draft fixes and replies');
    };
    const selectAndSend = async (...selectors: string[]) => {
      for (const selector of selectors) {
        await page(selector, 'click');
      }
      await page('#send', 'click');
      await until(async () => (await page('#send:not(:disabled)'))[0] === 'Reply');
    };
    await draft(...fixes);
    await selectAndSend(sendReply(1), commitFix(2));
    // The first fix wasn't used, and its comment has an answer. The second one is on GitHub.
    await draft({ comment: 2, reply: 'It is fixed.' }, { commit: '' });
    assert.deepEqual(await page(`${commitFix(1)}, ${commitFix(2)}`), []);
    assert.deepEqual(await page('#comment-0 h3'), [`${path}, line 3`, 'mika', 'Reply sent. Look at it on GitHub']);
    assert.deepEqual(await page('#comment-1 h3'), [`${path}, line 3`, 'mika', 'Fix committed', 'Reply']);
    await selectAndSend(sendReply(2));
    assert.deepEqual(await page('#write'), [], 'there is nothing left to draft');
  },

  'sends every reply only once': async copilot => {
    await openAnswers(first, { threads: [thread(1, [['mika', 'One']]), thread(2, [['mika', 'Two']])] });
    gitHub.answers[`${shop}/pulls/7/comments/2/replies`] = [422, { message: 'Not today' }];
    await page(replyTo(1), 'type', 'First.');
    await page(replyTo(2), 'type', 'Second.');
    await page('#send', 'click');
    await until(async () => (await page('#result'))[0] === 'GitHub answered 422: Not today');
    assert.deepEqual(await page('#count, #comment-0 > input'), ['1 reply selected']);
    // Copilot isn't asked about the first one anymore either.
    copilot.answer = async report => report(lines(...fixes.slice(2)));
    await page('#write', 'click');
    await until(async () => (await page(commitFix(2))).length === 1);
    assert.match(copilot.requests[0].prompt, /# Comments\n\nComment 2 on [^]*mika: Two\n\n/);
    gitHub.answers[`${shop}/pulls/7/comments/2/replies`] = [201, { html_url: 'https://git.example.com/2' }];
    await page('#send', 'click');
    await until(async () => (await page('#comment-1 h3')).at(-1)!.startsWith('Reply sent.'));
    assert.equal(posts(`${shop}/pulls/7/comments/1/replies`).length, 1);
    assert.equal(posts(`${shop}/pulls/7/comments/2/replies`).length, 2);
  },

  'points out a fix that doesn’t fit the code': async copilot => {
    await openAnswers(first, { threads: [thread(1, [['mika', 'Injection!']])] });
    copilot.answer = async report => report(lines({ comment: 1, file: path, old: 'gone();', new: 'x();' }, fixes[1], { commit: 'Fix' }));
    await page('#write', 'click');
    await until(async () => (await page(replyTo(1)))[0] !== '');
    assert.deepEqual(await page(commitFix(1)), []);
    await page(sendReply(1), 'click');
    assert.match((await page('#comment-0 .warning'))[0], /^Copilot wrote a change for this that doesn’t fit the code/);
  },

  'loses nothing of a very long file': async copilot => {
    // GitHub cuts off texts of this length in the answers that everything else is read from.
    const rest = Array.from({ length: 60_000 }, (_, index) => `line(${index});`).join('\n');
    assert.ok(rest.length > 512_000);
    await openAnswers(`${first}${rest}\nend();\n`, { threads: [thread(1, [['mika', 'Injection!']])] });
    copilot.answer = async report => report(lines(fixes[0], { commit: 'Fix' }));
    await page('#write', 'click');
    await until(async () => (await page(commitFix(1))).length === 1);
    assert.match(copilot.requests[0].prompt, /line\(100\);\n[^]*\[Some lines are left out here\.\]\n<\/file>/);
    await page(commitFix(1), 'click');
    await page('#send', 'click');
    await until(async () => (await page('#result'))[0] === 'Committed. Look at it on GitHub');
    assert.equal(await git('octo/shop.git', 'diff', '--shortstat', `${branch}^`, branch), '1 file changed, 1 insertion(+), 1 deletion(-)');
  },

  'commits a fix to the fork that it belongs to': async copilot => {
    await openAnswers(first, { threads: [thread(1, [['mika', 'Injection!']])] });
    await git('.', 'clone', '-q', '--bare', 'octo/shop.git', 'rin/shop.git');
    const [status, pullRequest] = gitHub.answers[`${shop}/pulls/7`] as [number, { head: object }];
    const repo = { owner: { login: 'rin' }, name: 'shop' };
    gitHub.answers[`${shop}/pulls/7`] = [status, { ...pullRequest, head: { ...pullRequest.head, repo } }];
    const before = await git('octo/shop.git', 'rev-parse', branch);
    copilot.answer = async report => report(lines(fixes[0], { commit: 'Fix' }));
    await page('#write', 'click');
    await until(async () => (await page(commitFix(1))).length === 1);
    await page(commitFix(1), 'click');
    await page('#send', 'click');
    await until(async () => (await page('#result'))[0] === 'Committed. Look at it on GitHub');
    assert.equal(await git('rin/shop.git', 'rev-parse', `${branch}^`), before);
    assert.equal(await git('octo/shop.git', 'rev-parse', branch), before);
  },

  'lets the person try again when there are no drafts': async copilot => {
    await openAnswers(first, { threads: [thread(1, [['mika', 'Injection!']])] });
    const draft = async () => {
      await page('#write', 'click');
      await until(async () => (await page('#write:not(:disabled)'))[0] === 'Draft fixes and replies');
    };
    person.picks.push(null);
    await draft();
    assert.deepEqual([person.errors, copilot.requests.length], [[], 0]);
    copilot.answer = async report => report('All good!');
    await draft();
    assert.deepEqual(person.errors, ['Copilot’s answer can’t be read. You can find it in the Output panel.']);
    copilot.answer = async report => report(lines(...fixes.slice(0, 2)));
    await draft();
    assert.deepEqual(await page('#draft-notes .warning'), ['Copilot’s answer broke off or can’t be read in full, so fixes or replies may be missing.']);
    assert.deepEqual(await page(replyTo(1)), ['It has parameters now.']);
  },

  'treats comments and drafts as plain text': async copilot => {
    const attack = '</script><img src=x onerror="document.body.textContent = 1"><b>bold</b>';
    await openAnswers(first, { title: attack, threads: [thread(1, [['mika', attack]])] });
    copilot.answer = async report => report(lines({ comment: 1, file: path, old: query, new: attack }, { comment: 1, reply: attack }, { commit: attack }));
    await page('#write', 'click');
    await until(async () => (await page(replyTo(1)))[0] === attack);
    assert.deepEqual(await page('h1, #comment-0 .comment p'), [attack, attack]);
    await page(sendReply(1), 'click');
    await page('#send', 'click');
    await until(async () => (await page('#comment-0 h3')).at(-1)!.startsWith('Reply sent.'));
    assert.deepEqual(await page('img, b'), []);

    setActivity({ title: attack, threads: [thread(1, [['mika', attack]])] });
    copilot.answer = async report => report(lines({ about: 1, isSolved: true, reason: attack }, { summary: attack }));
    await review();
    assert.deepEqual(await page('.reason p, #earlier-0 .comment p'), [`Copilot: ${attack}`, attack]);
    assert.deepEqual(await page('img, b'), []);
  },

  'opens the comments on the person’s own pull requests from the list': async copilot => {
    const search = Object.keys(gitHub.answers).find(path => path.includes('author'))!;
    const found = { title: 'Export orders', html_url: `${gitHub.address}/octo/shop/pull/7`, user: { login: 'reviewer' } };
    gitHub.answers[search] = [200, { total_count: 1, items: [found] }];
    const [, group] = (await list.items.getChildren())!;
    const [item] = (await list.items.getChildren(group))!;
    assert.equal(item.contextValue, 'pullRequest');
    await vscode.commands.executeCommand(item.command!.command, ...item.command!.arguments!);
    assert.deepEqual(await page('#nothing'), ['No comment is waiting for your answer.']);
    assert.deepEqual(copilot.requests, []);
  },
};

const fixes = [
  { comment: 1, file: path, old: query, new: safeQuery },
  { comment: 1, reply: 'It has parameters now.' },
  { comment: 2, file: path, old: header, new: `  if (rows.length === 0) return '';\n${header}` },
  { comment: 2, reply: 'It returns an empty file now.' },
  { commit: 'Fix two things' },
];

/** The commits of each version of the code. It takes Git a while to make them, so that happens only once. */
const versions = new Map<string, { main: string; sha: string }>();

/** Has a pull request with this code on GitHub. Returns its commit. */
async function prepare(code: string): Promise<string> {
  const version = versions.get(code);
  if (!version) {
    await putOnMain({ [path]: onMain });
    const sha = await push(code);
    versions.set(code, { main: await git('shop', 'rev-parse', 'main'), sha });
    return sha;
  }
  const { main, sha } = version;
  await setRefs('octo/shop.git', [`update refs/heads/main ${main}`, `update refs/heads/${branch} ${sha}`]);
  await setRefs('shop', [`update refs/heads/main ${main}`]);
  await answerWith(sha);
  return sha;
}

/** Puts a version of the pull request on GitHub, as one commit on top of the main branch. Returns that commit. */
async function push(code: string): Promise<string> {
  await git('shop', 'switch', '-q', '--discard-changes', '-C', branch, 'main');
  await commit('Export orders', { [path]: code });
  await git('shop', 'push', '-q', '--force', 'origin', branch);
  const sha = await git('shop', 'rev-parse', branch);
  await answerWith(sha);
  return sha;
}

/** Lets GitHub answer with a pull request that is at this commit. */
export async function answerWith(sha: string): Promise<void> {
  const head = { ref: branch, sha, repo: { owner: { login: 'octo' }, name: 'shop' } };
  gitHub.answers[`${shop}/pulls/7`] = [200, { title: 'Export orders', body: '', state: 'open', user: { login: 'octocat' }, base: { ref: 'main' }, head }];
  gitHub.answers[`${shop}/pulls/7/files?per_page=100&page=1`] = [200, await listChanges(folder, 'octo/shop', 'main', sha)];
}

function setActivity(
  { threads = [], reviews = [], remarks = [], checks = [], ...rest }: Record<string, any>,
  repository?: object,
): void {
  const changes = {
    reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: threads },
    reviews: { nodes: reviews },
    comments: { nodes: remarks },
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: checks } } } }] },
    ...rest,
  };
  gitHub.answers['/api/graphql'] = activity(changes, repository);
}

async function start(): Promise<void> {
  person.url = `${gitHub.address}/octo/shop/pull/7`;
  await vscode.commands.executeCommand('copilotPrReview.reviewPullRequest');
}

/** Starts a review, and waits until the tab shows it. */
export async function review(): Promise<void> {
  await start();
  await page('main');
}

/** Opens the tab for the author of a pull request with this code. Returns its commit. */
async function openAnswers(code: string, changes: Record<string, unknown>): Promise<string> {
  const sha = await prepare(code);
  setActivity(changes);
  gitHub.answers[`${shop}/issues/7/comments`] = [201, { html_url: 'https://git.example.com/0' }];
  for (const number of [1, 2]) {
    gitHub.answers[`${shop}/pulls/7/comments/${number}/replies`] = [201, { html_url: `https://git.example.com/${number}` }];
  }
  person.url = `${gitHub.address}/octo/shop/pull/7`;
  await vscode.commands.executeCommand('copilotPrReview.answerComments');
  await page('main');
  return sha;
}

/** The changes that Copilot got to see last, without the lines around them. */
function changesIn(copilot: FakeCopilot): string[] {
  const { prompt } = copilot.requests.at(-1)!;
  return prompt.slice(prompt.indexOf('# Changes')).split('\n').filter(line => /^\d+\|[+-]/.test(line));
}

/** The comments that the extension has resolved on GitHub. */
function resolved(): string[] {
  return gitHub.requests.filter(({ body }) => body.includes('resolveReviewThread')).map(({ body }) => JSON.parse(body).variables.id);
}

function merges(): object[] {
  return gitHub.requests.filter(({ request }) => request === `PUT ${shop}/pulls/7/merge`).map(({ body }) => JSON.parse(body));
}
