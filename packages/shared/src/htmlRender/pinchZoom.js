// A trackpad pinch magnifies the page itself, not the app around it: Chromium and Electron send
// it as a ctrl wheel, Mac Safari as gesture events. Touch pinch stays the browser's own.
let zoom = 1;

export const pageZoom = () => zoom;

function zoomAt(factor, x, y) {
  const body = document.body;
  const scroller = document.scrollingElement || document.documentElement;
  const next = Math.min(5, Math.max(1, zoom * factor));
  if (!body || next === zoom) return;
  const rect = body.getBoundingClientRect();
  const originX = rect.left + scroller.scrollLeft;
  const originY = rect.top + scroller.scrollTop;
  const left = originX + ((scroller.scrollLeft + x - originX) * next) / zoom - x;
  const top = originY + ((scroller.scrollTop + y - originY) * next) / zoom - y;
  zoom = next;
  body.style.transformOrigin = "0 0";
  body.style.transform = next === 1 ? "" : `scale(${next})`;
  scroller.scrollLeft = left;
  scroller.scrollTop = top;
}

export function listenForPinchZoom() {
  window.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey || event.defaultPrevented) return;
      event.preventDefault();
      zoomAt(Math.exp(-event.deltaY / 100), event.clientX, event.clientY);
    },
    { passive: false },
  );
  let gestureScale = 1;
  for (const type of ["gesturestart", "gesturechange"]) {
    window.addEventListener(
      type,
      (event) => {
        if (navigator.maxTouchPoints > 0 || event.defaultPrevented) return;
        event.preventDefault();
        if (event.type === "gesturestart") gestureScale = 1;
        else {
          zoomAt(event.scale / gestureScale, event.clientX, event.clientY);
          gestureScale = event.scale;
        }
      },
      { passive: false },
    );
  }
}
