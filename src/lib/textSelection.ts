export interface TextSelectionAnchor { containerText: string; start: number; end: number }

/** Capture position as well as text, in the DOM element's actual owning window. */
export function captureTextSelection(element: Element): { text: string; anchor: TextSelectionAnchor } | undefined {
  const selection = element.ownerDocument.getSelection();
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!element.contains(range.startContainer) || !element.contains(range.endContainer)) return;
  const text = range.toString();
  if (!text.trim()) return;
  const prefix = element.ownerDocument.createRange();
  prefix.selectNodeContents(element); prefix.setEnd(range.startContainer, range.startOffset);
  const start = prefix.toString().length;
  const containerText = element.textContent ?? '';
  const end = start + text.length;
  if (containerText.slice(start, end) !== text) return;
  return { text, anchor: { containerText, start, end } };
}
