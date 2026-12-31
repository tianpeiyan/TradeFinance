import { showFieldError } from '../src/form-validation.mjs';
import { accountLabel } from './payment-details.js';
import { required } from './ui.js';

const origin = { purchase: '合同供应商', recent: '最近使用', recommended: '场景推荐' };
const label = party => [party.name, party.code].filter(Boolean).join(' · ');

export function payeeFields(canSearch) {
  return `<section class="full-width sale-history payment-party">
    <div class="sale-section"><h3>收款方</h3>
      ${canSearch ? '<label class="bank-default"><input type="checkbox" name="manual">手填收款方</label>' : ''}</div>
    <div data-directory ${canSearch ? '' : 'hidden'}>
      <input type="hidden" name="payee">
      <div class="payment-search">
        <label>搜索收款方<input type="search" maxlength="128" placeholder="名称 / 简称 / 编码 / 供货类别"></label>
        <button type="button" class="button secondary" data-find>查找</button>
        <label>${required('候选单位')}<select data-choices></select></label>
        <div class="full-width sale-section"><p class="muted" data-results aria-live="polite"></p>
          <div class="row-actions"><button type="button" class="button secondary" data-prev>上一页</button>
          <button type="button" class="button secondary" data-next>下一页</button></div></div>
      </div>
      <p class="rule-preview" data-selected aria-live="polite"></p>
    </div>
    <div data-manual hidden>
      <label>${required('收款方名称')}<input name="payee_name" maxlength="128"></label>
      <p class="muted">仅用于本单，不自动建档。货款请填写合同供应商全名。</p>
    </div>
    ${accountFields()}
  </section>`;
}

export function accountFields() {
  return `<div class="form-grid" data-bank>
    <label>${required('账户来源')}<select name="account_mode" required></select></label>
    <label data-directory-account>${required('收款账户')}<select name="account" required></select></label>
    <p data-account-summary class="full-width muted" aria-live="polite"></p>
    <div class="full-width form-grid" data-temporary hidden>
      <label>${required('账户类型')}<select name="account_type" required>
        <option value="">请选择</option><option value="corporate">对公</option><option value="personal">个人</option></select></label>
      <label>${required('户名')}<input name="holder" required maxlength="128"></label>
      <label>${required('开户行')}<input name="bank_name" required maxlength="128"></label>
      <label>${required('银行账号')}<input name="account_number" required autocomplete="off" maxlength="128"></label>
      <p class="muted full-width">手填账户只用于本单。请核对账号，个人户名可与单位名称不同。</p>
    </div>
  </div>`;
}

const modalError = (node, invalidate, error, fallback) => {
  if (!node.isConnected) return;
  if ([401, 403].includes(error.status)) return invalidate();
  node.textContent = error.status ? error.message : fallback;
};

export function bindAccount(form, { read, invalidate }, row, close = false) {
  const { account, account_mode: mode, method } = form.elements;
  const temporary = form.querySelector('[data-temporary]');
  const summary = form.querySelector('[data-account-summary]');
  const previous = row?.account;
  const directory = form.querySelector('[data-directory-account]');
  let generation = 0;
  let current, retained = previous?.temporary && !close;
  let choices = [];
  function toggle() {
    const selected = choices.find(a => a.id === account.value);
    const missing = !close && !form.elements.payee.value && form.elements.payee_name.disabled;
    mode.disabled = form.querySelector('[data-bank]').hidden = missing;
    temporary.hidden = missing || mode.value !== 'manual';
    for (const input of temporary.querySelectorAll('input,select')) input.disabled = temporary.hidden;
    account.disabled = directory.hidden = missing || mode.value !== 'directory';
    summary.textContent = mode.value === 'keep' ? accountLabel(previous) :
      mode.value === 'directory' ? (selected ? accountLabel(selected) : account.options[0]?.text) : '';
    summary.hidden = !summary.textContent;
  }

  // The account selection belongs to the payee, never to the search page or
  // the current default. Do not infer a replacement for a retired account.
  function setup(id, initial = false, changed = false) {
    if (!initial && !changed && current === id) return;
    const token = ++generation;
    current = id;
    if (!initial) {
      retained = false;
      for (const input of temporary.querySelectorAll('input,select')) input.value = '';
    }
    choices = [];
    mode.replaceChildren();
    if (retained) mode.add(new Option('保留本单手填账户', 'keep'));
    if (id) mode.add(new Option('在册账户', 'directory'));
    mode.add(new Option('手填账户', 'manual'));
    if (!close && method.value !== 'bank') mode.add(new Option('无需银行资料', 'none'));
    if (!close && method.value !== 'bank' && !(initial && previous)) mode.value = 'none';
    const desired = initial && !close && previous && !previous.temporary ? previous.id : '';
    account.replaceChildren(new Option('正在查找在用账户…', desired));
    if (desired) account.setCustomValidity('请等待账户读取完成');
    else account.setCustomValidity('');
    toggle();
    if (!id) return;
    read('payees/' + id + '/accounts').then(({ rows }) => {
      if (!form.isConnected || token !== generation) return;
      choices = close ? rows.filter(a => a.id !== previous?.id) : rows;
      account.setCustomValidity('');
      const missing = desired && !choices.some(a => a.id === desired);
      const prompt = missing ? '原账户已不可用，请重新选择' :
        choices.length ? '请选择收款账户' : '暂无可选账户，可手填';
      account.replaceChildren(new Option(prompt, ''));
      for (const entry of choices) {
        account.add(new Option(accountLabel(entry) + (entry.is_default ? ' · 默认' : ''), entry.id));
      }
      if (desired && !missing) account.value = desired;
      toggle();
    }).catch(error => {
      if (token !== generation) return;
      account.replaceChildren(new Option('读取失败，请重新选择收款方', ''));
      modalError(summary, invalidate, error, '账户读取失败，请重新选择收款方。');
    });
  }
  mode.onchange = account.onchange = toggle;
  if (method) method.onchange = () => {
    if (method.value === 'bank') {
      mode.querySelector('[value="none"]')?.remove();
    } else {
      if (!mode.querySelector('[value="none"]')) mode.add(new Option('无需银行资料', 'none'));
      mode.value = 'none';
    }
    toggle();
  };
  return setup;
}

export function bindPayee(form, options, row) {
  const { read, invalidate } = options;
  const { manual, payee, payee_name: name } = form.elements;
  const selected = form.querySelector('[data-selected]');
  const directory = form.querySelector('[data-directory]');
  const typed = form.querySelector('[data-manual]');
  const input = directory.querySelector('[type=search]');
  const choices = directory.querySelector('select');
  const previous = directory.querySelector('[data-prev]');
  const next = directory.querySelector('[data-next]');
  const find = directory.querySelector('[data-find]');
  const results = directory.querySelector('[data-results]');
  const bank = bindAccount(form, options, row);
  let version = 0, timer, context, list = [], pages = [], cursor = '', more;
  const personal = () => !manual || manual.checked;
  // Only a payee taken from a purchase follows that purchase. A user-picked
  // payee can predate the first goods line and outlive the last one.
  let carried;
  function choose(party, initial = false, changed = false) {
    carried = undefined;
    payee.value = party?.id || '';
    selected.textContent = party ? '本单收款方 · ' + label(party) : '请从候选单位选择收款方。';
    bank(payee.value, initial, changed);
  }
  function reset() {
    clearTimeout(timer);
    version++;
    previous.disabled = next.disabled = true;
    choices.replaceChildren(new Option('正在查找…', ''));
    results.textContent = '';
    list = [];
  }
  async function search(to = '') {
    reset();
    if (personal() || !form.isConnected) return;
    const token = version;
    try {
      const data = await read('payees/search', { ...context, query: input.value, cursor: to });
      if (token !== version || !form.isConnected) return;
      list = data.rows;
      if (!to) pages = [];
      else if (to === more) pages.push(cursor);
      else pages.pop();
      cursor = to;
      more = data.next;
      previous.disabled = !pages.length;
      next.disabled = !more;
      choices.replaceChildren(new Option(list.length ? '请选择收款方' : '暂无匹配的收款方', ''));
      for (const party of list) {
        const title = [origin[party.source], label(party), party.short_name, ...party.categories].filter(Boolean).join(' · ');
        choices.add(new Option(title, party.id));
      }
      choices.value = payee.value && list.some(p => p.id === payee.value) ? payee.value : '';
      results.textContent = `第 ${pages.length + 1} 页 · 共 ${data.count} 家`;
    } catch (error) {
      if (token !== version) return;
      choices.replaceChildren(new Option('请重新查找', ''));
      modalError(results, invalidate, error, '查询未完成，请重新查找。');
    }
  }
  function mode(initial = false) {
    directory.hidden = personal();
    typed.hidden = !personal();
    name.required = personal();
    name.disabled = !personal();
    if (!initial) {
      name.value = '';
      choose(null, false, true);
      input.value = '';
      reset();
      if (!personal()) search();
    }
  }
  if (manual) {
    manual.checked = !!row && !row.payee_id;
    manual.onchange = () => mode();
  }
  mode(true);
  name.oninput = () => { carried = undefined; bank('', false, true); };
  choices.onchange = () => choose(list.find(p => p.id === choices.value));
  input.oninput = () => { reset(); timer = setTimeout(() => search(), 200); };
  input.onkeydown = event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    search();
  };
  find.onclick = () => search();
  next.onclick = () => search(more);
  previous.onclick = () => search(pages.at(-1));
  let first = true, original;
  return function sync(purchase, scene) {
    const reference = purchase?.reference ? purchase.id : '';
    const changed = first || context.scene !== scene || context.purchase !== reference;
    context = { scene, purchase: reference };
    const registered = first && row?.payee_id ? { id: row.payee_id, code: row.payee_code, name: row.payee_name } : null;
    if (first && personal()) name.value = row?.payee_name || purchase?.current_supplier_name || '';
    if (carried && carried !== purchase?.supplier_id) {
      name.value = input.value = choices.value = '';
      choose(null, false, true);
    }
    if (registered && row.payee_disabled) {
      choose(null, false, true);
      selected.textContent = '原收款方 ' + label(registered) + ' 已停用，请重新选择。';
    } else if (registered) {
      choose(registered, true);
      if (purchase?.supplier_id === registered.id) carried = registered.id;
    } else if (!personal() && purchase?.selectable && purchase.supplier_id !== original && !payee.value) {
      choose({ id: purchase.supplier_id, name: purchase.current_supplier_name, code: purchase.supplier_code }, first);
      carried = purchase.supplier_id;
    } else if (first) {
      choose(null, true);
      if (personal() && purchase) carried = purchase.supplier_id;
    }
    original = purchase?.supplier_id;
    first = false;
    if (changed) search();
  };
}

export function accountPayload(form) {
  const { account_mode, account, account_type, holder, bank_name, account_number } = form.elements;
  const manual = account_mode.value === 'manual';
  return {
    account: account_mode.value === 'directory' ? account.value : account_mode.value === 'keep' ? 'keep' : '',
    account_type: manual ? account_type.value : '', holder: manual ? holder.value : '',
    bank_name: manual ? bank_name.value : '', account_number: manual ? account_number.value : '',
  };
}

export function payeePayload(form, source) {
  const { payee, payee_name: name } = form.elements;
  const choices = form.querySelector('[data-choices]');
  if (name.disabled && !payee.value) return showFieldError(choices, '请选择收款方，或改用手填。');
  if (source && (name.disabled ? payee.value !== source.supplier_id : name.value.trim() !== source.current_supplier_name)) {
    return showFieldError(name.disabled ? choices : name, '收款方须与合同供应商一致，请核对名称和编码。');
  }
  return { payee: payee.value, payee_name: name.disabled ? '' : name.value.trim(), ...accountPayload(form) };
}
