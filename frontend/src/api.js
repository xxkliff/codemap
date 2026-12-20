export function withQuery(url, params) {
  const target = new URL(url, window.location.href);
  for (const [key, value] of Object.entries(params)) {
    if (value != null) target.searchParams.set(key, value);
  }
  return target;
}

export async function requestJson(url, { method = 'GET', body, signal } = {}) {
  const response = await fetch(url, {
    method, signal, cache: 'no-store',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof data?.detail === 'string' ? data.detail : 'Не удалось выполнить запрос.');
  return { data, location: response.headers.get('Location') };
}

export async function streamAnswer(url, body, setStage, signal, onEvent) {
  const response = await fetch(url, {
    method: 'POST', signal, cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
  });
  if (!response.ok || !response.body) throw new Error('Не удалось получить ответ. Повторите запрос.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop();
      for (const frame of frames) {
        const lines = frame.split(/\r?\n/);
        const name = lines.find((item) => item.startsWith('event: '));
        const dataLines = lines.filter((item) => item.startsWith('data: ')).map((item) => item.slice(6));
        if (!name || !dataLines.length) continue;
        const data = JSON.parse(dataLines.join('\n'));
        if (name === 'event: done') return data;
        if (name === 'event: error') {
          const error = new Error(data.message || 'Не удалось получить ответ.');
          if (data.code) error.code = data.code;
          if (data.trace) error.trace = data.trace;
          throw error;
        }
        if (name === 'event: stage') {
          setStage?.(data.stage);
          onEvent?.({ type: 'stage', stage: data.stage });
        }
        if (name === 'event: step' && data.step) {
          onEvent?.({ type: 'step', step: data.step });
        }
      }
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  throw new Error('Связь с сервером прервалась. Проверьте историю перед повторной отправкой.');
}

export function followLink(event, navigate) {
  if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(event.currentTarget.href, event.currentTarget);
}

export function tabArrow(event, names, current, select) {
  const change = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  if (!change && !['Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const target = event.key === 'Home' ? 0 : event.key === 'End' ? names.length - 1
    : (names.indexOf(current) + change + names.length) % names.length;
  select(names[target]);
  event.currentTarget.querySelectorAll('[role=tab]')[target]?.focus();
}
