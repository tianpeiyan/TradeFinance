import { escape, required } from './ui.js';

const extensions = '.docx,.xlsx,.pdf,.png,.jpg,.jpeg';
const date = value => new Date(value).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
const size = bytes => {
  if (bytes < 1024) return bytes + ' B';
  const mb = bytes >= 1024 ** 2;
  return Number((bytes / (mb ? 1024 ** 2 : 1024)).toFixed(2)) + (mb ? ' MiB' : ' KiB');
};
const action = (name, style = 'secondary') => `<button type="button" class="button ${style}">${name}</button>`;
const identity = file => `<strong>${escape(file.name)}</strong> <span class="muted">${size(file.size)}</span>`;
const failure = error => error.status ? error.message : '传输中断，请重试以确认结果';

function check(file, limit) {
  if (!file || !file.name) return '无法读取文件，请使用「选择文件」';
  if (!file.size) return '不能上传空文件';
  if (file.size > limit) return '文件超过单个文件上限 ' + size(limit);
  if (!extensions.split(',').some(ext => file.name.toLowerCase().endsWith(ext))) return '文件格式不支持';
}

function upload(file, key, replace, reason) {
  const headers = { 'X-File-Name': encodeURIComponent(file.name), 'X-Request-Id': key };
  if (replace) {
    headers['X-Replace-Id'] = replace;
    headers['X-Reason'] = encodeURIComponent(reason);
  }
  return headers;
}

// The dialog can be replaced while a return-to-record request is in flight.
// Keep the guard local to the current attachment view, including queued writes.
export function savingAttachments(dialog) {
  return !!dialog.querySelector(':is([data-attachments],[data-review-files])[aria-busy="true"]');
}

export function unsavedAttachments(dialog) {
  return !!dialog.querySelector('[data-upload]') ||
    [...dialog.querySelectorAll('.file-editor input')].some(input => input.value);
}

function dropArea(replace, help, stage = false) {
  const idle = replace ? '选择新文件或拖到这里' : '选择文件或拖到这里';
  const over = replace ? '松开选为替换文件，确认后生效' : stage ? '松开暂存，确认审批后归档' : '松开即可上传并自动保存';
  return `<div data-drop>
    <input type="file" ${replace ? '' : 'multiple'} accept="${extensions}" hidden>
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 15V3m-5 5 5-5 5 5M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>
    </svg>
    <div><strong aria-live="polite" data-idle="${idle}" data-over="${over}">${idle}</strong>${help}</div>
    ${replace ? action('选择新文件') : action('选择文件', 'primary')}
  </div>`;
}

// Resolve one destination for the entire dialog. An editor owns its files,
// including pastes in the reason field. Drops elsewhere must never auto-save.
function fileTransfers(dialog, signal) {
  const receivers = new WeakMap();
  let active;
  function mark(zone, over) {
    zone.classList.toggle('dragging', over);
    const hint = zone.querySelector('[data-idle]');
    hint.textContent = over ? hint.dataset.over : hint.dataset.idle;
  }
  function highlight(zone) {
    if (active === zone) return;
    if (active) mark(active, false);
    active = zone;
    if (active) mark(active, true);
  }
  const clear = () => highlight(null);
  function hover(event) {
    const data = event.dataTransfer;
    if (!data?.types.includes('Files')) return clear();
    event.preventDefault();
    const editor = event.target.closest('.file-editor');
    const zone = editor ? editor.querySelector('[data-drop]') : event.target.closest('[data-drop]');
    const allowed = zone && !zone.querySelector('button').disabled;
    data.dropEffect = allowed ? 'copy' : 'none';
    highlight(allowed ? zone : null);
  }
  dialog.addEventListener('dragenter', hover, { signal });
  dialog.addEventListener('dragover', hover, { signal });
  dialog.addEventListener('dragleave', event => {
    const host = active?.closest('.file-editor') || active;
    if (host?.contains(event.target) && !host.contains(event.relatedTarget)) clear();
  }, { signal });
  window.addEventListener('dragend', clear, { signal });
  window.addEventListener('blur', clear, { signal });
  window.addEventListener('keydown', event => {
    if (active && event.key === 'Escape') {
      event.preventDefault();
      clear();
    }
  }, { signal });
  function receive(event) {
    clear();
    const data = event.dataTransfer || event.clipboardData;
    const paste = event.type === 'paste';
    const fileTransfer = data?.types.includes('Files') || data?.files.length;
    if (!fileTransfer && (paste || data?.types.includes('text/plain'))) return;
    event.preventDefault();
    if (event.target.closest('[role=alertdialog]')) return;
    const host = event.target.closest('.file-editor') || (paste ? dialog : event.target.closest('[data-drop]'));
    receivers.get(host)?.(data?.files || []);
  }
  dialog.addEventListener('drop', receive, { signal });
  dialog.addEventListener('paste', receive, { signal });
  return receivers;
}

export function attachments({ api, dialog, modal, me, path, title, subject, back = '', contextHeaders, invalidate, onChange }) {
  modal(title, subject + `<section class="files full-width" data-attachments>
    <div data-picker></div><div data-queue aria-live="polite"></div>
    <div class="file-notice" role="alert" hidden><span></span> ${action('重新加载')}</div>
    <p data-count aria-live="polite">正在读取附件…</p><div data-current></div>
    <details hidden><summary></summary><div data-history></div></details>
  </section>`);
  dialog.querySelector('.dialog-actions').insertAdjacentHTML('afterbegin', back);
  const progress = document.createElement('p');
  progress.className = 'file-progress';
  progress.setAttribute('aria-live', 'polite');
  dialog.querySelector('#dialog-title').after(progress);
  const root = dialog.querySelector('[data-attachments]');
  const queue = root.querySelector('[data-queue]');
  const notice = root.querySelector('.file-notice');
  const current = root.querySelector('[data-current]');
  const history = root.querySelector('details');
  const picker = root.querySelector('[data-picker]');
  const access = me.accessVersion;
  let limit, manage, receivers;

  // Recheck the session after receiving the list. A download also re-reads
  // that list to validate its exact relation after a potentially long transfer.
  async function request(suffix = '', data, headers, download = false) {
    const result = await api(path + suffix, data, {
      headers: { ...contextHeaders, ...headers, 'X-TradeFinance-Access': access }, download,
    });
    if (!data && (result.accessVersion !== access || !download && (await api('me')).accessVersion !== access)) {
      throw Object.assign(new Error('权限已变更'), { status: 403 });
    }
    return result;
  }

  function denied(error) {
    if (!root.isConnected) return true;
    if (![401, 403].includes(error.status)) return false;
    invalidate();
    return true;
  }

  async function recheck() {
    try {
      if ((await api('me')).accessVersion !== access && root.isConnected) invalidate();
    } catch (error) {
      denied(error);
    }
  }
  const timer = setInterval(recheck, 2000);
  const events = new AbortController();
  window.addEventListener('focus', recheck, { signal: events.signal });
  const observer = new MutationObserver(() => {
    if (root.isConnected) return;
    clearInterval(timer);
    events.abort();
    observer.disconnect();
  });
  observer.observe(dialog, { childList: true });

  function warn(message) {
    notice.querySelector('span').textContent = message;
    notice.hidden = false;
  }

  // A refresh can retire the original row before or after a conflict arrives.
  // Keep the result in this dialog without retaining the stale row or its controls.
  function keepFailure(row) {
    const error = row.querySelector('[data-failed-action]');
    if (!error) return;
    error.className = 'file-notice';
    error.textContent = error.dataset.failedAction;
    queue.append(error);
    error.scrollIntoView?.({ block: 'nearest' });
  }

  // Serialize writes and refreshes so later list responses cannot undo earlier
  // saves. Keep each file's retry key until its own operation succeeds.
  let pending = Promise.resolve();
  let writes = 0;
  function confirmLeave(event) {
    event.preventDefault();
    event.returnValue = true;
  }

  function enqueue(node, task, failed, { write = false } = {}) {
    if (write && ++writes === 1) {
      root.setAttribute('aria-busy', 'true');
      progress.textContent = '附件正在保存，请稍后再关闭或返回';
      window.addEventListener('beforeunload', confirmLeave, { signal: events.signal });
    }
    pending = pending.then(async () => {
      try {
        // A confirmed write belongs to this view and its original link ID.
        // Only reads depend on the continued presence of the specific row.
        if (!root.isConnected || (!write && !node.isConnected)) return;
        await task();
      } catch (error) {
        if (!denied(error)) failed(failure(error));
        return;
      } finally {
        if (write && --writes === 0) {
          root.removeAttribute('aria-busy');
          progress.textContent = '';
          window.removeEventListener('beforeunload', confirmLeave);
        }
      }
      // Keep reads ordered, but do not block closing on a list refresh alone.
      if (write && root.isConnected) {
        node.remove();
        onChange?.();
        await refresh(true);
      }
    });
  }

  async function refresh(saved = false) {
    notice.hidden = true;
    try {
      const result = await request();
      if (!root.isConnected) return;
      if (manage === undefined) {
        limit = result.limit;
        manage = result.manage;
        if (manage) showPicker();
        else picker.textContent = '仅可下载当前和历史原件';
      } else if (manage !== result.manage) return invalidate();
      const active = result.rows.filter(row => !row.removed_at);
      const past = result.rows.filter(row => row.removed_at);
      // Preserve any other open replacement forms, including their file inputs.
      const known = new Map([...current.children].map(node => [node.dataset.file, node]));
      for (const row of active) {
        if (!known.delete(row.id)) current.prepend(entry(row));
      }
      for (const old of known.values()) {
        keepFailure(old);
        old.remove();
      }
      root.querySelector('[data-count]').textContent = active.length ? `当前附件（${active.length}）` : '暂无当前附件';
      history.hidden = !past.length;
      history.querySelector('summary').textContent = `历史记录（${past.length}）`;
      history.querySelector('[data-history]').replaceChildren(...past.map(entry));
    } catch (error) {
      if (denied(error)) return;
      if (manage === undefined) root.querySelector('[data-count]').textContent = '';
      warn((saved ? '已保存，清单更新失败。' : '读取附件失败。') + failure(error));
    }
  }

  function add(file) {
    const node = document.createElement('article');
    node.dataset.upload = '';
    node.innerHTML = `<div>${identity(file)}<p class="muted"></p></div>
      <div class="row-actions">${action('重试')}${action('移除', 'quiet')}</div>`;
    queue.append(node);
    const status = node.querySelector('p');
    const controls = node.querySelector('.row-actions');
    const key = crypto.randomUUID();
    function failed(error) {
      status.className = 'field-error';
      status.textContent = '上传失败 · ' + error;
      controls.hidden = false;
    }
    function submit() {
      controls.hidden = true;
      status.className = 'muted';
      status.textContent = '等待上传';
      const error = check(file, limit);
      if (error) return failed(error);
      enqueue(node, async () => {
        status.textContent = '正在上传';
        await request('/upload', file, upload(file, key));
      }, failed, { write: true });
    }
    controls.firstElementChild.onclick = submit;
    controls.lastElementChild.onclick = () => node.remove();
    submit();
  }

  function showPicker() {
    picker.innerHTML = dropArea(false, `<p class="muted">可多选或粘贴截图，逐份自动保存</p>
      <p class="muted">DOCX、XLSX、PDF、PNG、JPEG <span>单个文件上限 ${size(limit)}</span></p>`) +
      '<p class="field-error" role="alert"></p>';
    const drop = picker.querySelector('[data-drop]');
    const input = drop.querySelector('input');
    function accept(files) {
      picker.querySelector('.field-error').textContent = files.length ? '' : '无法读取文件，请使用「选择文件」';
      for (const file of files) add(file);
    }
    drop.querySelector('button').onclick = () => input.click();
    drop.querySelector('button').focus({ preventScroll: true });
    input.onchange = () => {
      if (!input.files.length) return;
      accept(input.files);
      input.value = '';
    };
    receivers = fileTransfers(dialog, events.signal);
    receivers.set(drop, accept);
    receivers.set(dialog, accept);
  }

  function entry(row) {
    const node = document.createElement('article');
    node.dataset.file = row.id;
    const past = !!row.removed_at;
    node.innerHTML = `<div>
      ${identity(row)}
      <p class="muted">${past ? '' : '已保存 · '}${escape(row.actor)} · ${date(row.created_at)}</p>
      ${past ? `<p>解除关联 · ${escape(row.removed_by)} · ${date(row.removed_at)}</p><p>${escape(row.reason)}</p>` : ''}
      </div><div class="row-actions">${action('下载')}
      ${!past && manage ? action('替换') + action('解除关联', 'danger') : ''}</div>
      <p class="field-error" role="alert"></p>`;
    const [download, replace, remove] = node.querySelectorAll('button');
    download.onclick = () => {
      const status = node.querySelector('.field-error');
      status.textContent = '';
      download.disabled = true;
      enqueue(node, async () => {
        const result = await request('/' + (past ? 'history' : 'current') + '/' + row.id, null, {}, true);
        if (!node.isConnected) return;
        const latest = await request();
        if (!node.isConnected) return;
        if (!latest.rows.some(item => item.id === row.id && item.removed_at === row.removed_at)) {
          throw Object.assign(new Error('附件关联已变更，请重新打开核对'), { status: 409 });
        }
        const link = document.createElement('a');
        link.href = URL.createObjectURL(result.blob);
        link.download = row.name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        download.disabled = false;
      }, error => {
        status.textContent = '下载失败 · ' + error;
        download.disabled = false;
      });
    };
    if (replace) {
      replace.onclick = () => edit(node, row.id, true);
      remove.onclick = () => edit(node, row.id, false);
    }
    return node;
  }

  function edit(node, id, replacing) {
    const [download, ...changes] = node.querySelectorAll('.row-actions button');
    for (const button of changes) button.disabled = true;
    node.querySelector('.field-error').textContent = '';
    const panel = document.createElement('div');
    panel.className = 'file-editor';
    panel.innerHTML = `<p>原件会保留在历史记录中。</p>
      ${replacing ? dropArea(true, '<p class="muted">仅选一份，也可粘贴截图</p>') +
        `<div class="row-actions" data-selected hidden><span aria-live="polite"></span>${action('移除', 'quiet')}</div>` : ''}
      <label>${required(replacing ? '替换原因' : '解除原因')}<input name="reason" maxlength="128" autocomplete="off"></label>
      <p class="field-error" role="alert"></p>
      <div class="row-actions">${action('取消', 'quiet')}${replacing ? action('确认替换', 'primary') : action('确认解除', 'danger')}</div>`;
    node.append(panel);
    const [cancel, confirm] = panel.lastElementChild.querySelectorAll('button');
    const status = panel.querySelector('.field-error');
    const reasonInput = panel.querySelector('[name=reason]');
    const fileInput = panel.querySelector('[type=file]');
    let key = crypto.randomUUID();
    reasonInput.oninput = () => { key = crypto.randomUUID(); };
    const choose = panel.querySelector('[data-drop] button');
    if (fileInput) {
      const selected = panel.querySelector('[data-selected]');
      choose.onclick = () => fileInput.click();
      function selectionChanged() {
        key = crypto.randomUUID();
        delete status.dataset.failedAction;
        const file = fileInput.files[0];
        selected.hidden = !file;
        selected.querySelector('span').textContent = file ? file.name + ' · ' + size(file.size) : '';
        status.textContent = file ? check(file, limit) || '' : '';
      }
      fileInput.onchange = selectionChanged;
      selected.querySelector('button').onclick = () => {
        fileInput.value = '';
        selectionChanged();
        choose.focus();
      };
    }
    receivers.set(panel, files => {
      if (confirm.disabled) return;
      if (!replacing) {
        status.textContent = '解除关联无需上传文件';
        return;
      }
      if (files.length !== 1) {
        status.textContent = files.length ? '替换时请只选择一份新文件' : '无法读取文件，请使用「选择新文件」';
        return;
      }
      // Copy the chosen file while the drag/clipboard data is still readable.
      const selected = new DataTransfer();
      selected.items.add(files[0]);
      fileInput.files = selected.files;
      fileInput.onchange();
    });
    (choose || reasonInput).focus();
    cancel.onclick = () => {
      panel.remove();
      for (const button of changes) button.disabled = false;
      changes[replacing ? 0 : 1].focus();
    };
    function busy(value) {
      download.disabled = value;
      for (const control of panel.querySelectorAll('input,button')) control.disabled = value;
    }
    confirm.onclick = () => {
      const reason = reasonInput.value.trim();
      const file = fileInput?.files[0];
      const error = replacing && (file ? check(file, limit) : '请选择新文件');
      if (error || !reason) {
        status.textContent = error || '请填写原因';
        (error ? choose : reasonInput).focus();
        return;
      }
      busy(true);
      delete status.dataset.failedAction;
      status.textContent = '正在保存';
      enqueue(node, async () => {
        if (replacing) await request('/upload', file, upload(file, key, id, reason));
        else await request('/' + id + '/remove', { key, reason });
      }, error => {
        busy(false);
        status.dataset.failedAction = (replacing ? '替换失败 · ' : '解除关联失败 · ') + error;
        status.textContent = '保存失败 · ' + error;
        if (!node.isConnected) keepFailure(node);
      }, { write: true });
    };
  }
  const reload = () => enqueue(root, refresh, warn);
  notice.querySelector('button').onclick = reload;
  reload();
}

// Approval evidence stays in the current form until that decision succeeds.
// A staged ID never becomes an application attachment or a payment record.
export function stageApprovalFiles(dialog, limit, send, invalidate) {
  const root = dialog.querySelector('[data-review-files]');
  const form = root.closest('form');
  root.innerHTML = `<h3>审批附件（选填）</h3>
    ${dropArea(false, `<p class="muted">可多选或粘贴截图，水单或说明仅归本次审批。</p>
      <p class="muted">DOCX、XLSX、PDF、PNG、JPEG <span>单个文件上限 ${size(limit)}</span></p>`, true)}
    <div data-queue aria-live="polite"></div><p class="field-error"></p>`;
  const drop = root.querySelector('[data-drop]');
  const input = drop.querySelector('input');
  const queue = root.querySelector('[data-queue]');
  const error = root.querySelector('.field-error');
  const controller = new AbortController();
  const observer = new MutationObserver(() => {
    if (root.isConnected) return;
    controller.abort();
    observer.disconnect();
  });
  observer.observe(dialog, { childList: true });
  let pending = Promise.resolve(), saving = 0;
  function prevent(event) {
    event.preventDefault();
    event.returnValue = true;
  }
  function add(file) {
    const node = document.createElement('article');
    node.dataset.upload = '';
    node.innerHTML = `<div>${identity(file)}<p></p></div>
      <div class="row-actions">${action('重试')}${action('移除', 'quiet')}</div>`;
    const [retry, remove] = node.querySelectorAll('button');
    const status = node.querySelector('p');
    const key = crypto.randomUUID();
    queue.append(node);
    function failed(text) {
      status.textContent = '暂存失败 · ' + text;
      status.className = 'field-error';
      retry.hidden = remove.disabled = false;
    }
    function submit() {
      const invalid = check(file, limit);
      if (invalid) return failed(invalid);
      retry.hidden = remove.disabled = true;
      status.className = 'muted';
      status.textContent = '等待暂存';
      if (++saving === 1) {
        root.setAttribute('aria-busy', 'true');
        window.addEventListener('beforeunload', prevent, { signal: controller.signal });
      }
      pending = pending.then(async () => {
        if (!root.isConnected) return;
        try {
          status.textContent = '正在暂存';
          const result = await send(file, upload(file, key));
          if (!node.isConnected) return;
          node.dataset.staged = result.id;
          status.textContent = '已暂存，确认审批后归档';
          remove.disabled = false;
        } catch (err) {
          if (!root.isConnected) return;
          if ([401, 403].includes(err.status)) return invalidate();
          failed(failure(err));
        } finally {
          if (--saving === 0) {
            root.removeAttribute('aria-busy');
            window.removeEventListener('beforeunload', prevent);
          }
        }
      });
    }
    remove.onclick = () => node.remove();
    retry.onclick = submit;
    submit();
  }
  function accept(files) {
    if (form.querySelector('[type=submit]').disabled) return;
    error.textContent = files.length ? '' : '无法读取文件，请使用「选择文件」';
    for (const file of files) add(file);
  }
  const receivers = fileTransfers(dialog, controller.signal);
  receivers.set(drop, accept);
  receivers.set(dialog, accept);
  drop.querySelector('button').onclick = () => input.click();
  input.onchange = () => {
    if (input.files.length) accept(input.files);
    input.value = '';
  };
  return () => {
    const nodes = [...queue.children];
    const incomplete = nodes.find(node => !node.dataset.staged);
    if (incomplete) {
      incomplete.scrollIntoView({ block: 'center' });
      throw Object.assign(new Error(saving ? '请等待审批附件暂存完成。' : '请重试或移除失败的审批附件。'), { status: 400 });
    }
    return nodes.map(node => node.dataset.staged);
  };
}
