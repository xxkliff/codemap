// Pure formatting helpers for real LLM provider metadata returned by GET/PUT /llm.

function formatSegment(segment) {
  return segment
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => {
      if (/^deepseek$/i.test(part)) return 'DeepSeek';
      if (/^openai$/i.test(part)) return 'OpenAI';
      if (/^gpt$/i.test(part)) return 'GPT';
      if (/^llm$/i.test(part)) return 'LLM';
      const numMatch = part.match(/^([a-z]+)(\d+(?:\.\d+)*)$/i);
      if (numMatch) {
        const word = numMatch[1];
        return `${word.charAt(0).toUpperCase()}${word.slice(1)} ${numMatch[2]}`;
      }
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');
}

export function formatModelName(modelId) {
  const raw = String(modelId ?? '').trim();
  if (!raw) return { name: 'Модель', tag: '', full: 'Модель' };
  const [base, tagRaw = ''] = raw.split(':', 2);
  const name = formatSegment(base);
  const tag = tagRaw && tagRaw.toLowerCase() !== 'latest'
    ? tagRaw.replace(/(\d)([a-z])$/i, (_, d, u) => `${d}${u.toUpperCase()}`).toUpperCase()
    : '';
  return { name, tag, full: tag ? `${name} · ${tag}` : name };
}

export function shortUnavailableReason(provider) {
  if (!provider || provider.ready) return '';
  const detail = String(provider.detail ?? '').trim();
  if (provider.id === 'cloud' && /ключ|api/i.test(detail)) return 'Не настроен API-ключ';
  if (provider.id === 'local' && /ollama не отвечает/i.test(detail)) return 'Ollama не запущена';
  if (provider.id === 'local' && /не установлена/i.test(detail)) return 'Модель не установлена';
  return detail || 'Модель недоступна';
}
