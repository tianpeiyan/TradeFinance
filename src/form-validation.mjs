const fieldErrorId = 'dialog-field-error';

function fieldName(field) {
  const label = field.labels?.[0];
  return field.getAttribute('aria-label') ?? (label?.querySelector('.field-name') ?? label)?.textContent.trim();
}

function validationMessage(field) {
  if (!field.willValidate) return '';
  if (field.hasAttribute('data-draft-reselect')) {
    return '原关联已失效，请重新选择' + (fieldName(field) || '此项') + '。';
  }
  const validity = field.validity;
  const missing = validity.valueMissing || (field.required && !field.value.trim());
  if (!missing && validity.valid) return '';

  const name = fieldName(field) || '此项';
  if (validity.badInput) return '请按正确格式填写' + name + '。';
  if (missing) {
    const verb = field.type === 'checkbox' ? '勾选' : field.tagName === 'SELECT' ? '选择' : '填写';
    return '请' + verb + name + '。';
  }
  if (validity.rangeUnderflow) return name + '至少为 ' + field.min + '。';
  if (validity.rangeOverflow) return name + '最多为 ' + field.max + '。';
  if (validity.stepMismatch) {
    const fraction = field.step.match(/^0\.(0*)1$/);
    return fraction ? name + '最多保留 ' + (fraction[1].length + 1) + ' 位小数。' :
      '请按 ' + (field.step || '1') + ' 的步长填写' + name + '。';
  }
  if (validity.tooLong) return name + '最多填写 ' + field.maxLength + ' 个字符。';
  if (validity.tooShort) return name + '至少填写 ' + field.minLength + ' 个字符。';
  return '请核对' + name + '的格式。';
}

function clearFieldError(field) {
  field.form.querySelector('#' + fieldErrorId)?.remove();
  field.removeAttribute('aria-invalid');
  const descriptions = (field.getAttribute('aria-describedby') ?? '').split(/\s+/)
    .filter((id) => id && id !== fieldErrorId);
  if (descriptions.length) field.setAttribute('aria-describedby', descriptions.join(' '));
  else field.removeAttribute('aria-describedby');
  const summary = field.form.querySelector('.form-error[data-field-summary]');
  if (summary) {
    summary.hidden = true;
    delete summary.dataset.fieldSummary;
  }
}

export function showFieldError(field, message, { inlineOnly = false } = {}) {
  const previous = field.form.querySelector('[aria-invalid="true"]');
  if (previous) clearFieldError(previous);

  const error = document.createElement('span');
  error.id = fieldErrorId;
  error.className = 'field-error';
  error.textContent = message;
  const summary = field.form.querySelector('.form-error');
  if (summary && !inlineOnly) {
    summary.textContent = message;
    summary.hidden = false;
    summary.dataset.fieldSummary = '';
  } else error.setAttribute('role', 'alert');
  const anchor = field.type === 'checkbox' ? (field.closest('label') ?? field) : field;
  // Keep an implicit label's name stable when the inline error is added inside it.
  if (anchor === field && field.closest('label') && !field.hasAttribute('aria-labelledby') && !field.hasAttribute('aria-label')) {
    field.setAttribute('aria-label', fieldName(field));
  }
  anchor.after(error);
  field.setAttribute('aria-invalid', 'true');
  const description = field.getAttribute('aria-describedby');
  field.setAttribute('aria-describedby', description ? description + ' ' + fieldErrorId : fieldErrorId);
  for (let parent=field.closest('details'); parent; parent=parent.parentElement?.closest('details')) parent.open=true;
  field.focus();
}

export function validateForm(form) {
  const previous = form.querySelector('[aria-invalid="true"]');
  if (previous) clearFieldError(previous);
  for (const field of form.elements) {
    const message = validationMessage(field);
    if (message) {
      showFieldError(field, message);
      return false;
    }
  }
  return true;
}

export function refreshFieldError(field) {
  if (field.matches('[aria-invalid="true"]') && !validationMessage(field)) clearFieldError(field);
}

export function setFieldRequired(field, required) {
  field.required = required;
  field.labels[0].querySelector('.required-marker').hidden = !required;
  if (!required) refreshFieldError(field);
}
