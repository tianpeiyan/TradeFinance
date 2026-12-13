import { e } from './view-components.mjs';

export function tabs(labels) {
  return `<div class="view-tabs" role="tablist">${labels
    .map((label, i) => `<button type="button" role="tab" data-view="${i}" aria-selected="${!i}">${e(label)}</button>`)
    .join('')}</div>`;
}
export const pane = (index, body) => `<div data-pane="${index}"${index ? ' hidden' : ''}>${body}</div>`;

export function showSection(index = history.state?.view ?? '0') {
  const list = document.querySelector('main .view-tabs');
  if (!list) return;
  const buttons = [...list.children];
  const selected = buttons[Number(index)] ?? buttons[0];
  for (const button of buttons) {
    button.setAttribute('aria-selected', String(button === selected));
    button.tabIndex = button === selected ? 0 : -1;
  }
  for (const item of document.querySelectorAll('main [data-pane]'))
    item.hidden = item.dataset.pane !== selected.dataset.view;
}
export function bindSections(root, measure) {
  function choose(button) {
    history.replaceState({ ...history.state, view: button.dataset.view }, '', location.hash);
    showSection();
    measure(root);
  }
  root.addEventListener('click', ({ target }) => {
    const button = target.closest('button[data-view]');
    if (button) choose(button);
  });
  root.addEventListener('keydown', (event) => {
    const list = event.target.closest('.view-tabs');
    if (!list) return;
    const buttons = [...list.children];
    const current = buttons.indexOf(event.target);
    const pos = { ArrowRight: current + 1, ArrowLeft: current - 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (pos === undefined) return;
    event.preventDefault();
    const next = buttons[(pos + buttons.length) % buttons.length];
    choose(next);
    next.focus();
  });
}
