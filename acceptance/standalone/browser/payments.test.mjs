import { test, expect } from '../../accounts/owner.mjs';

const key = () => globalThis.crypto.randomUUID();
const code = prefix => prefix + key().slice(0, 8);
const origin = globalThis.process.env.TF_ORIGIN;
const button = (root, name) => root.getByRole('button', { name, exact: true });
const field = (root, name) => root.locator(`[name="${name}"]`);
const modal = page => page.getByRole('dialog');
const row = (page, number, name = '付款申请') =>
  page.getByRole('table', { name, exact: true }).getByRole('row').filter({ hasText: number });
const screenshot = async (page, name) => {
  const dir = globalThis.process.env.TF_BROWSER_SCREENSHOTS;
  if (dir) await page.screenshot({ animations: 'disabled', path: dir + '/payment-' + name + '.png' });
};
const narrow = async page => {
  expect(await page.evaluate(() => globalThis.document.body.scrollWidth <= globalThis.innerWidth)).toBe(true);
  if (await modal(page).count()) expect(await modal(page).evaluate(d => d.scrollWidth <= d.clientWidth)).toBe(true);
};
test.afterEach(async ({ page }, info) => {
  if (info.status !== 'passed') await screenshot(page, 'failure-' + info.line);
});

async function fixture(page) {
  const get = async path => {
    const response = await page.request.get(origin + '/api/' + path);
    expect(response.status()).toBe(200);
    return response.json();
  };
  const post = async (path, data, status = 200, headers = {}) => {
    const response = await page.request.post(origin + '/api/' + path, {
      data: data instanceof globalThis.Buffer ? data : { key: key(), ...data },
      headers: { Origin: origin, 'X-TradeFinance': '1', ...headers },
    });
    expect(response.status()).toBe(status);
    return response.json();
  };
  const owner = (await get('me')).id;
  const bytes = await page.locator('.brand').screenshot();
  const file = name => ({ name, mimeType: 'image/png', buffer: bytes });
  async function sale() {
    const number = code('XS');
    const { id: customer } = await post('customers', { owner, name: '北港 ' + number, code: '', contact: '' }, 201);
    const { id } = await post('sales', { customer, owner, number, date: '2026-12-22', currency: 'CNY',
      rate: '1', amount: '5000', description: '合成配件' }, 201);
    const path = 'sales/' + id, draft = await get(path);
    await post(path + '/submit', { revision: draft.revision, customer_revision: String(draft.customer_revision), opinion: '' });
    await post(path + '/approve', { revision: (await get(path)).revision, opinion: '' });
    return get(path);
  }
  async function party(name = '新桥配件', kind = 'supplier') {
    const number = code('WL');
    const { id } = await post('parties', { owner, kind, name, code: number, short_name: '', contact: '', categories: [] }, 201);
    return { name, id, code: number };
  }
  const vendor = await party();
  const supplier = 'parties/' + vendor.id;
  async function account(personal) {
    return (await post(supplier + '/accounts', { revision: (await get(supplier)).revision,
      account_type: personal ? 'personal' : 'corporate', holder: personal ? '林工' : vendor.name, bank_name: '合成银行',
      number: personal ? '000123467890' : '123456780012', is_default: personal }, 201)).id;
  }
  const personal = await account(true), corporate = await account(false);
  const bank = async (id, action) =>
    post(supplier + '/accounts/' + id + '/' + action, { revision: (await get(supplier)).revision });
  async function purchase(order, usd = false) {
    const number = code('CG');
    const { id } = await post('purchases', {
      number, supplier: vendor.id, sale: order?.id || '', sale_revision: order ? String(order.revision) : '',
      amount: usd ? '1000' : '3000', currency: usd ? 'USD' : 'CNY', rate: usd ? '7' : '1',
      deposit_basis: 'percent', deposit_value: '30', date: '2026-12-24', delivery_date: '', delivery_place: '',
      coordinator: '', invoice_required: false, notes: '', contact: '', email: '', description: '精制阀门',
    }, 201);
    await post('attachments/purchase/' + id + '/contract/upload', bytes, 201, {
      'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent('采购合同.png'),
      'X-Request-Id': key(), 'X-Purchase-Context': encodeURIComponent(vendor.id + ':' + number),
    });
    const path = 'purchases/' + id, draft = await get(path);
    await post(path + '/submit', { revision: draft.revision, supplier_revision: String(draft.supplier_revision), opinion: '' });
    await post(path + '/approve', { revision: (await get(path)).revision, opinion: '' });
    return get(path);
  }
  return { get, post, file, party, sale, purchase, vendor, bank, personal, corporate };
}

async function visit(page, name, query, status = '') {
  await button(page, name).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  await page.getByRole('searchbox').fill(query);
  if (status) await field(page, 'status').selectOption(status);
  await button(page, '查询').click();
  await expect(button(page, '查询')).toBeEnabled();
}

async function source(page, number, sale = false) {
  await visit(page, sale ? '销售订单' : '采购管理', number);
  await button(row(page, number, sale ? '销售订单' : '采购合同'), '详情').click();
}

async function open(page, number) {
  await visit(page, '付款管理', number);
  await button(row(page, number), '查看申请').click();
}

async function create(page) {
  const response = page.waitForResponse(r => r.url().endsWith('/api/payment-requests') && r.request().method() === 'POST');
  await button(modal(page), '保存草稿').click();
  const saved = await response;
  expect(saved.status()).toBe(201);
  const { id } = await saved.json();
  await expect(modal(page)).toHaveAccessibleName('付款申请详情');
  const result = await page.request.get(origin + '/api/payment-requests/' + id);
  expect(result.status()).toBe(200);
  const data = await result.json();
  await expect(modal(page)).toContainText(data.number);
  return data;
}

async function submit(page) {
  await button(modal(page), '提交审批').click();
  await button(modal(page), '确认提交').click();
  await expect(modal(page)).toHaveCount(0);
}

async function review(page, number, choice = 'approve') {
  await visit(page, '工作台', number);
  await button(row(page, number, '付款审批'), '审批').click();
  await field(modal(page), 'decision').selectOption(choice);
}

async function approve(page, number) {
  await button(modal(page), '确认审批').click();
  await expect(modal(page)).toHaveCount(0);
  await expect(row(page, number, '已批待付')).toContainText('已批准，待付款');
}

test('采购申请定金，个人户不随默认变化，驳回补件重提，旧轮次失效，审批原件按事件下载', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 920 });
  const f = await fixture(page);
  const order = await f.sale(), contract = await f.purchase(order);
  const dialog = modal(page), account = field(dialog, 'account');
  await source(page, contract.number);
  await button(dialog, '申请付款').click();
  await expect(field(dialog, 'target')).toHaveValue(contract.id);
  await expect(dialog.locator('[data-selected]')).toContainText(f.vendor.code);
  await expect(dialog.locator('[data-choices] option:checked')).toContainText('合同供应商');
  await account.selectOption(f.personal);
  await expect(dialog.locator('[data-account-summary]')).toContainText('个人 · 林工 · 合成银行 · 尾号 7890');
  await f.bank(f.corporate, 'default');
  await field(dialog, 'target').selectOption(contract.id);
  await expect(account).toHaveValue(f.personal);
  await field(dialog, 'line_amount').fill('900');
  await field(dialog, 'purpose').fill('首批定金');
  await field(dialog, 'due_date').fill('2027-01-06');
  await expect(dialog.locator('[data-total]')).toContainText('CNY 900.00');
  await screenshot(page, 'editor');
  const data = await create(page);
  const number = 'FK-' + order.number + '-01';
  expect(data.number).toBe(number);
  await expect(dialog).not.toContainText('000123467890');
  await button(dialog, '申请附件').click();
  await dialog.locator('[data-picker] input').setInputFiles(f.file('初稿.png'));
  await expect(dialog.locator('[data-current]')).toContainText('初稿.png');
  await button(dialog, '返回申请').click();
  await submit(page);
  const older = await page.context().newPage();
  await older.goto(origin);
  await review(older, number);
  await review(page, number, 'reject');
  await field(dialog, 'opinion').fill('请补签');
  const uploads = dialog.locator('[data-review-files]');
  await page.route('**/review/upload', route => route.abort(), { times: 1 });
  await uploads.locator('input[type=file]').setInputFiles(f.file('说明.png'));
  await expect(uploads).toContainText('暂存失败');
  await button(uploads, '重试').click();
  await expect(uploads).toContainText('已暂存');
  await uploads.locator('input[type=file]').dispatchEvent('cancel', { bubbles: true });
  await expect(field(dialog, 'opinion')).toHaveValue('请补签');
  await button(dialog, '确认审批').click();
  await expect(dialog).toHaveCount(0);

  await visit(page, '付款管理', number, 'rejected');
  await button(row(page, number), '申请附件').click();
  await button(dialog, '替换').click();
  const replacement = dialog.locator('.file-editor');
  await replacement.locator('input[type=file]').setInputFiles(f.file('签字版.png'));
  await field(replacement, 'reason').fill('补签后重提');
  await button(replacement, '确认替换').click();
  await expect(dialog.locator('[data-current]')).toContainText('签字版.png');
  await button(dialog, '返回申请').click();
  await submit(page);
  await button(modal(older), '确认审批').click();
  await expect(modal(older).locator('.form-error')).toContainText('已变更');
  await older.close();
  await review(page, number);
  await uploads.locator('input[type=file]').setInputFiles([f.file('水单.png'), f.file('核对.png')]);
  await expect(uploads.locator('[data-staged]')).toHaveCount(2);
  await screenshot(page, 'review');
  await approve(page, number);
  await expect(row(page, number, '已批待付')).toContainText(/待付 CNY 900/);
  await visit(page, '付款管理', f.vendor.code, 'approved');
  await expect(page.locator('.payment-totals')).toContainText(/已批待付人民币 900\.00 元.*公司实付.*人民币 0 元/s);
  await screenshot(page, 'list');
  await button(row(page, number), '查看申请').click();
  const history = text => dialog.getByRole('article').filter({ hasText: text });
  const first = history('第 1 轮 · 申请');
  await expect(first).toContainText('初稿.png');
  await expect(first).not.toContainText('签字版.png');
  await expect(history('第 1 轮 · 驳回')).toContainText('说明.png');
  await expect(history('第 2 轮 · 申请')).toContainText('签字版.png');
  await expect(history('第 2 轮 · 批准')).toContainText('水单.png');
  const download = page.waitForEvent('download');
  await button(first, '下载 · 初稿.png').click();
  expect((await download).suggestedFilename()).toBe('初稿.png');
  await button(dialog, '查看采购合同').click();
  await expect(dialog).toHaveAccessibleName('采购详情');
  await expect(dialog).toContainText(/合同未付CNY 3000/);
  await expect(dialog.locator('.payment-totals')).toContainText('已批待付人民币 900.00 元');
  await expect(dialog).not.toContainText(/(?:人民币|CNY) ?3900/);
  await screenshot(page, 'contract');
});

test('窄屏独立采购两行，申请批准后旧补关联预览失效，重查后原号不变，停用原户只重审未付', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const f = await fixture(page);
  const order = await f.sale(), contract = await f.purchase();
  const dialog = modal(page);
  await source(page, contract.number);
  await button(dialog, '申请付款').click();
  await field(dialog, 'account').selectOption(f.personal);
  await field(dialog, 'line_amount').fill('1200');
  await field(dialog, 'purpose').fill('两批货款');
  await button(dialog, '添加付款明细').click();
  const second = dialog.locator('.payment-line').nth(1);
  await field(second, 'nature').selectOption('goods');
  await field(second, 'target').selectOption(contract.id);
  await field(second, 'line_amount').fill('1800');
  await expect(dialog.locator('[data-total]')).toContainText('CNY 3000.00');
  await narrow(page);
  await screenshot(page, 'narrow-lines');
  const { number } = await create(page);
  await submit(page);

  const bind = async () => {
    await source(page, contract.number);
    await button(dialog, '补关联销售订单').click();
    await field(dialog, 'sale').selectOption(order.id);
    await expect(dialog.locator('[data-impact]')).toContainText(order.number);
    await field(dialog, 'reason').fill('销售确认');
  };
  await bind();
  await expect(dialog.locator('[data-impact]')).toContainText('相关申请 1 笔');
  const approver = await page.context().newPage();
  await approver.goto(origin);
  await review(approver, number);
  await expect(modal(approver).locator('.payment-risk:visible')).toHaveCount(1);
  await expect(modal(approver).locator('.payment-risk:visible')).toContainText(/本次申请3000/);
  await approve(approver, number);
  await approver.close();
  await button(dialog, '确认关联').click();
  await expect(dialog.locator('.form-error')).toContainText(/变更|变化/);
  await button(dialog, '取消').click();
  await button(page.getByRole('alertdialog'), '放弃修改').click();
  await bind();
  await expect(dialog.locator('[data-impact]')).toContainText('申请待付 CNY 3000');
  await narrow(page);
  await screenshot(page, 'narrow-binding');
  await button(dialog, '确认关联').click();
  await expect(dialog).toHaveCount(0);
  await source(page, order.number, true);
  await expect(dialog).toContainText(number);
  await button(dialog, '查看申请').click();
  await expect(dialog).toContainText('已批准，待付款');
  await expect(dialog).toContainText(order.number);
  await dialog.getByRole('article').filter({ hasText: '第 1 轮 · 申请' }).getByText('当时的申请和核对依据').click();
  await expect(dialog.getByRole('article').filter({ hasText: '第 1 轮 · 申请' })).not.toContainText(order.number);
  await f.bank(f.personal, 'disable');
  await button(dialog, '换户重审').click();
  await expect(dialog).toContainText('已停用');
  await field(dialog, 'account').selectOption(f.corporate);
  await field(dialog, 'reason').fill('改用对公账户');
  await field(dialog, 'verified').check();
  await expect(dialog).toContainText(/按各行待付额另建申请，合计 CNY 3000/);
  await narrow(page);
  await screenshot(page, 'narrow-close');
  await button(dialog, '关闭余款并新建草稿').click();
  const successor = 'FK-' + order.number + '-01';
  await expect(dialog).toHaveAccessibleName('付款申请详情');
  await expect(dialog).toContainText(successor);
  await expect(dialog).toContainText('原申请 · ' + number);
  await expect(dialog).toContainText('草稿');
  await expect(dialog).toContainText('尾号 0012');
  await submit(page);
  await review(page, successor);
  await expect(dialog.locator('.payment-risk:visible')).toContainText(/其他已批待付0.*本次申请3000/s);
  await expect(field(dialog, 'confirmed')).toHaveCount(0);
  await narrow(page);
  await screenshot(page, 'narrow-approval');
  await approve(page, successor);
  await open(page, number);
  await expect(dialog).toContainText('余款已关闭');
  await expect(dialog).toContainText('已关闭 CNY 3000');
  await expect(dialog).toContainText(successor);
  await expect(button(dialog, '换户重审')).toHaveCount(0);
  await button(dialog, '查看申请').click();
  await expect(dialog).toContainText('已批准，待付款');
  await expect(dialog).toContainText('待付 CNY 3000');
  await button(dialog, '关闭').click();
  await visit(page, '付款管理', order.number, 'due');
  await expect(page.locator('.payment-totals')).toContainText('已批待付人民币 3000.00 元');
  await expect(page.locator('body')).not.toContainText(number);
  await narrow(page);
  await screenshot(page, 'narrow-list');
});

async function request(f, contract, amount, status = 'draft') {
  const { id } = await f.post('payment-requests', { date: '2026-12-30', due_date: '', purpose: '合成货款',
    method: 'bank', currency: contract.currency, rate: contract.currency === 'USD' ? '7.2' : '1', notes: '',
    payee: f.vendor.id, payee_name: '', amount, account: f.personal, account_type: '', holder: '', bank_name: '',
    account_number: '', items: [{ nature: 'goods', purchase: contract.id, sale: '', amount, notes: '' }] }, 201);
  const path = 'payment-requests/' + id;
  for (const op of status === 'approved' ? ['submit', 'approve'] : status === 'pending' ? ['submit'] : []) {
    const { revision, preview } = await f.get(path);
    await f.post(path + '/' + op, { revision, preview, confirmed: true, supplement: '', opinion: '',
      ...(op === 'approve' ? { files: [] } : {}) });
  }
  return f.get(path);
}

test('外币货款按原币合并显示超额，提交和批准均须核对，审批时合同更正使旧确认失效', async ({ page }) => {
  const f = await fixture(page);
  const order = await f.sale(), contract = await f.purchase(order, true);
  const approved = await request(f, contract, '700', 'approved');
  const pending = await request(f, contract, '300', 'pending');
  const draft = await request(f, contract, '0.01');
  const dialog = modal(page);
  await source(page, contract.number);
  await expect(dialog).toContainText('合同未付折合人民币7000.00 元');
  await expect(dialog.locator('.payment-totals')).toContainText('已批待付人民币 5040.00 元');
  await button(dialog, '关闭').click();
  await visit(page, '付款管理', contract.number, 'draft');
  await button(row(page, draft.number), '提交审批').click();
  const risk = dialog.locator('.payment-risk:visible');
  await expect(risk).toContainText('预计合计1000.01');
  await expect(risk).toContainText('超额 USD 0.01');
  await expect(risk).toContainText(approved.number);
  await expect(risk).toContainText(pending.number);
  await button(dialog, '确认提交').click();
  await expect(dialog.locator('.form-error')).toContainText('请勾选');
  await field(dialog, 'confirmed').check();
  await button(dialog, '确认提交').click();
  await expect(dialog).toHaveCount(0);
  await review(page, draft.number);
  await expect(risk).toContainText('预计合计1000.01');
  await field(dialog, 'confirmed').check();
  await field(dialog, 'opinion').fill('按最终签章核对');
  const uploads = dialog.locator('[data-review-files]');
  await uploads.locator('input[type=file]').setInputFiles(f.file('外币说明.png'));
  await expect(uploads.locator('[data-staged]')).toHaveCount(1);
  await risk.scrollIntoViewIfNeeded();
  await screenshot(page, 'risk');
  await f.post('purchases/' + contract.id + '/correct', { revision: contract.revision, amount: '975',
    deposit_basis: '', deposit_value: '', reason: '最终合同金额' });
  await button(dialog, '确认审批').click();
  await expect(dialog.locator('.form-error')).toContainText('已变更');
  await expect(field(dialog, 'confirmed')).not.toBeChecked();
  await expect(risk).toContainText('超额 USD 25.01');
  await expect(field(dialog, 'opinion')).toHaveValue('按最终签章核对');
  await expect(uploads.locator('[data-staged]')).toHaveCount(1);
  await screenshot(page, 'updated-risk');
  await expect(field(dialog, 'decision')).toHaveValue('');
  await field(dialog, 'decision').selectOption('approve');
  await field(dialog, 'confirmed').check();
  await approve(page, draft.number);
});

test('销售详情明确选择多份采购，跨单申请仅显示本单份额，运费归销售，办公费不挂订单', async ({ page }) => {
  const f = await fixture(page);
  const a = await f.sale(), b = await f.sale();
  const one = await f.purchase(a), another = await f.purchase(a), two = await f.purchase(b);
  const carrier = await f.party('东海运输', 'forwarder');
  const dialog = modal(page);
  await source(page, a.number, true);
  await button(dialog, '申请付款').click();
  await field(dialog, 'nature').selectOption('goods');
  await expect(field(dialog, 'target')).toHaveValue('');
  await expect(field(dialog, 'target')).toContainText(another.number);
  await expect(field(dialog, 'target')).not.toContainText(two.number);
  await field(dialog, 'target').selectOption(one.id);
  await field(dialog, 'line_amount').fill('800');
  await button(dialog, '添加付款明细').click();
  const second = dialog.locator('.payment-line').nth(1);
  await field(second, 'nature').selectOption('goods');
  await field(second, 'target').selectOption(two.id);
  await field(second, 'line_amount').fill('1200');
  await field(dialog, 'account').selectOption(f.corporate);
  await field(dialog, 'purpose').fill('三通阀定金');
  await expect(dialog.locator('[data-total]')).toContainText('CNY 2000.00');
  const combined = await create(page);
  expect(combined.number).not.toContain(a.number);
  expect(combined.number).not.toContain(b.number);
  await submit(page);
  await review(page, combined.number);
  await expect(dialog.locator('.payment-risk:visible')).toHaveCount(2);
  await approve(page, combined.number);
  for (const [sale, amount, other] of [[a, '800', '1200'], [b, '1200', '800']]) {
    await source(page, sale.number, true);
    const link = dialog.getByRole('article').filter({ hasText: combined.number });
    await expect(link).toContainText('本单申请 CNY ' + amount);
    await expect(link).not.toContainText('CNY ' + other);
    await expect(dialog.locator('.payment-totals')).toContainText('已批待付人民币 ' + amount + '.00 元');
    await button(link, '查看申请').click();
    await expect(dialog).toContainText('申请金额CNY 2000');
    await button(dialog, '关闭').click();
  }

  await source(page, a.number, true);
  await button(dialog, '申请付款').click();
  await field(dialog, 'nature').selectOption('direct');
  await expect(field(dialog, 'target')).toHaveValue(a.id);
  await field(dialog, 'line_amount').fill('140');
  await field(dialog, 'purpose').fill('运费');
  const companies = dialog.locator('[data-choices]');
  await dialog.getByRole('searchbox').fill(carrier.code);
  await expect(companies.locator('[value="' + carrier.id + '"]')).toContainText('场景推荐');
  await companies.selectOption(carrier.id);
  await field(dialog, 'method').selectOption('cash');
  const freight = await create(page);
  expect(freight.number).toBe('FK-' + a.number + '-01');
  expect(freight.lines[0].purchase_id).toBeNull();
  await submit(page);
  await review(page, freight.number);
  await approve(page, freight.number);

  await button(page, '付款管理').click();
  await button(page, '新建付款申请').click();
  await field(dialog, 'nature').selectOption('indirect');
  await field(dialog, 'line_amount').fill('50');
  await field(dialog, 'purpose').fill('办公费');
  await field(dialog, 'manual').check();
  await field(dialog, 'payee_name').fill(carrier.name);
  await field(dialog, 'account_type').selectOption('personal');
  await field(dialog, 'bank_name').fill('海桥支行');
  await field(dialog, 'holder').fill('王青');
  await field(dialog, 'account_number').fill('012345678901');
  const office = await create(page);
  expect(office.payee_id).toBeNull();
  expect(office.lines[0].sale_id).toBeNull();
  await expect(dialog).toContainText('尾号 8901');
  await expect(dialog).not.toContainText('012345678901');
  await button(dialog, '查看完整账号').click();
  await expect(dialog.locator('[data-revealed]')).toHaveText('012345678901');
  await button(dialog, '隐藏账号').click();
  await expect(dialog).not.toContainText('012345678901');
  await button(dialog, '编辑申请').click();
  await expect(field(dialog, 'account_mode')).toHaveValue('keep');
  await field(dialog, 'notes').fill('复核手填账户');
  await button(dialog, '保存修改').click();
  await expect(dialog).toHaveCount(0);
  await open(page, office.number);
  await expect(dialog).toContainText('复核手填账户');
  await expect(dialog).toContainText('尾号 8901');
  await submit(page);
  await review(page, office.number);
  await approve(page, office.number);
  await source(page, a.number, true);
  await expect(dialog.locator('.payment-totals')).toContainText('已批待付人民币 940.00 元');
  await expect(dialog).not.toContainText(office.number);
  await expect(dialog).toContainText(freight.number);
  await screenshot(page, 'shares');
});

// Pause delivery only after the real service has returned the authorized response.
async function delayed(page, pattern, trigger) {
  const gate = Promise.withResolvers();
  await page.route(pattern, route => gate.resolve(route), { times: 1 });
  await trigger();
  const route = await gate.promise;
  const response = await route.fetch();
  expect(response.status()).toBe(200);
  return () => route.fulfill({ response });
}

test('同名收款方分页，切换条件从首屏查询，迟到搜索和账户不能覆盖已选个人户', async ({ page }) => {
  const f = await fixture(page);
  const common = code('同名厂');
  const another = await f.party(common);
  for (let i = 0; i < 21; ++i) await f.party(common);
  await button(page, '付款管理').click();
  await button(page, '新建付款申请').click();
  const dialog = modal(page), input = dialog.getByRole('searchbox');
  const options = dialog.locator('[data-choices]');
  const candidates = options.locator('option:not([value=""])');
  const account = field(dialog, 'account');
  await input.fill(common);
  await expect(dialog.locator('[data-results]')).toContainText('第 1 页 · 共 22 家');
  await expect(candidates).toHaveCount(20);
  const codes = await candidates.allTextContents();
  expect(new Set(codes).size).toBe(20);
  await button(dialog, '下一页').click();
  await expect(dialog.locator('[data-results]')).toContainText('第 2 页');
  await expect(candidates).toHaveCount(2);
  for (const text of await candidates.allTextContents()) expect(codes).not.toContain(text);
  const oldSearch = await delayed(page, '**/payees/search', () => input.fill(another.code));
  await input.fill(f.vendor.code);
  await expect(dialog.locator('[data-results]')).toContainText('第 1 页 · 共 1 家');
  await options.selectOption(f.vendor.id);
  await account.selectOption(f.personal);
  await oldSearch();
  await expect(options.locator('option:checked')).toContainText(f.vendor.code);
  await expect(account).toHaveValue(f.personal);
  await input.fill(another.code);
  await expect(candidates).toContainText(another.code);
  const oldAccounts = await delayed(page, '**/payees/' + another.id + '/accounts', () => options.selectOption(another.id));
  await expect(account).toHaveValue('');
  await input.fill(f.vendor.code);
  await options.selectOption(f.vendor.id);
  await account.selectOption(f.personal);
  await oldAccounts();
  await expect(account).toHaveValue(f.personal);
  await field(dialog, 'nature').selectOption('indirect');
  await field(dialog, 'purpose').fill('耗材款');
  await field(dialog, 'line_amount').fill('200');
  const data = await create(page);
  expect(data.account.id).toBe(f.personal);
  await button(dialog, '删除草稿').click();
  await button(dialog, '确认删除').click();
  await expect(dialog).toHaveCount(0);
  await visit(page, '付款管理', data.number);
  await expect(page.getByText('暂无匹配的记录')).toBeVisible();
});

test('员工仅能核对有权来源，审批中撤销来源权限后迟到的原件不能下载，旧页不再显示金额', async ({ page, browser }) => {
  const f = await fixture(page), first = await f.sale(), other = await f.sale();
  const one = await f.purchase(first), two = await f.purchase(other);
  const visible = await request(f, one, '720.44');
  const hidden = await request(f, two, '2891.35', 'pending');
  const filename = '应付依据.png';
  await f.post('attachments/payment/' + visible.id + '/application/upload', f.file(filename).buffer, 201, {
    'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(filename), 'X-Request-Id': key(),
    'X-Payment-Context': encodeURIComponent(visible.file_context),
  });
  const path = 'payment-requests/' + visible.id;
  const draft = await f.get(path);
  await f.post(path + '/submit', { revision: draft.revision, preview: draft.preview,
    confirmed: false, opinion: '请核对附件', supplement: '' });

  const staff = await browser.newPage();
  const events = [];
  staff.on('pageerror', () => events.push('pageerror'));
  staff.on('download', () => events.push('download'));
  const login = code('finance-'), temporary = key(), password = key();
  async function post(target, url, data, status = 200) {
    const response = await target.request.post(origin + '/api/' + url, {
      data, headers: { Origin: origin, 'X-TradeFinance': '1' },
    });
    expect(response.status()).toBe(status);
    return response.json();
  }
  const { id } = await post(page, 'people', { login, name: '费用经办员', role: 'finance', password: temporary }, 201);
  await post(staff, 'login', { login, password: temporary });
  await post(staff, 'password', { current: temporary, password });
  await post(staff, 'login', { login, password });
  const grant = async (action, ...objects) => post(page, 'permissions', {
    revision: (await f.get('permissions')).revision, kind: 'person', target: id, action, objects,
    scope: objects.length ? 'granted' : 'deny',
  });
  await grant('party.read', f.vendor.id);
  await grant('payee.select', f.vendor.id);
  await grant('sale.read', first.id);
  await grant('purchase.read', one.id, two.id);
  await grant('purchase.amount', one.id, two.id);
  for (const right of ['read', 'amount', 'approve', 'download']) await grant('payment.' + right, visible.id, hidden.id);
  await staff.goto(origin);
  await visit(staff, '工作台', f.vendor.code);
  const body = staff.locator('body');
  const allowed = row(staff, visible.number, '付款审批');
  await expect(allowed).toContainText('720.44');
  await expect(body).not.toContainText(hidden.number);
  await expect(body).not.toContainText('2891.35');
  await button(allowed, '审批').click();
  await expect(modal(staff)).toContainText('请核对附件');
  await expect(button(modal(staff), '查看完整账号')).toHaveCount(0);
  const release = await delayed(staff, '**/application/current/**',
    () => button(modal(staff), '下载 · ' + filename).click());
  await grant('sale.read');
  await release();
  await expect(modal(staff)).toHaveCount(0);
  await expect(body).not.toContainText(filename);
  await expect(body).not.toContainText('720.44');
  await visit(staff, '付款管理', f.vendor.code);
  await expect(body).not.toContainText(visible.number);
  await expect(body).not.toContainText(hidden.number);
  expect(events).toEqual([]);
  await staff.close();
});

test('最后一行货款改运费或移除时清除合同带入的收款资料，保留主动选择的收款方', async ({ page }) => {
  const f = await fixture(page), order = await f.sale(), contract = await f.purchase(order);
  const dialog = modal(page), payee = field(dialog, 'payee'), account = field(dialog, 'account');
  await source(page, order.number, true);
  await button(dialog, '申请付款').click();
  await field(dialog, 'nature').selectOption('goods');
  await field(dialog, 'target').selectOption(contract.id);
  await account.selectOption(f.personal);
  await field(dialog, 'target').selectOption(contract.id);
  await expect(account).toHaveValue(f.personal);
  await field(dialog, 'nature').selectOption('direct');
  await field(dialog, 'line_amount').fill('140');
  await field(dialog, 'purpose').fill('委托承运商运费');
  await expect(payee).toHaveValue('');
  await expect(account).toHaveValue('');
  await expect(dialog.locator('[data-account-summary]')).not.toContainText('7890');
  await button(dialog, '保存草稿').click();
  await expect(dialog.locator('.form-error')).toBeVisible();

  const addGoods = async () => {
    await button(dialog, '添加付款明细').click();
    const line = dialog.locator('.payment-line').last();
    await field(line, 'nature').selectOption('goods');
    await field(line, 'target').selectOption(contract.id);
  };
  await addGoods();
  await account.selectOption(f.personal);
  await addGoods();
  await button(dialog, '移除').last().click();
  await expect(account).toHaveValue(f.personal);
  await button(dialog, '移除').click();
  await expect(payee).toHaveValue('');
  await expect(account).toHaveValue('');
  await dialog.getByRole('searchbox').fill(f.vendor.code);
  await dialog.locator('[data-choices]').selectOption(f.vendor.id);
  await account.selectOption(f.corporate);
  await addGoods();
  await button(dialog, '移除').click();
  await expect(payee).toHaveValue(f.vendor.id);
  await expect(account).toHaveValue(f.corporate);
  const saved = await create(page);
  expect(saved.lines).toHaveLength(1);
  expect(saved.lines[0].nature).toBe('direct');
  expect(saved.lines[0].sale_id).toBe(order.id);
  expect(saved.account.id).toBe(f.corporate);
});

test('停用原收款单位后驳回，编辑时重选在用货代并重提，第一轮仍是原单位', async ({ page }) => {
  const f = await fixture(page), order = await f.sale();
  const old = await f.party(code('原货代'), 'forwarder'), next = await f.party(code('新货代'), 'forwarder');
  const dialog = modal(page);
  await source(page, order.number, true);
  await button(dialog, '申请付款').click();
  await field(dialog, 'nature').selectOption('direct');
  await field(dialog, 'line_amount').fill('60');
  await field(dialog, 'purpose').fill('运费');
  await field(dialog, 'method').selectOption('cash');
  await dialog.getByRole('searchbox').fill(old.code);
  await dialog.locator('[data-choices]').selectOption(old.id);
  const saved = await create(page);
  await submit(page);
  await f.post('parties/' + old.id + '/disable', { revision: (await f.get('parties/' + old.id)).revision });
  await review(page, saved.number, 'reject');
  await field(dialog, 'opinion').fill('请重选在用货代');
  await button(dialog, '确认审批').click();
  await expect(dialog).toHaveCount(0);
  await visit(page, '付款管理', saved.number, 'rejected');
  const requested = [];
  page.on('request', request => {
    if (request.url().endsWith('/payees/' + old.id + '/accounts')) requested.push('retired');
  });
  await button(row(page, saved.number), '编辑申请').click();
  await expect(dialog.locator('[data-selected]')).toContainText('已停用');
  await expect(field(dialog, 'payee')).toHaveValue('');
  await expect(field(dialog, 'line_amount')).toHaveValue('60');
  await expect(field(dialog, 'method')).toHaveValue('cash');
  await dialog.getByRole('searchbox').fill(next.code);
  await dialog.locator('[data-choices]').selectOption(next.id);
  await button(dialog, '保存修改').click();
  await expect(dialog).toHaveCount(0);
  expect(requested).toEqual([]);
  await open(page, saved.number);
  await submit(page);
  await review(page, saved.number);
  await approve(page, saved.number);
  await open(page, saved.number);
  const event = i => dialog.getByRole('article').filter({ hasText: '第 ' + i + ' 轮 · 申请' });
  await event(1).getByText('当时的申请和核对依据').click();
  await expect(event(1)).toContainText(old.name);
  await event(2).getByText('当时的申请和核对依据').click();
  await expect(event(2)).toContainText(next.name);
});
