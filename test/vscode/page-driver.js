// The tests add this to the pages in the extension's tabs, and to the docs website. It uses a page the way a person does,
// when fakes.ts asks for it.
const api = globalThis.acquireVsCodeApi?.() ?? { postMessage: message => parent.postMessage(message, '*') };
globalThis.acquireVsCodeApi = () => api;
const loaded = new Promise(resolve => addEventListener('load', resolve));

addEventListener('message', async ({ data: { test, selector, action, text } }) => {
  if (!test) {
    return;
  }
  // Before that, the page's own script hasn't filled it yet.
  await loaded;
  const elements = [...document.querySelectorAll(selector)];
  if (action === 'click') {
    elements[0].click();
  }
  if (action === 'type') {
    elements[0].value = text;
    elements[0].dispatchEvent(new Event('input'));
  }
  // What a person sees: nothing of what is hidden.
  const visible = elements.filter(element => element.checkVisibility());
  const textOf = element => (element.matches('input, textarea') ? element.value : element.innerText);
  api.postMessage({ test, texts: visible.map(textOf) });
});
