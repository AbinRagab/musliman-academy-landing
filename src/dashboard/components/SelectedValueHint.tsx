import { useEffect, useState, type RefObject } from 'react';

// Native selects truncate their value at the end of the select's own direction.
// When the value's script runs the other way (a Latin name in the Arabic RTL
// layout, or an Arabic name in English), the browser drops the *beginning* of
// the value instead. In that case, and only while the value is actually clipped,
// the full value is shown under the field in its own direction, wrapping.
const STRONG_RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;
const STRONG_LTR = /[A-Za-z\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF]/;

function textDirection(text: string): 'ltr' | 'rtl' | null {
  for (const char of text) {
    if (STRONG_RTL.test(char)) return 'rtl';
    if (STRONG_LTR.test(char)) return 'ltr';
  }
  return null;
}

// The text before the first strong left-to-right character (the leading right-to-left run).
function leadingRun(text: string) {
  let end = text.length;
  for (let index = 0; index < text.length; index += 1) {
    if (STRONG_LTR.test(text[index])) { end = index; break; }
  }
  return text.slice(0, end).replace(/[\s(]+$/, '');
}

let canvas: HTMLCanvasElement | null = null;
function textWidth(text: string, font: string) {
  canvas = canvas || document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) return 0;
  context.font = font;
  return context.measureText(text).width;
}

// Room the native indicator takes inside the select (the arrow and its gap).
const INDICATOR_ROOM = 24;

export default function SelectedValueHint({ selectRef, text, id }: { selectRef: RefObject<HTMLSelectElement | null>; text: string; id?: string }) {
  const [visible, setVisible] = useState(false);
  const direction = textDirection(text);

  useEffect(() => {
    const select = selectRef.current;
    if (!select || !text || !direction) { setVisible(false); return undefined; }
    const check = () => {
      const style = window.getComputedStyle(select);
      if (style.direction === direction) { setVisible(false); return; }
      const font = style.font || `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const available = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - INDICATOR_ROOM;
      // An Arabic value in a left-to-right select is clipped from its trailing part
      // first; its beginning is lost only when the leading right-to-left run alone
      // is too wide. A Latin value in a right-to-left select loses its beginning
      // as soon as it is clipped.
      const leading = direction === 'rtl' ? leadingRun(text) : text;
      setVisible(textWidth(leading, font) > available);
    };
    check();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(check) : null;
    observer?.observe(select);
    return () => observer?.disconnect();
  }, [selectRef, text, direction]);

  if (!visible || !direction) return null;
  return <bdi id={id} className="dashboard-selected-value" dir={direction}>{text}</bdi>;
}
