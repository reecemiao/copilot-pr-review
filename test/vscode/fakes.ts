// Takes the place of what the tests can't or mustn't use: the person in front of VS Code, their sign-in, and GitHub.
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import * as vscode from 'vscode';

export interface FakeCopilot {
  models: unknown[];
  answer: (report: (text: string) => void, token: vscode.CancellationToken) => Promise<void>;
  requests: { model: string; prompt: string }[];
}

/** What the person does, and what VS Code asked or told them. */
export const person = {
  url: '',
  /** What they pick from the next lists. Without anything here it is the first item, and null means that they cancel. */
  picks: [] as (string | string[] | null)[],
  hasSignedIn: true,
  refusesToSignIn: false,
  cancel: new vscode.CancellationTokenSource(),
  signIns: [] as string[],
  choices: [] as string[],
  errors: [] as string[],
};

/** Status, content and headers of an answer. Text is sent as it is, and everything else as JSON. */
type Answer = [status: number, content: unknown, headers?: Record<string, string>];

export const gitHub = {
  address: '',
  answers: {} as Record<string, Answer>,
  requests: [] as { request: string; token: string | undefined; body: string }[],
};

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

/** Finds elements in the review tab, does something with the first one, and returns the texts that are visible then. */
export async function page(selector: string, action?: 'click' | 'type', text?: string): Promise<string[]> {
  if (!panel) {
    throw new Error(`No review tab is open. The person saw: ${person.errors}`);
  }
  const test = pageAnswers.size + 1;
  const answer = new Promise<string[]>(resolve => pageAnswers.set(test, resolve));
  await panel.webview.postMessage({ test, selector, action, text });
  return answer;
}

export function hasTab(): boolean {
  return panel !== undefined;
}

export async function startGitHub(): Promise<() => void> {
  const server = createServer(async (request, response) => {
    const path = request.url!.replace('/api/v3', '');
    gitHub.requests.push({
      request: `${request.method} ${path}`,
      token: request.headers.authorization,
      body: await read(request),
    });
    const [status, content, headers] = gitHub.answers[path] ?? [404, { message: 'Not Found' }];
    response.writeHead(status, headers).end(typeof content === 'string' ? content : JSON.stringify(content));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  gitHub.address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return () => server.close();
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
