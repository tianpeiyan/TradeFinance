function formSignature(form) {
  return JSON.stringify([...form.elements]
    .filter((field) => field.matches('input, select, textarea') && field.type !== 'hidden')
    .map((field) => [field.name, field.value, field.checked, field.matches(':disabled'), field.validity?.badInput, field.dataset.draftReselect,
      field.files ? [...field.files].map(({ name, size, lastModified }) => [name, size, lastModified]) : null]));
}

// Repeatable rows own their values. Prior labels and limits are only used to
// signal changes. Options, permissions and version tokens always come from the new form.
function draftControls(scope) {
  return [...scope.querySelectorAll('input, select, textarea')].filter((field) =>
    field.closest('form, [data-draft-row]') === scope &&
    (field.type !== 'hidden' || ['submissionId', 'operationId'].includes(field.name)));
}

function fieldKey(field) {
  if (field.type === 'checkbox') return field.name + '/' + field.value;
  return field.name || field.dataset.draftField || field.dataset.fundingField || field.dataset.allocation;
}

export function readDraftFields(scope) {
  const fields = new Map();
  for (const field of draftControls(scope)) {
    const key = fieldKey(field);
    if (key) fields.set(key, {
      // FileList is live. Resetting a form for a different order empties it.
      value: field.value, checked: field.checked, files: field.files && [...field.files], max: field.max,
      label: field.selectedOptions?.[0]?.textContent, reselect: field.hasAttribute('data-draft-reselect'),
    });
  }
  return fields;
}

function restoreDraft(form, saved, options) {
  const changes = new Set();
  const warn = (message) => changes.add(message);
  function fill(scope, values, onField) {
    for (const field of draftControls(scope)) {
      const entry = values.get(fieldKey(field));
      if (!entry) continue;
      // A previous duplicate-payment acknowledgment is no longer valid. Keep
      // just its explanation for the next fresh review of matching payments.
      if (field.name === 'distinctReason') field.value = entry.value;
      if (field.disabled || field.readOnly) continue;
      if (field.type === 'file') {
        const transfer = new DataTransfer();
        for (const file of entry.files) transfer.items.add(file);
        field.files = transfer.files;
      } else if (field.type === 'checkbox') field.checked = entry.checked;
      else if (field.matches('select')) {
        field.value = entry.value;
        const selected = field.selectedOptions[0];
        if (entry.reselect || !selected || selected.disabled) {
          field.selectedIndex = -1;
          field.dataset.draftReselect = '';
          const name = field.labels[0]?.querySelector('.field-name')?.textContent ?? '关联';
          warn(name + '原选择已失效，请重新选择。');
        } else if (entry.value && selected.textContent !== entry.label) {
          warn('所选资料或余额已有变化，请核对最新信息和金额。');
        }
        if (field.hasAttribute('data-currency')) {
          const rate = form.elements.rate;
          rate.readOnly = field.value === 'CNY';
          if (rate.readOnly) rate.value = '1';
        }
      } else {
        field.value = entry.value;
        if (entry.max !== field.max) warn('可用余额已有变化，请核对金额。');
      }
      onField?.(field);
    }
  }
  fill(form, saved.fields, options.onDraftField);
  options.restoreDraft?.(form, saved.extra, fill, warn);
  form.querySelectorAll('details').forEach((item, index) => {
    if (saved.expanded[index]) item.open = true;
  });
  if (changes.size) {
    const notice = document.createElement('div');
    notice.className = 'approval-note';
    notice.dataset.editorDraft = '';
    notice.setAttribute('role', 'status');
    notice.textContent = [...changes].join('');
    form.before(notice);
  }
  const actions = form.querySelector('.dialog-actions') ?? form;
  actions.insertAdjacentHTML('afterbegin',
    '<button class="button quiet" type="button" data-action="discard-editor-draft">放弃未保存编辑</button>');
}

export function createEditorDrafts(dialog, getRole) {
  const drafts = new Map();
  const lastSelections = new Map();
  let current;

  function remember(save) {
    if (!current) return;
    const { key, form, initial, options, base, selection } = current;
    if (save && formSignature(form) !== initial) {
      drafts.set(key, {
        fields: readDraftFields(form), extra: options.captureDraft?.(form),
        expanded: [...form.querySelectorAll('details')].map((item) => item.open),
      });
      if (selection) lastSelections.set(base, selection);
    } else {
      drafts.delete(key);
      if (lastSelections.get(base) === selection) lastSelections.delete(base);
    }
    current = undefined;
  }

  return {
    open(savePrevious = true) {
      remember(savePrevious);
    },
    restore(trigger, options = {}) {
      const form = dialog.querySelector('form[data-form]');
      if (!form) return;
      const { form: type, id, sourceSale, sourcePurchase } = form.dataset;
      const base = JSON.stringify([getRole(), type, id ?? '', sourceSale ?? '', sourcePurchase ?? '',
        trigger?.id ?? '', trigger?.line ?? '', trigger?.adjustment ?? '', trigger?.share ?? '']);
      form.noValidate = true;
      if (options.transient) return;
      // A switchable owner (e.g. the order of a new receivable) has one
      // independent edit per identity, all cleared on role/data replacement.
      const selector = options.draftSelector?.(form);
      function activate() {
        const selection = selector?.value;
        const key = options.draftScope ? JSON.stringify([base, options.draftScope(form)]) : base;
        const saved = drafts.get(key);
        current = { key, form, initial: formSignature(form), options, base, selection };
        if (saved) restoreDraft(form, saved, options);
      }
      if (selector) {
        const previous = lastSelections.get(base);
        if (previous && [...selector.options].some((option) => option.value === previous)) {
          selector.value = previous;
          options.initialize(form);
        }
        selector.addEventListener('change', () => {
          const next = selector.value;
          if (next === current.selection) return;
          selector.value = current.selection;
          remember(true);
          form.reset();
          dialog.querySelector('[data-editor-draft]')?.remove();
          form.querySelector('[data-action="discard-editor-draft"]')?.remove();
          form.querySelector('#dialog-field-error')?.remove();
          form.querySelector('[aria-invalid]')?.removeAttribute('aria-invalid');
          form.querySelector('.form-error').hidden = true;
          selector.value = next;
          options.initialize(form);
          activate();
        });
      }
      activate();
    },
    close(save = true) { remember(save); },
    clear() {
      drafts.clear();
      lastSelections.clear();
      current = undefined;
    },
  };
}
