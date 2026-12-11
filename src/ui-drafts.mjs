function formSignature(form) {
  return JSON.stringify([...form.elements]
    .filter((field) => field.matches('input, select, textarea') && field.type !== 'hidden')
    .map((field) => [field.name, field.value, field.checked, field.disabled, field.validity?.badInput,
      field.files ? [...field.files].map(({ name, size, lastModified }) => [name, size, lastModified]) : null]));
}

export function createEditorDrafts(dialog, getRole) {
  const drafts = new Map();
  let current;

  function remember(save) {
    if (!current) return;
    const { key, form, initial } = current;
    if (save && formSignature(form) !== initial) drafts.set(key, { form, initial });
    else drafts.delete(key);
    current = undefined;
  }

  return {
    open(savePrevious = true) {
      remember(savePrevious);
    },
    restore(trigger) {
      const fresh = dialog.querySelector('form[data-form]');
      if (!fresh) return;
      const { form: type, id } = fresh.dataset;
      const key = JSON.stringify([getRole(), type, id ?? '', fresh.dataset.sourceSale ?? '',
        fresh.dataset.sourcePurchase ?? '', trigger?.id ?? '', trigger?.adjustment ?? '', trigger?.share ?? '']);
      const saved = drafts.get(key);
      if (saved) {
        fresh.replaceWith(saved.form);
        const notice = document.createElement('div');
        notice.className = 'approval-note';
        notice.innerHTML = '<span>已恢复本次会话的编辑，尚未保存。</span> <button class="button quiet" type="button" data-action="discard-editor-draft">放弃未保存编辑</button>';
        notice.setAttribute('role', 'status');
        saved.form.before(notice);
      }
      const form = saved?.form ?? fresh;
      form.noValidate = true;
      current = { key, form, initial: saved?.initial ?? formSignature(form) };
    },
    close(save = true) { remember(save); },
    clear() {
      drafts.clear();
      current = undefined;
    },
  };
}
