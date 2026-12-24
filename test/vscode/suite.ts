// Runs inside VS Code. GitHub is a small server on this computer, and Copilot is the extension in fake-copilot.
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as vscode from 'vscode';

interface FakeCopilot {
  models: unknown[];
  answer: (report: (text: string) => void, token: vscode.CancellationToken) => Promise<void>;
  requests: { model: string; prompt: string }[];
}

/** Takes the place of the person: what they paste, and what VS Code asked or told them. */
const person = {
  url: '',
  signIns: [] as string[],
  choices: [] as string[],
  errors: [] as string[],
  refusesToSignIn: false,
  cancel: new vscode.CancellationTokenSource(),
};
Object.assign(vscode.window, {
  showInputBox: async () => person.url,
  showQuickPick: async (items: vscode.QuickPickItem[]) => {
    person.choices.push(...items.map(item => item.label));
    return items[0];
  },
  showErrorMessage: async (message: string, ...buttons: string[]) => {
    person.errors.push([message, ...buttons].join(' | '));
  },
  withProgress: (_options: unknown, task: (progress: object, token: vscode.CancellationToken) => Promise<void>) =>
    task({ report: () => {} }, person.cancel.token),
});
Object.assign(vscode.authentication, {
  getSession: async (provider: string, scopes: string[]) => {
    person.signIns.push(`${provider}: ${scopes}`);
    if (person.refusesToSignIn) {
      throw new Error('User did not consent to login.');
    }
    return { accessToken: 'test-token' };
  },
});

const gitHubRequests: IncomingMessage[] = [];
const gitHub = createServer((request, response) => {
  gitHubRequests.push(request);
  const send = (status: number, body: unknown, headers = {}) =>
    response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
  switch (request.url?.replace('/api/v3/repos/octo/shop/pulls', '')) {
    case '/7':
      return send(200, { title: 'Export orders', body: 'Adds a CSV export.' });
    case '/7/files?per_page=100&page=1':
      return send(200, [
        { filename: 'src/export.ts', status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1 @@\n+toCsv()' },
      ]);
    case '/403':
      return send(403, { message: 'Not authorized.' }, { 'x-github-sso': 'required; url=https://github.com/orgs/octo/sso' });
    default:
      return send(404, { message: 'Not Found' });
  }
});

export async function run(): Promise<void> {
  await new Promise<void>(resolve => gitHub.listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${(gitHub.address() as AddressInfo).port}`;
  const pullRequest = `${address}/octo/shop/pull/7`;
  const copilot = (await vscode.extensions.getExtension('test.fake-copilot')?.activate()) as FakeCopilot;
  const { models, answer } = copilot;

  const tests: Record<string, () => Promise<void>> = {
    'asks Copilot about a pull request': async () => {
      copilot.answer = async report => {
        report('It adds ');
        report('a CSV export.');
      };
      const output = await ask(`${pullRequest}/files`, 'Copilot answered this extension.');

      assert.deepEqual(person.choices, ['Auto', 'GPT Large'], 'Auto comes first, and nothing is listed twice');
      assert.deepEqual(person.signIns, ['github-enterprise: repo']);
      assert.deepEqual(gitHubRequests.map(request => request.headers.authorization), Array(2).fill('Bearer test-token'));
      assert.deepEqual(copilot.requests.map(request => request.model), ['auto']);
      assert.match(copilot.requests[0].prompt, /Export orders[^]*Adds a CSV export\.[^]*\+toCsv\(\)/);
      assert.match(output, /^# Export orders\n[^]*- Changed files: 1\n- Model: Auto \(auto\)\n- Sent to Copilot: \d+ tokens\n/);
      assert.match(output, /\n\nIt adds a CSV export\.\n\nResult: /);
      assert.deepEqual(person.errors, []);
    },

    'sends nothing to a server that isn’t in the settings': async () => {
      await ask('https://git.example.com/octo/shop/pull/7', 'VS Code doesn’t know https://git.example.com');
      assert.deepEqual(person.signIns, []);
      assert.match(person.errors[0], / \| Open Settings$/);
    },

    'sends nothing while there is more than one enterprise address': async () => {
      await setAddresses([address, 'https://octo.ghe.com']);
      await ask(pullRequest, 'The setting github-enterprise.uris lists 2 addresses.');
      assert.deepEqual(person.signIns, []);
      assert.equal(gitHubRequests.length, 0);
    },

    'signs in to github.com without any setting': async () => {
      await setAddresses(undefined);
      const { fetch } = globalThis;
      const urls: unknown[] = [];
      globalThis.fetch = async url => {
        urls.push(url);
        return Response.json({ message: 'Bad credentials' }, { status: 401 });
      };
      try {
        await ask('https://github.com/octo/shop/pull/7', 'GitHub answered 401: Bad credentials');
      } finally {
        globalThis.fetch = fetch;
      }
      assert.deepEqual(person.signIns, ['github: repo']);
      assert.deepEqual(urls, ['https://api.github.com/repos/octo/shop/pulls/7']);
    },

    'reports that the person didn’t sign in': async () => {
      person.refusesToSignIn = true;
      await ask(pullRequest, 'Can’t sign in to GitHub: User did not consent to login.');
      assert.equal(gitHubRequests.length, 0);
    },

    'reports a pull request that isn’t there': async () => {
      await ask(`${address}/octo/shop/pull/404`, 'GitHub can’t find this pull request');
      assert.equal(copilot.requests.length, 0);
    },

    'offers to authorize the sign-in for single sign-on': async () => {
      await ask(`${address}/octo/shop/pull/403`, 'GitHub answered 403: Not authorized.');
      assert.match(person.errors[0], / \| Authorize$/);
    },

    'reports that Copilot isn’t there': async () => {
      copilot.models = [];
      await ask(pullRequest, 'Copilot offers no models here. Sign in to Copilot in VS Code first.');
      assert.deepEqual(person.signIns, []);
    },

    'reports that the extension may not use Copilot': async () => {
      copilot.answer = async () => {
        throw vscode.LanguageModelError.NoPermissions('No.');
      };
      await ask(pullRequest, 'This extension isn’t allowed to use Copilot.');
    },

    'passes on what Copilot says about a used-up allowance': async () => {
      copilot.answer = async () => {
        // This is how Copilot 0.79 reports it, although the API's documentation says LanguageModelError.Blocked.
        throw Object.assign(new vscode.LanguageModelError('You’ve used it all.'), { name: 'ChatQuotaExceeded' });
      };
      await ask(pullRequest, 'Copilot didn’t answer: You’ve used it all.');
    },

    'doesn’t count half an answer': async () => {
      copilot.answer = async report => {
        report('It adds ');
        throw new Error('Connection lost.');
      };
      const output = await ask(pullRequest, 'Copilot didn’t answer: Connection lost.');
      assert.doesNotMatch(output, /Copilot answered/);
    },

    'doesn’t count an empty answer': async () => {
      copilot.answer = async report => report('\n');
      const output = await ask(pullRequest, 'Copilot sent an empty answer.');
      assert.doesNotMatch(output, /Copilot answered/);
    },

    'stops when the person cancels': async () => {
      copilot.answer = async (report, token) => {
        report('It adds ');
        const stopped = new Promise(resolve => token.onCancellationRequested(resolve));
        person.cancel.cancel();
        await stopped;
      };
      const output = await ask(pullRequest, undefined);
      assert.match(output, /^# Export orders\n/);
      assert.doesNotMatch(output, /Result:/);
      assert.deepEqual(person.errors, []);
    },
  };

  let failures = 0;
  for (const [name, test] of Object.entries(tests)) {
    Object.assign(copilot, { models, answer });
    Object.assign(person, { refusesToSignIn: false, cancel: new vscode.CancellationTokenSource() });
    for (const list of [person.signIns, person.choices, person.errors, gitHubRequests, copilot.requests]) {
      list.length = 0;
    }
    await setAddresses([address]);
    try {
      await test();
      report(`✔ ${name}`);
    } catch (error) {
      failures++;
      report(`✖ ${name}\n${error instanceof Error ? error.stack : error}\n`);
    }
  }
  await setAddresses(undefined);
  gitHub.close();
  assert.equal(failures, 0, `${failures} tests failed`);
}

/** Runs the command, and returns what the Output panel shows once it has the expected result. */
async function ask(url: string, result: string | undefined): Promise<string> {
  person.url = url;
  await vscode.commands.executeCommand('copilotPrReview.askAboutPullRequest');

  // The panel shows new text a moment after the extension writes it.
  let output = '';
  for (let attempt = 0; attempt < 30; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    const panel = vscode.workspace.textDocuments.find(document => document.uri.scheme === 'output');
    output = panel?.getText().replaceAll('\r\n', '\n') ?? '';
    if (result && output.includes(`Result: ${result}`)) {
      return output;
    }
  }
  assert.equal(result, undefined, `The Output panel shows:\n${output}`);
  return output;
}

async function setAddresses(addresses: string[] | undefined): Promise<void> {
  const settings = vscode.workspace.getConfiguration('github-enterprise');
  await settings.update('uris', addresses, vscode.ConfigurationTarget.Global);
}

function report(line: string): void {
  appendFileSync(process.env.REPORT_FILE ?? '', `${line}\n`);
}
