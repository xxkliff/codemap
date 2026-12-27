export function mountPanelResize(handle) {
  const workspace = handle.closest('.workspace');
  const graphCanvas = workspace.querySelector('.graph-canvas');
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const storageKey = 'codemap.panel-width';
  let preferredWidth;
  let width;
  let minimum;
  let maximum;
  let drag;

  try {
    const storedWidth = Number(localStorage.getItem(storageKey));
    if (Number.isFinite(storedWidth) && storedWidth > 0) preferredWidth = storedWidth;
  } catch {
    // The panel can still be resized when storage is unavailable.
  }

  function setWidth(value) {
    width = Math.min(maximum, Math.max(minimum, Math.round(value)));
    workspace.style.setProperty('--question-width', `${width}px`);
    handle.setAttribute('aria-valuenow', width);
    handle.setAttribute('aria-valuetext', `${width} пикс.`);
  }

  function fitWidth() {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    minimum = Math.round(19 * rem);
    maximum = Math.max(minimum, Math.floor(Math.min(38 * rem, innerWidth * .45)));
    handle.setAttribute('aria-valuemin', minimum);
    handle.setAttribute('aria-valuemax', maximum);
    setWidth(preferredWidth ?? 24 * rem);
  }

  function saveWidth() {
    preferredWidth = width;
    try {
      localStorage.setItem(storageKey, width);
    } catch {
      // Keep the current width for this page.
    }
  }

  function finishDrag() {
    drag = undefined;
    delete handle.dataset.resizing;
    workspace.style.removeProperty('--graph-drag-width');
    workspace.style.removeProperty('--graph-drag-height');
  }

  handle.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 64 : 16;
    const widths = { ArrowLeft: width + step, ArrowRight: width - step, Home: minimum, End: maximum };
    if (!Object.hasOwn(widths, event.key)) return;
    event.preventDefault();
    setWidth(widths[event.key]);
    saveWidth();
  }, options);

  handle.addEventListener('pointerdown', (event) => {
    if (drag || event.button !== 0) return;
    event.preventDefault();
    handle.focus({ preventScroll: true });
    drag = { id: event.pointerId, x: event.clientX, width };
    // Keep the renderer the same size while the surrounding frame changes width.
    const { width: graphWidth, height: graphHeight } = graphCanvas?.getBoundingClientRect() ?? {};
    if (graphWidth && graphHeight) {
      workspace.style.setProperty('--graph-drag-width', `${graphWidth}px`);
      workspace.style.setProperty('--graph-drag-height', `${graphHeight}px`);
    }
    handle.setPointerCapture(drag.id);
    handle.dataset.resizing = '';
  }, options);

  handle.addEventListener('pointermove', (event) => {
    if (event.pointerId === drag?.id) setWidth(drag.width + drag.x - event.clientX);
  }, options);

  handle.addEventListener('pointerup', (event) => {
    if (event.pointerId !== drag?.id) return;
    finishDrag();
    saveWidth();
  }, options);

  handle.addEventListener('lostpointercapture', (event) => {
    if (event.pointerId !== drag?.id) return;
    finishDrag();
    fitWidth();
  }, options);

  window.addEventListener('resize', fitWidth, options);
  fitWidth();
  return () => { finishDrag(); listeners.abort(); };
}
