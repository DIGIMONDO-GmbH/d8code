function paintsBackground(element) {
  const { backgroundColor, backgroundImage } = getComputedStyle(element);
  return backgroundImage !== "none" || !/^(?:transparent|rgba\(.*, 0\))$/.test(backgroundColor);
}

const theme = document.getElementById("t3-theme");
const base = theme?.nextElementSibling;
if (base instanceof HTMLStyleElement) {
  // A page that paints its own background without T3's styles is a complete document. It fills the
  // viewer and looks as it does when its file is opened. Any other page needs a gutter to read well.
  theme.disabled = true;
  base.disabled = true;
  const standalone = [document.documentElement, document.body].some(paintsBackground);
  theme.disabled = false;
  if (!standalone) {
    base.disabled = false;
    const layout = document.createElement("style");
    layout.textContent = "html{padding:24px;scrollbar-width:thin}";
    // Before the page's own styles, so they still win.
    base.after(layout);
  }
}
