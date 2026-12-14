import { action, e, options, requiredLabel } from './view-components.mjs';
import { setFieldRequired, showFieldError } from './form-validation.mjs';

export const centsInput = 'type="number" inputmode="decimal" min="0.01" step="0.01"';
export const fileField = (label = '凭证附件') =>
  `<label class="full-width">${label}<input type="file" name="attachments" multiple></label>`;
const requirement = (required) => required ? ' required' : '';
let reasonFieldId = 0;

export function inputField(label, name, value = '', attributes = '', required = false, wrapper = '') {
  return `<label ${wrapper}>${requiredLabel(label, required)}<input name="${name}" value="${e(value)}" ${attributes}${requirement(required)}></label>`;
}

export function thirdPartyField(name = '') {
  return `<details class="full-width" data-third-party${name ? ' open' : ''}><summary>他人代付</summary>
    ${inputField('代付人名称', 'thirdPartyPayer', name, 'maxlength="120"')}</details>`;
}

export function syncCashParty(control) {
  const form = control.form;
  const known = Boolean(control.value);
  for (const wrapper of form.querySelectorAll('[data-unknown-party]')) {
    const field = wrapper.querySelector('input, textarea');
    wrapper.hidden = field.disabled = known;
    setFieldRequired(field, !known);
  }
  const payer = form.elements.thirdPartyPayer;
  if (payer) {
    const details = payer.closest('[data-third-party]');
    if (payer.dataset.customer !== undefined && payer.dataset.customer !== control.value) {
      payer.value = '';
      details.open = false;
    }
    payer.dataset.customer = control.value;
    details.hidden = payer.disabled = !known;
  }
}

export function selectField(label, name, entries, value, required = false, attributes = '', wrapper = '') {
  const id = 'cash-' + name;
  return `<div class="field" ${wrapper}><label for="${id}">${requiredLabel(label, required)}</label>
    <select id="${id}" name="${name}" ${attributes}${requirement(required)}>${options(entries, value)}</select></div>`;
}

export function reasonField(label, value = '', required = true, wrapper = 'class="full-width"') {
  const id = 'cash-reason-' + ++reasonFieldId;
  return `<div ${wrapper}><label for="${id}">${requiredLabel(label, required)}</label>
    <textarea id="${id}" name="reason" rows="2" maxlength="500"${requirement(required)}>${e(value)}</textarea></div>`;
}

export function cashForm(name, id, label, fields) {
  return `<form data-form="${name}" data-id="${e(id)}">${fields}
    <p class="form-error" role="alert" tabindex="-1" hidden></p><div class="dialog-actions">
      ${action('取消', 'close-dialog', null, 'quiet')}<button type="submit" class="button primary">${label}</button>
    </div></form>`;
}

export function cashFormError(form, message, field) {
  if (!field) {
    field = Array.from(form.elements).find((control) => {
      const label = control.labels?.[0]?.querySelector('.field-name')?.textContent;
      return label && control.willValidate && message.includes(label);
    });
  }
  if (field?.willValidate) showFieldError(field, message);
  else {
    const alert = form.querySelector('.form-error');
    alert.textContent = message;
    alert.hidden = false;
    alert.tabIndex = -1;
    alert.focus();
  }
}
