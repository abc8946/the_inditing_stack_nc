export interface TextSelection {
  start: number;
  end: number;
  /** True when the selection's focus is at the start (backwards selection). */
  focusAtStart: boolean;
}

interface DomPoint {
  node: Node;
  offset: number;
}

interface SegmentPoint {
  element: HTMLElement;
  start: number;
  end: number;
  text: string;
}

function segmentsIn(root: HTMLElement): SegmentPoint[] {
  const result: SegmentPoint[] = [];
  const elements = root.querySelectorAll<HTMLElement>("[data-start][data-end]");
  for (const element of elements) {
    const start = Number(element.dataset.start);
    const end = Number(element.dataset.end);
    const text = element.textContent ?? "";
    if (Number.isFinite(start) && Number.isFinite(end)) {
      result.push({ element, start, end, text });
    }
  }
  result.sort((left, right) => left.start - right.start || left.end - right.end);
  return result;
}

export function readPlainText(root: HTMLElement): string {
  return root.textContent ?? "";
}

/**
 * Convert a DOM boundary point inside the editor into a UTF-16 offset in the
 * plain frame text. The Range-based method also handles boundaries on the
 * contenteditable root itself, which is what browsers produce for an empty
 * editor or for Ctrl+A.
 */
export function textOffsetFromDomPoint(
  root: HTMLElement,
  node: Node,
  offset: number,
): number | null {
  if (node !== root && !root.contains(node)) {
    return null;
  }
  const document = root.ownerDocument;
  const range = document.createRange();
  range.selectNodeContents(root);
  try {
    range.setEnd(node, offset);
  } catch {
    return null;
  }
  return range.toString().length;
}

export function domSelectionToOffsets(root: HTMLElement): TextSelection | null {
  const selection = root.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0) {
    return null;
  }

  const anchorNode = selection.anchorNode;
  const focusNode = selection.focusNode;
  if (!anchorNode || !focusNode) {
    return null;
  }
  if (anchorNode !== root && !root.contains(anchorNode)) {
    return null;
  }
  if (focusNode !== root && !root.contains(focusNode)) {
    return null;
  }

  const anchor = textOffsetFromDomPoint(root, anchorNode, selection.anchorOffset);
  const focus = textOffsetFromDomPoint(root, focusNode, selection.focusOffset);
  if (anchor === null || focus === null) {
    return null;
  }

  return {
    start: Math.min(anchor, focus),
    end: Math.max(anchor, focus),
    focusAtStart: focus < anchor,
  };
}

function textNodeOf(element: HTMLElement): Text | null {
  const child = element.firstChild;
  if (child && child.nodeType === Node.TEXT_NODE) {
    return child as Text;
  }
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  return walker.nextNode() as Text | null;
}

function offsetToDomPoint(
  root: HTMLElement,
  offset: number,
  totalLength: number,
): DomPoint {
  if (totalLength === 0) {
    return { node: root, offset: 0 };
  }

  const clamped = Math.max(0, Math.min(totalLength, offset));
  const segments = segmentsIn(root);
  let lastPoint: DomPoint | null = null;

  for (const segment of segments) {
    const textNode = textNodeOf(segment.element);
    if (!textNode) {
      continue;
    }
    if (clamped >= segment.start && clamped <= segment.end) {
      const local = Math.max(0, Math.min(textNode.length, clamped - segment.start));
      return { node: textNode, offset: local };
    }
    lastPoint = { node: textNode, offset: textNode.length };
  }

  return lastPoint ?? { node: root, offset: 0 };
}

export function offsetsToDomRange(
  root: HTMLElement,
  start: number,
  end: number,
): Range | null {
  const total = readPlainText(root).length;
  const left = Math.max(0, Math.min(total, Math.min(start, end)));
  const right = Math.max(0, Math.min(total, Math.max(start, end)));
  const startPoint = offsetToDomPoint(root, left, total);
  const endPoint = offsetToDomPoint(root, right, total);
  const range = root.ownerDocument.createRange();
  try {
    range.setStart(startPoint.node, startPoint.offset);
    range.setEnd(endPoint.node, endPoint.offset);
    return range;
  } catch {
    return null;
  }
}

export function setDomSelection(
  root: HTMLElement,
  start: number,
  end: number,
  focusAtStart = false,
): boolean {
  const total = readPlainText(root).length;
  const left = Math.max(0, Math.min(total, Math.min(start, end)));
  const right = Math.max(0, Math.min(total, Math.max(start, end)));
  const startPoint = offsetToDomPoint(root, left, total);
  const endPoint = offsetToDomPoint(root, right, total);
  const selection = root.ownerDocument.getSelection();
  if (!selection) {
    return false;
  }

  const anchor = focusAtStart ? endPoint : startPoint;
  const focus = focusAtStart ? startPoint : endPoint;
  try {
    selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
    return true;
  } catch {
    return false;
  }
}
