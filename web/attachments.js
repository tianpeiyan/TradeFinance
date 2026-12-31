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
  return !!dialog.querySelector('[data-attachments][aria-busy="true"]');
}

// An editor owns its drop and paste events. Never also send these files to
// the dialog's automatic upload queue. Text pastes retain their native behavior.
function fileTransfers(host, zone, accept, signal) {
  host.addEventListener('dragover', event => {
    event.preventDefault();
    event.stopPropagation();
    zone.classList.add('dragging');
  }, { signal });
  host.addEventListener('dragleave', () => zone.classList.remove('dragging'), { signal });
  function receive(event) {
    const data = event.dataTransfer || event.clipboardData;
    if (event.type === 'paste' && !data?.files.length && !data?.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    zone.classList.remove('dragging');
    accept(data?.files || []);
  }
  host.addEventListener('drop', receive, { signal });
  host.addEventListener('paste', receive, { signal });
}

export function attachments({ api, dialog, modal, me, path, title, subject, back = '', invalidate, onChange }) {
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
  let limit, manage;

  // Recheck the session after receiving the list. A download also re-reads
  // that list to validate its exact relation after a potentially long transfer.
  async function request(suffix = '', data, headers, download = false) {
    const result = await api(path + suffix, data, {
      headers: { ...headers, 'X-TradeFinance-Access': access }, download,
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
    picker.innerHTML = `<div data-drop>
      <input type="file" multiple accept="${extensions}" hidden>
      <div><strong>拖入文件或粘贴截图</strong>
      <p class="muted">支持多选并自动保存 · 单个文件上限 ${size(limit)}</p>
      <p class="muted">Word (DOCX)、Excel (XLSX)、PDF、PNG、JPEG</p></div>
      ${action('选择文件', 'primary')}</div><p class="field-error" role="alert"></p>`;
    const drop = picker.querySelector('[data-drop]');
    const input = drop.querySelector('input');
    function accept(files) {
      picker.querySelector('.field-error').textContent = files.length ? '' : '无法读取文件，请使用「选择文件」';
      for (const file of files) add(file);
    }
    drop.querySelector('button').onclick = () => input.click();
    drop.querySelector('button').focus({ preventScroll: true });
    input.onchange = () => {
      accept(input.files);
      input.value = '';
    };
    fileTransfers(dialog, drop, accept, events.signal);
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
      ${replacing ? `<div class="row-actions">
        ${action('选择新文件')}<input type="file" accept="${extensions}" hidden>
        <span class="muted" aria-live="polite">可在此拖入或粘贴一份新文件</span></div>` : ''}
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
    const choose = fileInput?.previousElementSibling;
    if (fileInput) {
      choose.onclick = () => fileInput.click();
      fileInput.onchange = () => {
        key = crypto.randomUUID();
        delete status.dataset.failedAction;
        const file = fileInput.files[0];
        fileInput.nextElementSibling.textContent = file ? file.name + ' · ' + size(file.size) : '未选择文件';
        status.textContent = file ? check(file, limit) || '' : '';
      };
    }
    fileTransfers(panel, panel, files => {
      if (confirm.disabled) return;
      if (!replacing) {
        status.textContent = '解除关联无需上传文件';
        return;
      }
      // Copy the chosen file while the drag/clipboard data is still readable.
      const selected = new DataTransfer();
      if (files.length === 1) selected.items.add(files[0]);
      fileInput.files = selected.files;
      fileInput.onchange();
      if (!files.length) status.textContent = '无法读取文件，请使用「选择新文件」';
      if (files.length > 1) status.textContent = '替换时请只选择一份新文件';
    });
    (choose || reasonInput).focus();
    cancel.onclick = () => {
      panel.remove();
      for (const button of changes) button.disabled = false;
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
