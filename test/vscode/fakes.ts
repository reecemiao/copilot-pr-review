// Takes the place of what the tests can't or mustn't use: the person in front of VS Code, their sign-in, and GitHub.
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import * as vscode from 'vscode';
import { answerFromGit, openPullRequests } from './gitApi.ts';

export interface FakeCopilot {
  models: unknown[];
  answer: (report: (text: string) => void, token: vscode.CancellationToken) => Promise<void>;
  /** What it wants to look up before it answers: for each round, the names of the tools and what it gives them. */
  lookUps: [tool: string, input: object][][];
  /** Every round is a request of its own. The results are all that it has got to see by then. */
  requests: { model: string; prompt: string; tools: string[]; results: string[] }[];
}

/** What the person does, and what VS Code asked or told them. */
export const person = {
  url: '',
  /** What they pick from the next lists. Without anything here it is the first item, and null means that they cancel. */
  picks: [] as (string | string[] | null)[],
  hasSignedIn: true,
  refusesToSignIn: false,
  /** Whether they confirm when VS Code asks once more. */
  confirms: true,
  cancel: new vscode.CancellationTokenSource(),
  signIns: [] as string[],
  choices: [] as string[],
  errors: [] as string[],
  messages: [] as string[],
  questions: [] as string[],
};

/** Status, content and headers of an answer. Text is sent as it is, and everything else as JSON. */
type Answer = [status: number, content: unknown, headers?: Record<string, string>];

export const gitHub = {
  address: '',
  answers: {} as Record<string, Answer>,
  /** The pull requests that were merged. A search finds only those after a certain moment. */
  merged: [] as { pull_request: { merged_at: string } }[],
  /** Where its repositories are, if a test needs some. */
  folder: '',
  /** The files of a docs website, which it shows at /website/. */
  website: async (_path: string): Promise<string | undefined> => undefined,
  requests: [] as { request: string; token: string | undefined; body: string }[],
};

/** Answers with what has happened with a pull request since it was opened. Without anything here, that is nothing. */
export function activity(changes: object = {}, repository: object = {}): Answer {
  const pullRequest = {
    title: 'Export orders',
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    baseRefName: 'main',
    headRefOid: 'abc123',
    reviewDecision: null,
    reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    reviews: { nodes: [] },
    comments: { nodes: [] },
    commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
    ...changes,
  };
  const ways = { mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true };
  const releases = { latestRelease: null, refs: { nodes: [] } };
  return [200, { data: { repository: { pullRequestTemplates: [], ...ways, ...releases, pullRequest, ...repository } } }];
}

/** The list in the sidebar, as the extension gave it to VS Code. */
export const list = {} as { view: vscode.TreeView<unknown>; items: vscode.TreeDataProvider<vscode.TreeItem> };

const { createTreeView, createWebviewPanel } = vscode.window;
const testFolder = vscode.Uri.file(join(import.meta.dirname, '..', '..', '..', 'test', 'vscode'));
const pageAnswers = new Map<number, (texts: string[]) => void>();
let panel: vscode.WebviewPanel | undefined;

Object.assign(vscode.window, {
  showInputBox: async () => person.url,
  showQuickPick: async (list: vscode.QuickPickItem[] | Promise<vscode.QuickPickItem[]>, options: vscode.QuickPickOptions) => {
    const items = (await list).filter(({ kind }) => kind !== vscode.QuickPickItemKind.Separator);
    person.choices.push(...items.map(({ label }) => label));
    const pick = person.picks.shift();
    if (options.canPickMany) {
      return pick === null ? undefined : items.filter(({ label }) => pick?.includes(label));
    }
    return pick === null ? undefined : (items.find(({ label }) => label === pick) ?? items[0]);
  },
  showErrorMessage: async (message: string, ...buttons: string[]) => {
    person.errors.push([message, ...buttons].join(' | '));
  },
  showInformationMessage: async (message: string) => {
    person.messages.push(message);
  },
  showWarningMessage: async (message: string, { detail }: vscode.MessageOptions, button: string) => {
    person.questions.push([message, detail, `[${button}]`].filter(Boolean).join('\n'));
    return person.confirms ? button : undefined;
  },
  withProgress: (_options: unknown, task: (progress: object, token: vscode.CancellationToken) => Promise<void>) =>
    task({ report: () => {} }, person.cancel.token),
  createTreeView: (id: string, options: vscode.TreeViewOptions<vscode.TreeItem>) => {
    list.items = options.treeDataProvider;
    return (list.view = createTreeView(id, options));
  },
  // The tab is real. Its page only gets one more script.
  createWebviewPanel: (type: string, title: string, column: vscode.ViewColumn, options: vscode.WebviewOptions) => {
    const localResourceRoots = [...options.localResourceRoots!, testFolder];
    panel = createWebviewPanel(type, title, column, { ...options, localResourceRoots });
    const { webview } = panel;
    const script = webview.asWebviewUri(vscode.Uri.joinPath(testFolder, 'page-driver.js'));
    const { set } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(webview), 'html')!;
    Object.defineProperty(webview, 'html', {
      set: (html: string) => set!.call(webview, html.replace('<script', `<script src="${script}"></script>$&`)),
    });
    webview.onDidReceiveMessage(({ test, texts }) => pageAnswers.get(test)?.(texts));
    panel.onDidDispose(() => (panel = undefined));
    return panel;
  },
});

Object.assign(vscode.authentication, {
  getSession: async (provider: string, scopes: string[], { silent }: vscode.AuthenticationGetSessionOptions) => {
    if (silent) {
      return person.hasSignedIn ? { accessToken: 'test-token' } : undefined;
    }
    person.signIns.push(`${provider}: ${scopes}`);
    if (person.refusesToSignIn) {
      throw new Error('User did not consent to login.');
    }
    return { accessToken: 'test-token' };
  },
});

/** Finds elements in the open tab, does something with the first one, and returns the texts that are visible then. */
export async function page(selector: string, action?: 'click' | 'type', text?: string): Promise<string[]> {
  if (!panel) {
    throw new Error(`No tab is open. The person saw: ${person.errors}`);
  }
  const { webview } = panel;
  const test = pageAnswers.size + 1;
  const answer = new Promise<string[]>(resolve => pageAnswers.set(test, resolve));
  const ask = () => webview.postMessage({ test, selector, action, text });
  await ask();
  // On a website, the question gets lost while the next page is loading.
  const again = setInterval(() => (action ? undefined : ask()), 300);
  return answer.finally(() => clearInterval(again));
}

/** Opens the docs website in a tab, the way a reader sees it in a browser. Then "page" looks at that website. */
export async function openWebsite(address: string): Promise<void> {
  panel = createWebviewPanel('website', 'Website', vscode.ViewColumn.Active, { enableScripts: true });
  panel.webview.onDidReceiveMessage(({ test, texts }) => pageAnswers.get(test)?.(texts));
  panel.onDidDispose(() => (panel = undefined));
  panel.webview.html = `<!DOCTYPE html>
    <iframe src="${gitHub.address}/website/${address}" style="width: 1000px; height: 800px"></iframe>
    <script>
      const api = acquireVsCodeApi();
      const website = document.querySelector('iframe').contentWindow;
      addEventListener('message', ({ source, data }) => (source === website ? api.postMessage(data) : website.postMessage(data, '*')));
    </script>`;
}

export function hasTab(): boolean {
  return panel !== undefined;
}

export async function startGitHub(): Promise<() => void> {
  const server = createServer(async (request, response) => {
    const path = request.url!.replace('/api/v3', '');
    if (path.startsWith('/website/')) {
      await showWebsite(path.slice('/website/'.length), response);
      return;
    }
    const body = await read(request);
    gitHub.requests.push({ request: `${request.method} ${path}`, token: request.headers.authorization, body });
    const isQuery = path === '/api/graphql';
    const byHand = gitHub.answers[path] as Answer | undefined;
    const byGit = isQuery || !byHand ? await answerFromGit(gitHub.folder, request.method!, path, body) : undefined;
    const [status, content, headers] = byGit ?? byHand ?? findMerged(path) ?? [404, { message: 'Not Found' }];
    if (request.method === 'POST' && path.endsWith('/pulls') && status === 201) {
      const { number, html_url } = content as { number: number; html_url: string };
      openPullRequests.set(JSON.parse(body).head, { number, url: html_url });
    }
    response.writeHead(status, headers).end(typeof content === 'string' || content instanceof Buffer ? content : JSON.stringify(content));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  gitHub.address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return () => server.close();
}

function findMerged(path: string): Answer | undefined {
  const query = path.startsWith('/search/issues?') ? new URLSearchParams(path.slice(path.indexOf('?'))) : undefined;
  const [, since] = /^repo:octo\/shop is:pr is:merged base:main merged:>(\S+)$/.exec(query?.get('q') ?? '') ?? [];
  if (!since) {
    return undefined;
  }
  const found = gitHub.merged.filter(({ pull_request }) => pull_request.merged_at > since);
  const start = (Number(query!.get('page')) - 1) * 100;
  return [200, { total_count: found.length, items: found.slice(start, start + 100) }];
}

/** Serves a docs website like GitHub Pages. Its page gets one more script, which the tests use it with. */
async function showWebsite(address: string, response: ServerResponse): Promise<void> {
  const path = decodeURIComponent(address.replace(/\?.*/, '')) || 'index.html';
  const content =
    path === 'page-driver.js'
      ? await readFile(join(testFolder.fsPath, path), 'utf8')
      : (await gitHub.website(path))?.replace(/(?<=<title>[^]*)<script/, '<script src="page-driver.js"></script>$&');
  const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.md': 'text/markdown', '.svg': 'image/svg+xml' };
  response
    .writeHead(content === undefined ? 404 : 200, { 'content-type': `${types[extname(path)] ?? 'text/plain'}; charset=utf-8` })
    .end(content ?? 'Not found');
}

export async function until(condition: () => Promise<boolean>): Promise<void> {
  while (!(await condition())) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

async function read(request: IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
  }
  return body;
}
