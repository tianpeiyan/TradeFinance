const fieldErrorId = 'dialog-field-error';

function fieldName(field) {
  const label = field.labels?.[0];
  return field.getAttribute('aria-label') ?? (label?.querySelector('.field-name') ?? label)?.textContent.trim();
}

function validationMessage(field) {
  if (!field.willValidate) return '';
  const missing = field.validity.valueMissing || (field.required && !field.value.trim());
  if (!missing && field.validity.valid) return '';

  const name = fieldName(field);
  if (!name) return field.validationMessage;
  if (missing && !field.validity.badInput) {
    const verb = field.type === 'checkbox' ? '勾选' : field.tagName === 'SELECT' ? '选择' : '填写';
    return '请' + verb + name + '。';
  }
  return name + '　' + field.validationMessage;
}

function clearFieldError(field) {
  field.form.querySelector('#' + fieldErrorId)?.remove();
  field.removeAttribute('aria-invalid');
  const descriptions = (field.getAttribute('aria-describedby') ?? '').split(/\s+/)
    .filter((id) => id && id !== fieldErrorId);
  if (descriptions.length) field.setAttribute('aria-describedby', descriptions.join(' '));
  else field.removeAttribute('aria-describedby');
}

export function showFieldError(field, message) {
  const previous = field.form.querySelector('[aria-invalid="true"]');
  if (previous) clearFieldError(previous);

  const error = document.createElement('span');
  error.id = fieldErrorId;
  error.className = 'field-error';
  error.textContent = message;
  error.setAttribute('role', 'alert');
  const anchor = field.type === 'checkbox' ? (field.closest('label') ?? field) : field;
  // Keep an implicit label's name stable when the inline error is added inside it.
  if (anchor === field && field.closest('label') && !field.hasAttribute('aria-labelledby') && !field.hasAttribute('aria-label')) {
    field.setAttribute('aria-label', fieldName(field));
  }
  anchor.after(error);
  field.setAttribute('aria-invalid', 'true');
  const description = field.getAttribute('aria-describedby');
  field.setAttribute('aria-describedby', description ? description + ' ' + fieldErrorId : fieldErrorId);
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
