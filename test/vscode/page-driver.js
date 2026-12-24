// The tests add this to the page of the review tab. It uses the page the way a person does, when fakes.ts asks for it.
const api = acquireVsCodeApi();
globalThis.acquireVsCodeApi = () => api;

addEventListener('message', ({ data: { test, selector, action, text } }) => {
  if (!test) {
    return;
  }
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
  api.postMessage({ test, texts: visible.map(element => element.value ?? element.innerText) });
});
