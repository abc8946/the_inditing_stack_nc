export type PanelDensity = "normal" | "compact";

export interface LayoutMetrics {
  viewportHeight: number;
  viewportWidth: number;
  /**
   * Logical layout height before scaling. At least 180; when width scaling is
   * active it expands to viewportHeight / scale so the scaled frame fills the
   * viewport without changing proportions.
   */
  baseHeight: number;
  /**
   * Overall scale. 1 unless the viewport height is below 180 or the viewport
   * width is below WIDTH_BASELINE; the smaller constraint wins.
   */
  scale: number;
  /** Base layout heights before the optional overall scale. */
  editorHeight: number;
  splitterHeight: 8;
  panelHeight: number;
  density: PanelDensity;
  /** Inner padding and group spacing are released. */
  tight: boolean;
  /** False below the 153px absolute floor. */
  supported: boolean;
}

export interface LayoutInput {
  height: number;
  width: number;
  /** Extra editor height relative to the viewport's default two-line editor. */
  splitterExtra?: number;
}

const SPLITTER_HEIGHT = 8;
const MIN_PANEL_HEIGHT = 76;
const MIN_EDITOR_HEIGHT = 96;
const NORMAL_PANEL_EDITOR_HEIGHT = 105;
const MIN_COMPACT_HEIGHT = 180;
const ABSOLUTE_MIN_HEIGHT = 153;
const MIN_SCALE = 0.85;
const COMPACT_DENSITY_PANEL_THRESHOLD = 157;
/** At or above this compact panel height the 200px compact padding fits. */
const COMPACT_LOOSE_PANEL_HEIGHT = 87;

/**
 * Narrow host panels are handled by uniformly scaling the whole UI down rather
 * than introducing horizontal scrolling or a smaller logical layout. 760px is
 * the narrowest logical width at which the 520px candidate pane and the
 * wrapping control pane still fit.
 */
export const WIDTH_BASELINE = 760;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function heightScaleFor(height: number): number {
  return height < MIN_COMPACT_HEIGHT
    ? clamp(height / MIN_COMPACT_HEIGHT, MIN_SCALE, 1)
    : 1;
}

function widthScaleFor(width: number): number {
  if (!Number.isFinite(width) || width <= 0 || width >= WIDTH_BASELINE) {
    return 1;
  }
  return width / WIDTH_BASELINE;
}

function scaleFor(height: number, width = Number.POSITIVE_INFINITY): number {
  return Math.min(heightScaleFor(height), widthScaleFor(width));
}

function baseHeightFor(height: number, width = Number.POSITIVE_INFINITY): number {
  const scale = scaleFor(height, width);
  return Math.max(MIN_COMPACT_HEIGHT, height / scale);
}

function defaultEditorHeight(height: number): number {
  if (height >= 200) {
    return NORMAL_PANEL_EDITOR_HEIGHT;
  }
  if (height <= MIN_COMPACT_HEIGHT) {
    return MIN_EDITOR_HEIGHT;
  }
  const progress = (height - MIN_COMPACT_HEIGHT) / (200 - MIN_COMPACT_HEIGHT);
  return MIN_EDITOR_HEIGHT + progress * (NORMAL_PANEL_EDITOR_HEIGHT - MIN_EDITOR_HEIGHT);
}

/**
 * The two-line editor floor is 96px, but the 105px default at >=200px receives
 * extra padding. The ratio limit is rounded so 270px yields 175/8/87.
 */
function editorBoundsForBaseHeight(baseHeight: number): {
  baseHeight: number;
  defaultEditor: number;
  minEditor: number;
  maxEditor: number;
} {
  const defaultEditor = defaultEditorHeight(baseHeight);
  const ratioEditor = Math.round((baseHeight - SPLITTER_HEIGHT) * (2 / 3));
  const panelFloorEditor = baseHeight - SPLITTER_HEIGHT - MIN_PANEL_HEIGHT;
  const maxEditor = Math.max(
    MIN_EDITOR_HEIGHT,
    Math.min(ratioEditor, panelFloorEditor),
  );
  return {
    baseHeight,
    defaultEditor,
    minEditor: MIN_EDITOR_HEIGHT,
    maxEditor,
  };
}

export function getEditorBounds(height: number, width = Number.POSITIVE_INFINITY): {
  baseHeight: number;
  defaultEditor: number;
  minEditor: number;
  maxEditor: number;
} {
  return editorBoundsForBaseHeight(baseHeightFor(height, width));
}

export function clampSplitterExtra(
  height: number,
  extra: number,
  width = Number.POSITIVE_INFINITY,
): number {
  const bounds = getEditorBounds(height, width);
  return clamp(extra, bounds.minEditor - bounds.defaultEditor, bounds.maxEditor - bounds.defaultEditor);
}

export function computeLayoutMetrics(input: LayoutInput): LayoutMetrics {
  const height = Math.max(0, input.height);
  const width = Math.max(0, input.width);
  const scale = scaleFor(height, width);
  const baseHeight = baseHeightFor(height, width);
  const bounds = editorBoundsForBaseHeight(baseHeight);
  const rawExtra = input.splitterExtra ?? 0;
  const extra = clamp(
    rawExtra,
    bounds.minEditor - bounds.defaultEditor,
    bounds.maxEditor - bounds.defaultEditor,
  );
  const editorHeight = bounds.defaultEditor + extra;
  const panelHeight = baseHeight - SPLITTER_HEIGHT - editorHeight;
  const density: PanelDensity =
    panelHeight >= COMPACT_DENSITY_PANEL_THRESHOLD ? "normal" : "compact";
  const tight =
    baseHeight < 200 || (density === "compact" && panelHeight < COMPACT_LOOSE_PANEL_HEIGHT);

  return {
    viewportHeight: height,
    viewportWidth: width,
    baseHeight,
    scale,
    editorHeight,
    splitterHeight: SPLITTER_HEIGHT,
    panelHeight,
    density,
    tight,
    supported: height >= ABSOLUTE_MIN_HEIGHT,
  };
}

export function applyLayout(root: HTMLElement, metrics: LayoutMetrics): void {
  const frame = root.querySelector<HTMLElement>(".app-frame");
  if (!frame) {
    return;
  }

  root.dataset.density = metrics.density;
  root.dataset.tight = String(metrics.tight);
  root.dataset.supported = String(metrics.supported);
  root.dataset.scaled = String(metrics.scale !== 1);

  frame.dataset.density = metrics.density;
  frame.dataset.tight = String(metrics.tight);
  frame.style.height = `${metrics.baseHeight}px`;
  frame.style.width =
    metrics.scale === 1 ? "100%" : `${metrics.viewportWidth / metrics.scale}px`;
  frame.style.setProperty("--layout-scale", String(metrics.scale));
  frame.style.setProperty("--editor-height", `${metrics.editorHeight}px`);
  frame.style.setProperty("--splitter-height", `${metrics.splitterHeight}px`);
  frame.style.setProperty("--panel-height", `${metrics.panelHeight}px`);

  const splitter = frame.querySelector<HTMLElement>(".splitter");
  if (splitter) {
    splitter.setAttribute("aria-valuenow", String(Math.round(metrics.editorHeight)));
  }
}

export interface DisposableLike {
  dispose(): void;
}

/**
 * Recompute metrics whenever the host resizes. The caller owns the splitter
 * offset; this helper only reads it through the callback.
 */
export function bindLayoutResize(
  root: HTMLElement,
  onChange: (metrics: LayoutMetrics) => void,
  readExtra: () => number = () => 0,
): DisposableLike {
  let disposed = false;
  let frameRequested = false;

  const update = (): void => {
    if (disposed) {
      return;
    }
    onChange(
      computeLayoutMetrics({
        height: root.clientHeight,
        width: root.clientWidth,
        splitterExtra: readExtra(),
      }),
    );
  };

  const schedule = (): void => {
    if (disposed || frameRequested) {
      return;
    }
    frameRequested = true;
    requestAnimationFrame(() => {
      frameRequested = false;
      update();
    });
  };

  const observer =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
  observer?.observe(root);
  update();

  return {
    dispose(): void {
      disposed = true;
      observer?.disconnect();
    },
  };
}
