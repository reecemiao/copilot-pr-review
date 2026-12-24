import * as vscode from 'vscode';

export class UnknownAddressError extends Error {}

/**
 * Signs in to the GitHub address that a pull request is on, and returns the access token.
 *
 * The address comes from a URL that someone pasted, so it has to match the settings first. Otherwise a link
 * to another server could collect the token. Workspace settings count too, which is safe only because VS Code
 * keeps this extension switched off in workspaces that the person doesn't trust.
 */
export async function signIn(origin: string): Promise<string> {
  const isGitHubCom = origin === 'https://github.com';
  if (!isGitHubCom) {
    checkEnterpriseAddress(origin);
  }
  const provider = isGitHubCom ? 'github' : 'github-enterprise';
  // GitHub has no narrower permission that can read private pull requests.
  const scopes = ['repo'];
  try {
    return (await vscode.authentication.getSession(provider, scopes, { createIfNone: true })).accessToken;
  } catch (error) {
    // VS Code's own message can be as short as "Cancelled".
    throw new Error(`Can’t sign in to GitHub: ${error instanceof Error ? error.message : error}`, { cause: error });
  }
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
