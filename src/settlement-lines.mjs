import { decimalUnits, sumCents, toAmount } from './money.mjs';
import { paymentTypes } from './purchase-payment.mjs';
import { cashSection, native, recordLink } from './cash-views.mjs';
import { contractAttachments, e, money, panel, table } from './view-components.mjs';

const routes = { receipt: 'receipts', payment: 'payments', tax: 'settlement' };
const totals = (items, key) => toAmount(sumCents(items,
  (item) => decimalUnits(item[key], 2, '金额', { allowZero: true })));
const lineLabel = (item) => item.kind === 'payment' ? paymentTypes[item.type] : item.kind === 'tax' ? '实际退税' : '客户收款';
const bankLink = (item, value) => recordLink(routes[item.kind], item.sourceId, value);

// A saved settlement has two overlapping sets: the whole order and the part
// selected for this version. Sum each set separately, using its original cents.
export function settlementLines(doc) {
  const assigned = [...doc.formalSources, ...doc.uncollectedSources, ...doc.taxSources];
  const selected = [...doc.formalSources, ...doc.includedSources, ...doc.taxSources];
  const byTransaction = (rows) => Map.groupBy(rows, (item) => item.sourceId);
  const paid = byTransaction(selected);
  return [...byTransaction(assigned)].map(([id, parts]) => {
    const items = paid.get(id) ?? [];
    return {
      source: parts[0], parts, items, allocated: totals(parts, 'amount'),
      amount: totals(items, 'amount'), cnyAmount: totals(items, 'cnyAmount'),
    };
  }).sort((a, b) => a.source.date.localeCompare(b.source.date));
}

export const cashLink = (item) => bankLink(item, item.number);
const unavailable = '旧版未记录';
const relation = (label, page, id, number) =>
  id ? label + ' ' + recordLink(page, id, number || unavailable) : '';

function splitLine(item) {
  const facts = [
    relation('采购合同', 'purchasing', item.purchaseId, item.purchaseNumber),
    relation('付款申请', 'payments', item.applicationId, item.applicationNumber),
    relation('结汇单', 'receivables', item.receivableId, item.receivableNumber),
    item.purpose ? '用途 ' + e(item.purpose) : '',
  ];
  return `<li>${lineLabel(item)} <b class="number">${native(item)}</b>
    ${facts.filter(Boolean).map((fact) => `<div>${fact}</div>`).join('')}</li>`;
}

function originalEvidence(session, source) {
  if (!source.attachmentCount) return '';
  const read = { payment: session.getActualPayment, receipt: session.getReceipt, tax: session.getTaxReceipt };
  const record = read[source.kind](source.sourceId);
  // Changes only append files. Never show later additions in an earlier version.
  return contractAttachments({ id: record.id, attachments: record.attachments.slice(0, source.attachmentCount) });
}

function ledgerEntry(session, { source, allocated, amount, parts, items, cnyAmount }) {
  const payment = source.kind === 'payment';
  const tax = source.kind === 'tax';
  const original = tax ? source.amount : source.transactionAmount;
  const bank = source.bankReference;
  const details = [
    (payment ? '付款金额 ' : '收款金额 ') + (original == null ? unavailable : native(source, original)),
    !tax && allocated !== original && '分配金额 ' + native(source, allocated),
    allocated !== amount && (payment ? '结算支出 ' : '结算收入 ') + native(source, amount),
    source.currency !== 'CNY' && `汇率 ${e(source.rate)} · 折合人民币 ${money(cnyAmount)}`,
    payment && '付款方式 ' + e(source.paymentMethod || '未记录'),
    payment && source.payeeAccountName && '收款账户名 ' + e(source.payeeAccountName),
    payment && source.payeeAccount && '收款账号 ' + e(source.payeeAccount),
    payment && source.payeeBank && '收款开户行 ' + e(source.payeeBank),
    bank && '银行流水号 ' + (bank === source.number ? e(bank) : bankLink(source, bank)),
    bank === undefined && '银行流水号 ' + unavailable,
    tax && source.taxNotes === undefined && '备注与凭证 ' + unavailable,
    tax && source.taxNotes && '备注 ' + e(source.taxNotes),
    source.attachmentCount && '原始凭证 ' + source.attachmentCount + ' 份',
  ];
  const showParts = parts.length > 1 || parts.some((item) => item.receivableId || item.purchaseId || item.applicationId);
  const reasons = items.filter((item) => item.reason && !['全单结算', '全订单有效收支'].includes(item.reason));
  return `<details class="ledger-entry"><summary>查看明细</summary>
    ${details.filter(Boolean).map((fact) => `<div>${fact}</div>`).join('')}
    ${originalEvidence(session, source)}
    ${showParts ? `<ul>${parts.map(splitLine).join('')}</ul>` : ''}
    ${reasons.map((item) => `<div>调整说明 ${e(item.reason)}</div>`).join('')}
  </details>`;
}

export function detailTable(session, lines) {
  const rows = lines.filter((line) => line.items.length).map((line) => {
    const { source, items, cnyAmount } = line;
    const payment = source.kind === 'payment';
    const name = [...new Set(items.map((item) => item.type === 'direct' && item.purpose && item.purpose !== '按申请明细付款'
      ? item.purpose : lineLabel(item)))].join('、');
    return `<tr><td class="document-date">${e(source.date)}</td>
      <th scope="row">${cashLink(source)}${ledgerEntry(session, line)}</th>
      <td>${e(source.partyName || (source.kind === 'tax' ? '—' : unavailable))}</td><td>${e(name)}</td>
      <td class="number">${payment ? '—' : money(cnyAmount)}</td>
      <td class="number">${payment ? money(cnyAmount) : '—'}</td></tr>`;
  });
  return panel('收支明细', '', table(['收付日期', '单据号', '往来单位', '收支项目', '收入', '支出'], rows, '暂无收支明细'),
    '<span class="muted">人民币</span>');
}

export function partialTables(lines) {
  if (!lines.some((line) => line.amount !== line.allocated)) return '';
  return ['receipt', 'payment'].map((kind) => {
    const rows = lines.filter(({ source }) => source.kind === kind);
    if (!rows.length) return '';
    const incoming = kind === 'receipt';
    const side = incoming ? '收入' : '支出';
    return cashSection(panel((incoming ? '收款' : '付款') + '结算范围', '', table(
      ['单据号', incoming ? '收款金额' : '付款金额', '分配金额', '结算' + side, '未结算' + side],
      rows.map(({ source, amount, allocated, parts }) => {
        const difference = decimalUnits(allocated, 2, '分配金额') - decimalUnits(amount, 2, '结算金额', { allowZero: true });
        return `<tr><th scope="row">${cashLink(source)}
          ${parts.length > 1 ? `<details class="ledger-entry"><summary>分配明细</summary><ul>${parts.map(splitLine).join('')}</ul></details>` : ''}</th>
          <td class="number">${source.transactionAmount == null ? unavailable : native(source, source.transactionAmount)}</td>
          <td class="number">${native(source, allocated)}</td><td class="number">${native(source, amount)}</td>
          <td class="number">${native(source, toAmount(difference))}</td></tr>`;
      }))));
  }).join('');
}

export function changedNumbers(session, doc, sale, lines) {
  const history = new Set();
  const changed = (label, old, current, href) => {
    if (old && old !== current) history.add(`<li>${label} ${e(old)} → ${href || e(current)}</li>`);
  };
  changed('订单号', doc.saleNumber, sale.number, recordLink('sales', sale.id, sale.number));
  const party = session.listCustomers().find((item) => item.id === sale.customerId);
  changed('客户', doc.customerName, party?.name);
  for (const { source, parts } of lines) {
    const current = session.getFundIdentity(source.kind, source.sourceId);
    const kind = { payment: '付款单号', receipt: '收款单号', tax: '退税单号' }[source.kind];
    changed(kind, source.number, current.number, bankLink(source, current.number));
    if (source.partyName) {
      const partyName = source.kind === 'payment' ? session.getActualPayment(source.sourceId).payeeName
        : session.getReceipt(source.sourceId).payerName;
      changed(e(source.number) + ' · 往来单位', source.partyName, partyName);
    }
    if (source.bankReference !== undefined && source.bankReference !== current.bankReference) {
      const old = source.bankReference || '未填';
      history.add(`<li>${e(source.number)} · 银行流水号 ${e(old)} → ${e(current.bankReference || '未填')}</li>`);
    }
    for (const part of parts) {
      if (part.purchaseId && part.purchaseNumber) changed('采购合同号', part.purchaseNumber, session.getPurchase(part.purchaseId).number);
      if (part.applicationId && part.applicationNumber) changed('申请单号', part.applicationNumber, session.getPaymentApplication(part.applicationId).number);
      if (part.receivableId && part.receivableNumber) changed('结汇单号', part.receivableNumber, session.getReceivable(part.receivableId).number);
    }
  }
  return history.size ? `<details class="change-log"><summary>变更记录</summary><ul>${[...history].join('')}</ul></details>` : '';
}
