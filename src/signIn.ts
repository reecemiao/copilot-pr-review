import * as vscode from 'vscode';

export class UnknownAddressError extends Error {}

/** Signs in to a GitHub address, and returns the access token. */
export async function signIn(origin: string): Promise<string> {
  try {
    return (await getSession(origin, { createIfNone: true }))!.accessToken;
  } catch (error) {
    if (error instanceof UnknownAddressError) {
      throw error;
    }
    // VS Code's own message can be as short as "Cancelled".
    throw new Error(`Can’t sign in to GitHub: ${error instanceof Error ? error.message : error}`, { cause: error });
  }
}

/** Returns the access token if the person has already allowed this extension to sign in. It asks them nothing. */
export async function findSignIn(origin: string): Promise<string | undefined> {
  return (await getSession(origin, { silent: true }))?.accessToken;
}

/** The GitHub address that the person works with: their company's, if VS Code knows one. */
export function homeAddress(): string {
  const [address] = enterpriseAddresses();
  return address ?? 'https://github.com';
}

/**
 * The address can come from a URL that someone pasted, so it has to match the settings first. Otherwise a link
 * to another server could collect the token. Workspace settings count too, which is safe only because VS Code
 * keeps this extension switched off in workspaces that the person doesn't trust.
 */
async function getSession(
  origin: string,
  options: vscode.AuthenticationGetSessionOptions,
): Promise<vscode.AuthenticationSession | undefined> {
  const isGitHubCom = origin === 'https://github.com';
  if (!isGitHubCom) {
    checkEnterpriseAddress(origin);
  }
  const provider = isGitHubCom ? 'github' : 'github-enterprise';
  // GitHub has no narrower permission that can read private pull requests. This one can also post reviews.
  const scopes = ['repo'];
  return vscode.authentication.getSession(provider, scopes, options);
}

function checkEnterpriseAddress(origin: string): void {
  const addresses = enterpriseAddresses();
  if (!addresses.has(origin)) {
    throw new UnknownAddressError(
      `VS Code doesn’t know ${origin} as your GitHub address. If it is, add it to the setting github-enterprise.uris.`,
    );
  }
  // VS Code signs in to every enterprise address through one provider, and doesn't say which of them a session
  // belongs to. Only a single address leaves no doubt about where the token may go.
  if (addresses.size > 1) {
    throw new UnknownAddressError(
      `The setting github-enterprise.uris lists ${addresses.size} addresses. For now, this extension works with one.`,
    );
  }
}

/** Reads the settings the way VS Code's own GitHub sign-in does: the old one counts only without the new one. */
function enterpriseAddresses(): Set<string> {
  const settings = vscode.workspace.getConfiguration('github-enterprise');
  const list = settings.inspect<string[]>('uris');
  const hasList = [list?.globalValue, list?.workspaceValue, list?.workspaceFolderValue].some(value => value !== undefined);
  const addresses = hasList ? settings.get<string[]>('uris', []) : [settings.get('uri', '')];
  return new Set(addresses.flatMap(address => URL.parse(address)?.origin ?? []));
}
