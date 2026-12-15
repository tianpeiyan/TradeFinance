import { action, e, options, orderLink } from './view-components.mjs';
import { fundLink } from './cash-views.mjs';

const lessons = {
  A: {
    prepayment: [
      ['核对合同和首付款', '销售合同 100,000 元。客户定金和采购首付款已各登记 30,000 元。首付款全用于第一份 50,000 元采购，两份采购尚欠 20,000 元和 10,000 元。'],
      ['核对预收与退税', '预收定金和已付货款各 30,000 元，订单当前差额为 0。打开订单的「提取订单结算」看预览，货款基数 30,000 元，理论退税 3,451.33 元，实际退税为 0。'],
      ['继续练习', '只查看已有资金。准备核销时，载入 A「已确认应收，待核销收款」。'],
    ],
    receivable_ready: [
      ['核对出运与应收', '打开结汇看 95,000 元出运及 3,000 元加收。已确认应收 98,000 元，已核销金额为 0，未核销金额 98,000 元。已收定金 30,000 元，可办理核销。'],
      ['核销收款与关联付款', '打开结汇单，点「核销收款」，选定金 30,000 元并确认。未核销金额降至 68,000 元。再点「关联结汇单」，关联已付货款 30,000 元。'],
      ['检查资金是否变化', '回看收款单、采购和看板。公司实收与实付仍各 30,000 元，两份采购剩余仍为 20,000 元和 10,000 元，订单当前差额仍为 0。'],
    ],
    settled: [
      ['追溯第一版 35,000 元', '已确认应收 98,000 元。30,000 元定金和 68,000 元尾款已全部核销，原币未核销金额为 0。从结算来源打开两笔到账和相应结汇。'],
      ['核对付款及退税', '实付货款 60,000 元、直接费用 8,000 元、原有售后 1,000 元，实付合计 69,000 元。实际退税 6,000 元单独到账，按参数 1.13 和 0.13 算出的理论退税是 6,902.65 元。'],
      ['提取后对照', '在第一版点「重新提取」，预览仍为 35,000 元，实收、实付和退税金额不变。练习新版时可新增、批准并实付一笔 2,000 元售后，或直接载入已完成这笔售后的「新增费用，旧结算待更新」。'],
    ],
    stale: [
      ['查看新增售后', '追加的 2,000 元售后已经实付并关联结汇单。公司实付由 69,000 元增至 71,000 元，订单当前差额是 33,000 元。第一版仍保留 35,000 元并标为「待更新」。'],
      ['从旧版重新提取', '打开第一版点「重新提取」，核对新增来源，预览应为 33,000 元。实收仍为 98,000 元，实际退税仍为 6,000 元，实付仍为 71,000 元。'],
      ['保存并核对两个版本', '使用新的结算单号保存。新版是 33,000 元，旧版仍为 35,000 元，资金不会因保存结算而变动。'],
    ],
    updated: [
      ['对比两个结算版本', '第一版保留 35,000 元并标为「待更新」。第二版是 33,000 元，已按包含新增售后的来源保存。'],
      ['回溯差额', '比较两版的「收支明细」。新版多了 2,000 元售后，实收 98,000 元、实付 71,000 元和实际退税 6,000 元与上个阶段一致。可直接查看历史，无需再登记付款或保存一版。'],
    ],
  },
  B: { ready: [
    ['核对一张收款单的两笔分配', '公司客户实收 100,000 元。B 已分 30,000 元，C 已分 50,000 元，均已核销，收款单未分配 20,000 元。公司实付 51,000 元含间接费 1,000 元，净收支 49,000 元。'],
    ['先撤销 C 的收款核销', '收款单的 C 行提示「请先撤销核销」。打开 C 结汇，对 50,000 元收款点击「撤销核销」，填写原因并确认。C 的已核销金额降到 0，未核销金额和待核销收款各 50,000 元，收款单未分配仍为 20,000 元。'],
    ['再撤 C 的订单分配', '回到收款单，填写原因并撤销 C 的订单分配。未分配升到 70,000 元，B 仍分 30,000 元，公司实收始终为 100,000 元。试分配 70,000.01 元可检查超额提示。'],
  ] },
  FX: { settled: [
    ['查看已确认结汇', '应收 USD 10,000，确认汇率 6.70，折合人民币 67,000 元。'],
    ['追溯两笔收款单', '实收 USD 3,000 按 6.75 折成 20,250 元，实收 USD 7,000 按 6.85 折成 47,950 元，两笔都已核销。'],
    ['核对余额与折算差异', '返回结汇核对原币已核销 USD 10,000、未核销 USD 0。人民币实收 68,200 元，较应收折算额多 1,200 元。练习仅查看来源，原币余额、历史汇率和现金记录保持原值。'],
  ] },
};

function stageOptions(scenario, current) {
  return options(scenario.stages.map(({ stage, title }) => [stage, title]), current ?? scenario.defaultStage);
}

export function demoManagement(scenarios, selected) {
  const initial = scenarios.find(({ scenarioId }) => scenarioId === selected?.scenarioId) ?? scenarios[0];
  const stageTitle = initial.stages.find(({ stage }) => stage === selected?.stage)?.title;
  return `<div class="demo-management" data-demo-management>
    <p>记录和附件保存在本浏览器。载入样例或导入备份会替换当前数据，请先导出备份。</p>
    <section aria-label="固定教学样例">
      <h3>固定教学样例</h3>
      ${stageTitle ? `<p class="muted">当前起点为 ${e(initial.title)} · ${e(stageTitle)}</p>` : ''}
      <div class="form-grid">
        <div class="field"><label for="demo-scenario">演示场景</label><select id="demo-scenario" data-demo-scenario>
          ${options(scenarios.map(({ scenarioId, title }) => [scenarioId, scenarioId + ' · ' + title]), initial.scenarioId)}
        </select></div>
        <div class="field"><label for="demo-stage">场景阶段</label><select id="demo-stage" data-demo-stage>
          ${stageOptions(initial, selected?.stage)}
        </select></div>
      </div>
      ${action('载入样例', 'load-demo', null, 'primary')}
    </section>
    <section aria-label="导出当前进度">
      <h3>导出当前进度</h3>
      <p class="muted">下载当前记录与附件的备份。</p>
      ${action('导出当前演示', 'export-demo')}
    </section>
    <section aria-label="从文件恢复">
      <h3>从文件恢复</h3>
      <label for="demo-backup">演示备份文件</label>
      <input id="demo-backup" type="file" accept="application/json,.json">
      ${action('导入并替换', 'import-demo')}
    </section>
    <p class="form-error" role="alert" tabindex="-1" hidden></p>
  </div>`;
}

export function selectTeachingStages(control, scenarios) {
  const scenario = scenarios.find(({ scenarioId }) => scenarioId === control.value);
  control.closest('[data-demo-management]').querySelector('[data-demo-stage]').innerHTML = stageOptions(scenario);
}

function teachingLinks(session, { scenarioId }) {
  const orders = scenarioId === 'B' ? ['DEMO-D6-B', 'DEMO-D6-C'] : ['DEMO-D6-' + scenarioId];
  const sales = session.listSales().filter((sale) => orders.includes(sale.number));
  const saleIds = new Set(sales.map(({ id }) => id));
  const recordLink = (page, id, number) => `<a class="record-link" href="#/${page}/${e(id)}">${e(number)}</a>`;
  const related = ({ saleId, number }) => saleIds.has(saleId) && number.startsWith('DEMO-D6-');
  const groups = [
    ['销售订单', sales.map(orderLink)],
    ['采购合同', session.listPurchases().filter(related).map(({ id, number }) => recordLink('purchasing', id, number))],
    ['已确认结汇', session.listReceivables().filter((row) => row.status === 'confirmed' && row.lines.some(line => related({ ...line, number: row.number })))
      .map(({ id, number }) => recordLink('receivables', id, number))],
    ['收款单', session.listReceipts().filter(({ number }) => number.startsWith('DEMO-D6-' + (scenarioId === 'B' ? 'BC' : scenarioId) + '-RECEIPT'))
      .map((doc) => fundLink('receipt', doc))],
    ['结算版本', sales.flatMap(({ id }) => session.listSettlements(id)).map(({ id, number }) => recordLink('settlement', id, number))],
  ];
  return groups.filter(([, links]) => links.length).map(([title, links]) =>
    `<div><dt>${title}</dt><dd>${links.join('')}</dd></div>`).join('');
}

export function teachingCard(session, catalog) {
  const close = `<div class="dialog-actions">${action('关闭', 'close-dialog')}</div>`;
  if (session.role !== 'owner') return '<p>请切换为老板，在「演示数据」载入样例并练习资金流程。</p>' + close;
  const selected = session.getTeachingStage();
  if (!selected) return '<p>请在「演示数据」先载入一个场景和阶段，再打开任务卡查看对应记录和练习步骤。</p>' + close;

  const { scenarioId, stage } = selected;
  const entry = catalog.find((item) => item.scenarioId === scenarioId);
  const checkpoint = entry.stages.find((item) => item.stage === stage);
  return `<article class="lesson">
    <header><p class="muted">${e(entry.title)}</p><h3>${e(checkpoint.title)}</h3>
      <p>以下数字对应载入时的起点。已存在的收付款可直接核对。</p></header>
    <dl class="lesson-records">${teachingLinks(session, selected)}</dl>
    <ol>${lessons[scenarioId][stage].map(([title, description]) =>
    `<li><h4>${title}</h4><p>${description}</p></li>`).join('')}</ol>
    <p class="lesson-repeat">重做时可在「演示数据」先导出当前进度，再载入同一阶段。</p>
  </article>` + close;
}
