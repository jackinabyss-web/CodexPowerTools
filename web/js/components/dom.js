// Minimal DOM helpers. All text is rendered via textContent / text nodes
// (never innerHTML) so project/model names are treated as plain text.

export function h(tag, props, ...children){
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = String(v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'on' && typeof v === 'object') {
        for (const [ev, fn] of Object.entries(v)) if (typeof fn === 'function') el.addEventListener(ev, fn);
      } else if (k === 'htmlFor') el.htmlFor = v;
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else if (k === 'disabled') el.disabled = !!v;
      else if (k === 'hidden') el.hidden = !!v;
      else if (k === 'title') el.title = v;
      else if (k === 'type') el.type = v;
      else if (k === 'id') el.id = v;
      else if (k === 'tabindex') el.setAttribute('tabindex', String(v));
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    }
  }
  appendChildren(el, children);
  return el;
}

export function appendChildren(el, children){
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) appendChildren(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

export function clear(el){
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function setText(el, text){ el.textContent = text; }

export function badge(text, cls){
  return h('span', {class: `pt-badge${cls ? ' ' + cls : ''}`, text});
}

// Guard clickable elements that also allow text selection (cards, ranking names)
// so dragging/double-clicking to copy does not accidentally trigger navigation/filter.
export function hasSelectionWithin(el){
  if (typeof window === 'undefined' || !el || !window.getSelection) return false;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.toString().trim()) return false;
  return (sel.anchorNode && el.contains(sel.anchorNode)) || (sel.focusNode && el.contains(sel.focusNode));
}