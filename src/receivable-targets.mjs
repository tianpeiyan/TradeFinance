// A single order keeps its existing option value. A combined document has
// one selectable target for each order, including in correction editors.
export const targetValue = (doc, lineId) => doc.lines.length === 1 ? doc.id : doc.id + '/' + lineId;
export function readTarget(value) {
  const [receivableId, receivableLineId] = value.split('/');
  return { receivableId, receivableLineId };
}

export function confirmedTargets(session) {
  return session.listReceivables().filter(doc => doc.status === 'confirmed').flatMap(doc => doc.lines.map(line => ({
    id: doc.id, number: doc.number, customerId: doc.customerId, currency: doc.currency, saleId: line.saleId,
    receivableLineId: line.id, value: targetValue(doc, line.id),
    outstandingAmount: session.getReceivableFinancials(doc.id, line.id).outstandingAmount,
  })));
}
