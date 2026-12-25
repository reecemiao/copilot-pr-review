// What the pages in this extension's tabs share. A page has no access to VS Code, Git or GitHub. It only exchanges
// messages with the extension.

declare function acquireVsCodeApi(): { postMessage: (message: unknown) => void };

const extension = acquireVsCodeApi();

export function tellExtension<Message>(message: Message): void {
  extension.postMessage(message);
}

export function onMessage<Message>(listener: (message: Message) => void): void {
  window.addEventListener('message', ({ data }) => listener(data));
}

/** What the extension gave the page to show. */
export function readData<Data>(): Data {
  return JSON.parse(byId('data').textContent!);
}

export function byId<Kind extends HTMLElement>(id: string): Kind {
  return document.getElementById(id) as Kind;
}

/** Makes an element. Strings always become plain text, so nothing from GitHub or Copilot can act as HTML. */
export function element<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  properties: Partial<HTMLElementTagNameMap[Tag]>,
  ...content: (Node | string)[]
): HTMLElementTagNameMap[Tag] {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...content);
  return node;
}

/** Turns the addresses in a text into links. */
export function showLinks(text: string): (Node | string)[] {
  // Every second part is an address. The full stop at the end of a sentence doesn't belong to it.
  return text
    .split(/(https?:\/\/\S*[^\s.])/)
    .map((part, index) => (index % 2 ? element('a', { href: part }, part) : part));
}
