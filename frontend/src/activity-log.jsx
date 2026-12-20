import { useEffect, useState } from 'react';
import { followLink } from './api.js';
import { Icon } from './icons.jsx';

export function pluralSteps(count) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} этап`;
  if (mod10 >= 2 && mod10 <= 4 && !(mod100 >= 12 && mod100 <= 14)) return `${count} этапа`;
  return `${count} этапов`;
}

export function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.round((ms ?? 0) / 1000));
  if (totalSeconds < 60) return `${totalSeconds} с`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes} м ${String(seconds).padStart(2, '0')} с`;
}

export function upsertStep(steps, nextStep) {
  if (!nextStep?.id) return steps;
  const index = steps.findIndex((item) => item.id === nextStep.id);
  if (index === -1) return [...steps, nextStep];
  const copy = steps.slice();
  copy[index] = nextStep;
  return copy;
}

function formatLineRange(start, end) {
  return start === end ? String(start) : `${start}–${end}`;
}

function fileBasename(path) {
  const slash = path.lastIndexOf('/');
  return slash >= 0 ? path.slice(slash + 1) : path;
}

function summaryLine(trace, steps) {
  const duration = formatDuration(trace?.duration_ms ?? 0);
  const status = trace?.status;
  if (status === 'no_matches') return `Поиск завершён за ${duration} · совпадений нет`;
  if (status === 'unverified') return `Завершено за ${duration} · источники не подтверждены`;
  if (status === 'model_unavailable' || status === 'error') return `Остановлено за ${duration} · ошибка модели`;
  const count = steps.length;
  return count > 0 ? `Готово за ${duration} · ${pluralSteps(count)}` : `Готово за ${duration}`;
}

function StepMarker({ status }) {
  if (status === 'done') return <Icon name="check" className="activity-step-icon is-done" strokeWidth={1.6} />;
  if (status === 'error') return <Icon name="close" className="activity-step-icon is-error" strokeWidth={1.6} />;
  if (status === 'running') return <span className="activity-step-dot is-running" aria-hidden="true" />;
  return <Icon name="minus" className="activity-step-icon is-skipped" strokeWidth={1.6} />;
}

export function ActivityStepsList({ steps, running = false, openSource = null, focusable = true }) {
  return (
    <ol className="activity-steps" role="list">
      {steps.map((step) => {
        const stepRunning = running && step.status === 'running';
        return (
          <li key={step.id} className={`activity-step is-${step.status}`}>
            <span className="activity-step-marker"><StepMarker status={step.status} /></span>
            <div className="activity-step-body">
              <div className="activity-step-line">
                <span className={`activity-step-label${stepRunning ? ' is-running' : ''}`}>{step.label}</span>
                {step.detail && <span className="activity-step-detail">{step.detail}</span>}
              </div>
              {step.items?.length > 0 && (
                <ul className="activity-items" role="list" aria-label="Фрагменты контекста">
                  {step.items.map((item, idx) => {
                    const range = formatLineRange(item.start_line, item.end_line);
                    const label = `${fileBasename(item.path)}:${range}`;
                    return (
                      <li key={`${item.path}:${range}:${idx}`} className="activity-item">
                        {item.file_url && openSource ? (
                          <a className="activity-item-link" href={item.file_url} title={`${item.path} (строки ${range})`}
                            tabIndex={focusable ? undefined : -1}
                            onClick={(event) => followLink(event, openSource)}>
                            <code>{label}</code>
                          </a>
                        ) : (
                          <code className="activity-item-static" title={`${item.path} (строки ${range})`}>{label}</code>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function ActivityLog({
  trace = null,
  steps: liveSteps = null,
  running = false,
  startedAt = null,
  expanded: controlledExpanded,
  defaultExpanded = false,
  onToggle = null,
  openSource = null,
}) {
  const steps = liveSteps ?? trace?.steps ?? [];
  const [internalExpanded, setInternalExpanded] = useState(defaultExpanded);
  const [elapsedMs, setElapsedMs] = useState(() => (running && startedAt ? Math.max(0, Date.now() - startedAt) : (trace?.duration_ms ?? 0)));

  const isControlled = typeof controlledExpanded === 'boolean';
  const expanded = isControlled ? controlledExpanded : internalExpanded;

  useEffect(() => {
    if (!running || !startedAt) return undefined;
    setElapsedMs(Math.max(0, Date.now() - startedAt));
    const timer = setInterval(() => {
      setElapsedMs(Math.max(0, Date.now() - startedAt));
    }, 1000);
    return () => clearInterval(timer);
  }, [running, startedAt]);

  if (!running && steps.length === 0) return null;

  const activeStep = running
    ? (steps.find((item) => item.status === 'running') ?? steps[steps.length - 1] ?? { id: 'init', label: 'Поиск по коду', status: 'running' })
    : null;

  const headerText = running ? activeStep.label : summaryLine(trace, steps);
  const toggle = () => {
    const next = !expanded;
    if (!isControlled) setInternalExpanded(next);
    onToggle?.(next);
  };

  return (
    <div className={`activity-log${running ? ' is-running' : ''}${expanded ? ' is-open' : ''}`} data-status={trace?.status ?? (running ? 'running' : undefined)}>
      <button type="button" className="activity-toggle" aria-expanded={expanded} onClick={toggle}>
        <span className="activity-summary">
          <span key={running ? activeStep.label : 'summary'} className={`activity-label${running ? ' is-running' : ''}`}>
            {headerText}
          </span>
          {running && <span className="activity-timer" aria-live="off">{formatDuration(elapsedMs)}</span>}
        </span>
        <Icon name="chevron" className="activity-chevron" strokeWidth={1.5} />
      </button>
      <div className="activity-collapse" aria-hidden={!expanded}>
        <div className="activity-collapse-inner">
          <ActivityStepsList steps={steps} running={running} openSource={openSource} focusable={expanded} />
        </div>
      </div>
    </div>
  );
}
