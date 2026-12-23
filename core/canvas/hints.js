// Hover words for the canvas: the same behaviour, and for the same controls
// the same words, as the app's one hint system (`src/hints.ts`, oj-ui `Hint`).
//
// A control says what it is with `data-hint` (a few words) and, when it has
// one, its shortcut with `data-keys`. Resting the pointer on it for half a
// second, or reaching it with the keyboard, shows both in one bubble; moving
// on to the next control shows its bubble at once. Escape, a press or a scroll
// hides it. The words are also the control's accessible description, so
// nothing lives only in a hover. The bubble never takes the pointer.
"use strict";

(() => {
  const DELAY = 500; // ms of rest before the first bubble
  const WARM = 300; // ms after one hides in which the next shows at once
  let bubble = null;
  let target = null;
  let timer = 0;
  let hiddenAt = -Infinity;
  let keyboard = true;
  let described = 0;

  /** Give a control its hidden description, once, so a screen reader hears the words. */
  function describe(el) {
    if (!el.dataset.hint || el.dataset.hintDescribed === el.dataset.hint + (el.dataset.keys || "")) return;
    let span = el.dataset.hintId && document.getElementById(el.dataset.hintId);
    if (!span) {
      span = document.createElement("span");
      span.id = el.dataset.hintId = `hint-desc-${++described}`;
      span.hidden = true;
      span.className = "hint-desc";
      document.body.append(span);
      const ids = (el.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean);
      el.setAttribute("aria-describedby", [...ids, span.id].join(" "));
    }
    span.textContent = [el.dataset.hint, el.dataset.keys].filter(Boolean).join(" ");
    el.dataset.hintDescribed = el.dataset.hint + (el.dataset.keys || "");
  }

  function show(el) {
    if (!bubble) {
      bubble = document.createElement("div");
      bubble.className = "hint";
      bubble.setAttribute("role", "tooltip");
      // The words are the control's description already.
      bubble.setAttribute("aria-hidden", "true");
      document.body.append(bubble);
    }
    bubble.textContent = el.dataset.hint;
    if (el.dataset.keys) {
      const kbd = document.createElement("kbd");
      kbd.textContent = el.dataset.keys;
      bubble.append(kbd);
    }
    bubble.hidden = false;
    // Under the control, above it when there is no room; never off the window.
    const at = el.getBoundingClientRect();
    const size = bubble.getBoundingClientRect();
    const left = Math.max(8, Math.min(at.left + at.width / 2 - size.width / 2, innerWidth - 8 - size.width));
    let top = at.bottom + 6;
    if (top + size.height > innerHeight - 8) top = Math.max(8, at.top - 6 - size.height);
    bubble.style.left = `${left}px`;
    bubble.style.top = `${top}px`;
  }

  function hide() {
    clearTimeout(timer);
    timer = 0;
    if (bubble && !bubble.hidden) {
      bubble.hidden = true;
      hiddenAt = performance.now();
    }
    target = null;
  }

  function enter(el, now) {
    if (target === el) return;
    clearTimeout(timer);
    target = el;
    if (now || performance.now() - hiddenAt < WARM || (bubble && !bubble.hidden)) return show(el);
    timer = setTimeout(() => target === el && show(el), DELAY);
  }

  function leave(el) {
    if (target !== el) return;
    hide();
  }

  const hinted = (node) => (node instanceof Element ? node.closest("[data-hint]") : null);

  document.addEventListener("pointerover", (event) => {
    if (event.pointerType === "touch") return;
    const el = hinted(event.target);
    if (el && el.dataset.hint) enter(el, false);
  });
  document.addEventListener("pointerout", (event) => {
    const el = hinted(event.target);
    if (el && !el.contains(event.relatedTarget)) leave(el);
  });
  document.addEventListener("pointerdown", () => { keyboard = false; hide(); }, true);
  document.addEventListener("keydown", (event) => {
    keyboard = true;
    if (event.key === "Escape" && target) hide();
  }, true);
  document.addEventListener("focusin", (event) => {
    const el = hinted(event.target);
    if (el && el.dataset.hint && keyboard) enter(el, true);
  });
  document.addEventListener("focusout", (event) => {
    const el = hinted(event.target);
    if (el) leave(el);
  });
  addEventListener("scroll", hide, true);
  addEventListener("wheel", hide, { passive: true });

  // Controls the page makes later (a colour readout, a field) get described too.
  const sweep = (root) => {
    if (root instanceof Element && root.matches("[data-hint]")) describe(root);
    if (root.querySelectorAll) root.querySelectorAll("[data-hint]").forEach(describe);
  };
  new MutationObserver((changes) => {
    for (const change of changes) {
      if (change.type === "attributes") describe(change.target);
      else change.addedNodes.forEach(sweep);
    }
    if (target && !document.contains(target)) hide();
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-hint", "data-keys"] });
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", () => sweep(document));
  else sweep(document);
})();
