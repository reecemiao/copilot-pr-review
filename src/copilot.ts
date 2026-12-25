import * as vscode from 'vscode';
import type { Tool } from './lookUps.ts';

/** Lets the person pick one of the models that Copilot offers under their license. The title says what it is for. */
export async function pickModel(title: string): Promise<vscode.LanguageModelChat | undefined> {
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
  const item = await vscode.window.showQuickPick(items, { title });
  return item?.model;
}

/** How many tokens may go to a model. Copilot counts some models' tokens only roughly, so it stays below their limit. */
export function roomIn(model: vscode.LanguageModelChat, maxTokens: number): number {
  return Math.min(maxTokens, model.maxInputTokens * 0.7);
}

/** Copilot has to answer at some point, even if it still wants to look something up. */
const maxRounds = 10;

/**
 * Sends one prompt to Copilot. The first time, VS Code asks the person whether this extension may do that, and shows
 * them the justification. If Copilot wants to use some of the tools, it gets what they say, and goes on.
 */
export async function askCopilot(
  model: vscode.LanguageModelChat,
  prompt: string,
  justification: string,
  token: vscode.CancellationToken,
  tools: Tool[] = [],
): Promise<string> {
  const { LanguageModelChatMessage, LanguageModelTextPart, LanguageModelToolCallPart, LanguageModelToolResultPart } = vscode;
  const messages = [LanguageModelChatMessage.User(prompt)];
  const options = {
    justification,
    ...(tools.length && { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) }),
  };
  let answer = '';
  try {
    for (let round = 1; round <= maxRounds; round++) {
      const calls: vscode.LanguageModelToolCallPart[] = [];
      // What it says before it looks something up is not part of its answer.
      answer = '';
      for await (const part of (await model.sendRequest(messages, options, token)).stream) {
        if (part instanceof LanguageModelTextPart) {
          answer += part.value;
        } else if (part instanceof LanguageModelToolCallPart) {
          calls.push(part);
        }
      }
      if (calls.length === 0) {
        break;
      }
      const results = calls.map(async ({ callId, name, input }) => {
        const tool = tools.find(tool => tool.name === name);
        const text = tool ? await tool.run((input ?? {}) as Record<string, unknown>) : `There is no tool ${name}.`;
        return new LanguageModelToolResultPart(callId, [new LanguageModelTextPart(text)]);
      });
      messages.push(
        LanguageModelChatMessage.Assistant([...(answer ? [new LanguageModelTextPart(answer)] : []), ...calls]),
        LanguageModelChatMessage.User(await Promise.all(results)),
      );
    }
  } catch (error) {
    throw new Error(explain(error), { cause: error });
  }
  if (!answer.trim()) {
    throw new Error('Copilot sent an empty answer.');
  }
  return answer;
}

function explain(error: unknown): string {
  if (error instanceof vscode.LanguageModelError && error.code === vscode.LanguageModelError.NoPermissions.name) {
    return 'This extension isn’t allowed to use Copilot. Try again, and choose Allow when VS Code asks.';
  }
  // Copilot says itself what is wrong, such as a used-up allowance or too many requests.
  return `Copilot didn’t answer: ${error instanceof Error ? error.message : error}`;
}
