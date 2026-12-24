const vscode = require('vscode');

const model = (id, name) => ({
  id,
  name,
  family: id,
  version: '1',
  maxInputTokens: 100_000,
  maxOutputTokens: 1_000,
  capabilities: {},
});

/** The tests get this object, and change it to choose how the fake behaves. */
const fake = {
  // Like the real one: "Auto" isn't first, and one model is listed again under an internal name.
  models: [model('gpt-large', 'GPT Large'), model('auto', 'Auto'), model('copilot-utility', 'GPT Large')],
  /** Sends the answer piece by piece, or throws. */
  answer: async report => report('Hello.'),
  requests: [],
};

exports.activate = () => {
  vscode.lm.registerLanguageModelChatProvider('copilot', {
    provideLanguageModelChatInformation: () => fake.models,
    provideLanguageModelChatResponse: async ({ id }, messages, _options, progress, token) => {
      const prompt = messages.flatMap(message => message.content.map(part => part.value)).join('');
      fake.requests.push({ model: id, prompt });
      await fake.answer(text => progress.report(new vscode.LanguageModelTextPart(text)), token);
    },
    provideTokenCount: async (_model, text) => Math.ceil(text.length / 4),
  });
  return fake;
};
