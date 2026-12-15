// A suggested question goes to the assistant panel: the panel opens and the text waits in the field.
export const ASK_EVENT = 'codemap:ask';

export function askAssistant(text) {
  window.dispatchEvent(new CustomEvent(ASK_EVENT, { detail: text }));
}
