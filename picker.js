// A select-only combobox. Keyboard focus stays on the trigger. Browsing options
// moves the highlight, while the checkmark stays on the committed choice.
export function createPicker(button, choices, initial, onChange) {
  const doc = button.ownerDocument, view = doc.defaultView;
  const root = button.parentElement;
  // The top layer avoids the room's clipping/stacking contexts. Keep the list
  // inside its original tree for theme inheritance and closed shadow roots.
  const list = doc.createElement("div");
  list.id = button.id + "-options";
  list.setAttribute("role", "listbox");
  const label = button.hasAttribute("aria-labelledby") ? "aria-labelledby" : "aria-label";
  list.setAttribute(label, button.getAttribute(label));
  list.popover = "manual";
  root.append(list);
  button.setAttribute("role", "combobox");
  button.setAttribute("aria-haspopup", "listbox");
  button.setAttribute("aria-controls", list.id);
  button.setAttribute("aria-expanded", "false");
  button.innerHTML = '<span></span><svg viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  let value, active, listeners, prefix = "", lastKey = 0;
  const rows = Object.entries(choices).map(([key, item], i) => {
    const row = doc.createElement("div");
    row.id = list.id + "-" + i;
    row.dataset.value = key;
    row.setAttribute("role", "option");
    if (item.disabled) row.setAttribute("aria-disabled", "true");
    row.innerHTML = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="m3 8.2 3.2 3.1L13 4.7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    row.prepend(doc.createTextNode(item.label));
    if (!item.disabled) {
      row.onpointermove = e => { if (e.pointerType !== "touch") highlight(row); };
      row.onclick = () => commit(row);
    }
    list.append(row);
    return row;
  });
  const enabled = rows.filter(row => !row.hasAttribute("aria-disabled"));
  function setValue(next) {
    if (value === next || !Object.hasOwn(choices, next)) return;
    value = next;
    button.firstElementChild.textContent = choices[value].label;
    for (const row of rows) row.setAttribute("aria-selected", String(row.dataset.value === value));
  }
  function highlight(row) {
    if (!row || row === active) return;
    active?.removeAttribute("data-active");
    active = row;
    active.setAttribute("data-active", "");
    button.setAttribute("aria-activedescendant", active.id);
    const top = active.offsetTop, bottom = top + active.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }
  function position() {
    const rect = button.getBoundingClientRect();
    if (!rect.width || rect.bottom <= 0 || rect.top >= view.innerHeight) return close();
    const above = rect.top - 14, below = view.innerHeight - rect.bottom - 14;
    const preferred = root.hasAttribute("data-prefer-below");
    const down = preferred ? below >= list.scrollHeight + 2 || below > above
      : above < list.scrollHeight + 2 && below > above;
    list.toggleAttribute("data-below", down);
    list.style.minWidth = rect.width + "px";
    list.style.maxHeight = Math.max(0, down ? below : above) + "px";
    list.style.left = Math.max(8, Math.min(rect.right - list.offsetWidth, view.innerWidth - list.offsetWidth - 8)) + "px";
    list.style.top = (down ? rect.bottom + 6 : rect.top - 6 - list.offsetHeight) + "px";
  }
  function open() {
    if (listeners || !enabled.length || button.disabled || !button.isConnected) return;
    button.focus({preventScroll:true});
    list.showPopover();
    button.setAttribute("aria-expanded", "true");
    listeners = new AbortController();
    const options = {signal:listeners.signal, capture:true};
    // Outside a closed ShadowRoot the target is always the host. Inspect
    // toolbar interactions inside the root and page interactions outside.
    const tree = root.getRootNode();
    for (const type of ["pointerdown", "focusin"]) {
      tree.addEventListener(type, e => { if (!e.composedPath().includes(root)) close(); }, options);
      if (tree !== doc) doc.addEventListener(type, e => {
        if (!e.composedPath().includes(tree.host)) close();
      }, options);
    }
    view.addEventListener("resize", position, options);
    tree.addEventListener("transitionend", e => {
      if (e.target.contains(root)) position();
    }, options);
    view.addEventListener("scroll", e => {
      if (!e.composedPath().includes(list) && e.target !== tree.host) position();
    }, options);
    view.addEventListener("blur", close, options);
    position();
    if (listeners) highlight(enabled.find(row => row.dataset.value === value) || enabled[0]);
  }
  function close() {
    if (!listeners) return;
    listeners.abort();
    listeners = null;
    if (list.matches(":popover-open")) list.hidePopover();
    button.setAttribute("aria-expanded", "false");
    button.removeAttribute("aria-activedescendant");
    active?.removeAttribute("data-active");
    active = null;
    prefix = "";
  }
  function commit(row) {
    if (!listeners || button.disabled) return;
    close();
    button.focus({preventScroll:true});
    if (value === row.dataset.value) return;
    setValue(row.dataset.value);
    onChange(value);
  }
  list.onmousedown = e => e.preventDefault();
  button.onclick = () => listeners ? close() : open();
  button.onkeydown = e => {
    if (e.ctrlKey || e.metaKey || e.isComposing || button.disabled) return;
    const key = e.key;
    if (key === "Tab") { close(); return; }
    if (key === "Escape" && !listeners) return;
    const typed = key.length === 1 && key !== " " && !e.altKey;
    if (!typed && !["ArrowUp","ArrowDown","Home","End","Enter"," ","Escape"].includes(key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (key === "Escape") return close();
    if (key === " " || key === "Enter") {
      if (!e.repeat) listeners ? commit(active) : open();
      return;
    }
    const wasOpen = !!listeners;
    open();
    if (!listeners) return;
    if (typed) {
      prefix = (e.timeStamp - lastKey < 700 ? prefix : "") + key.toLowerCase();
      lastKey = e.timeStamp;
      highlight(enabled.find(row => row.textContent.toLowerCase().startsWith(prefix)));
    } else if (key === "Home") highlight(enabled[0]);
    else if (key === "End") highlight(enabled.at(-1));
    else if (wasOpen) {
      const next = enabled.indexOf(active) + (key === "ArrowUp" ? -1 : 1);
      highlight(enabled[Math.max(0, Math.min(enabled.length - 1, next))]);
    }
  };
  setValue(initial);
  return {
    close, setValue,
    get isOpen() { return !!listeners; },
    setDisabled(disabled) {
      if (disabled) close();
      if (button.disabled !== disabled) button.disabled = disabled;
    },
  };
}
