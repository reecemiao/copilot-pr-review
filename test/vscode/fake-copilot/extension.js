const vscode = require('vscode');

const model = (id, name) => ({
  id,
  name,
  family: id,
  version: '1',
  maxInputTokens: 100_000,
  maxOutputTokens: 1_000,
  capabilities: { toolCalling: true },
});

/** The tests get this object, and change it to choose how the fake behaves. */
const fake = {
  // Like the real one: "Auto" isn't first, and one model is listed again under an internal name.
  models: [model('gpt-large', 'GPT Large'), model('auto', 'Auto'), model('copilot-utility', 'GPT Large')],
  /** Sends the answer piece by piece, or throws. */
  answer: async report => report('Hello.'),
  lookUps: [],
  requests: [],
};

exports.activate = () => {
  vscode.lm.registerLanguageModelChatProvider('copilot', {
    provideLanguageModelChatInformation: () => fake.models,
    provideLanguageModelChatResponse: async ({ id }, messages, options, progress, token) => {
      const parts = messages.flatMap(({ content }) => content);
      const textOf = parts => parts.filter(part => part instanceof vscode.LanguageModelTextPart).map(({ value }) => value).join('');
      const results = parts.filter(part => part instanceof vscode.LanguageModelToolResultPart).map(({ content }) => textOf(content));
      const tools = (options.tools ?? []).map(({ name }) => name);
      fake.requests.push({ model: id, prompt: textOf(parts), tools, results });
      const calls = fake.lookUps.shift();
      if (!calls) {
        await fake.answer(text => progress.report(new vscode.LanguageModelTextPart(text)), token);
        return;
      }
      progress.report(new vscode.LanguageModelTextPart('Let me check `{ rows }` first.'));
      for (const [index, [name, input]] of calls.entries()) {
        progress.report(new vscode.LanguageModelToolCallPart(`call-${fake.requests.length}-${index}`, name, input));
      }
    },
    provideTokenCount: async (_model, text) => Math.ceil(text.length / 4),
  });
  return fake;
};
