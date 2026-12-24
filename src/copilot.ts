import * as vscode from 'vscode';

/** Lets the person pick one of the models that Copilot offers under their license. */
export async function pickModel(): Promise<vscode.LanguageModelChat | undefined> {
  const models = await vscode.lm.selectChatModels({ vendor: 'copilot' });
  if (models.length === 0) {
    // VS Code doesn't say why. It hides the Copilot extension too, both when nobody has signed in and when it is off.
    throw new Error(
      'Copilot offers no models here. Sign in to Copilot in VS Code first. If you are signed in, your account has no license, or an administrator has switched Copilot off.',
    );
  }
  const items = models
    // Copilot lists some models a second time, under names for its own use.
    .filter((model, index) => models.findIndex(other => other.name === model.name) === index)
    // "Auto" goes first, because the first one is what people get by just pressing Enter.
    .sort((a, b) => Number(b.id === 'auto') - Number(a.id === 'auto'))
    .map(model => ({ label: model.name, description: model.id, model }));
  const item = await vscode.window.showQuickPick(items, { title: 'Which Copilot model should answer?' });
  return item?.model;
}

/** Sends one prompt to Copilot. The first time, VS Code asks the person whether this extension may do that. */
export async function askCopilot(
  model: vscode.LanguageModelChat,
  prompt: string,
  token: vscode.CancellationToken,
  onText: (text: string) => void,
): Promise<void> {
  const messages = [vscode.LanguageModelChatMessage.User(prompt)];
  const justification = 'It sends the pull request you picked to Copilot and shows you the answer.';
  let hasAnswer = false;
  try {
    const response = await model.sendRequest(messages, { justification }, token);
    for await (const text of response.text) {
      hasAnswer ||= text.trim() !== '';
      onText(text);
    }
  } catch (error) {
    throw new Error(explain(error), { cause: error });
  }
  if (!hasAnswer) {
    throw new Error('Copilot sent an empty answer.');
  }
}

function explain(error: unknown): string {
  if (error instanceof vscode.LanguageModelError && error.code === vscode.LanguageModelError.NoPermissions.name) {
    return 'This extension isn’t allowed to use Copilot. Run the command again, and choose Allow when VS Code asks.';
  }
  // Copilot says itself what is wrong, such as a used-up allowance or too many requests.
  return `Copilot didn’t answer: ${error instanceof Error ? error.message : error}`;
}
