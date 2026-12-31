const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');

// Exercise the real renderer functions without opening a desktop or contacting a shop.
function load(filename, names, context = {}) {
  const source = fs.readFileSync(path.join(root, filename), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '')
    .replace(/import\.meta\.url/g, JSON.stringify('file:///' + filename));
  const sandbox = vm.createContext({ URL, console, ...context });
  return vm.runInContext(source + '\n;({' + names.join(',') + '})', sandbox);
}
const format = load('renderer/app/utils/format.js', ['escapeHtml']);
const design = JSON.parse(fs.readFileSync(path.join(root, 'renderer/assets/document-design.json')));
const layout = load('renderer/app/export/document-layout.js',
  ['buildBusinessDocumentHtml', 'germanCountryName', 'lineMoney', 'documentFieldsMarkup', 'suggestedInvoiceNumber', 'invoiceDate', 'invoiceDueDate', 'confirmedOrderPaid'],
  { ...format, design, companyColumns: () => [] });
const { buildGermanOrderDocument } = load('renderer/app/ui/iaiOrders.js', ['buildGermanOrderDocument'], layout);
test('German e-invoice product texts load independently of the Polish module UI',async()=>{
  const source=fs.readFileSync(path.join(root,'renderer/app/ui/iaiOrders.js'),'utf8');
  const start=source.indexOf('async function ensureProductTexts(');
  assert.ok(start>=0);
  const block=source.slice(start,source.indexOf('// END document product languages',start));
  const calls=[];
  const ensure=vm.runInNewContext(block+'\n;ensureProductTexts',{
    currentLang:'pl',pickProducts:order=>order.productsResults,console,
    showToast:()=>assert.fail('Complete translations must not trigger a warning'),
    window:{esusAPI:{idosellProductTexts:async request=>{calls.push(request);return {texts:{42:'Deutscher Artikel'},missing:[]};}}}
  });
  const order={productsResults:[{productId:42,productName:'Polski artykuł',productQuantity:3}]};
  await ensure(order,'de');
  assert.equal(calls.length,1);
  assert.equal(calls[0].language,'de');
  assert.equal(order.productsResults[0].documentNames.de,'Deutscher Artikel');
  assert.equal(order.productsResults[0].productName,'Polski artykuł');
  assert.equal(order.productsResults[0].productQuantity,3);
  await ensure(order);
  assert.equal(calls.length,1,'Ordinary Polish documents keep the original lookup behavior');
});
const dateUi=load('renderer/app/invoice-ui-pl.js',['displayInvoiceDate','parseInvoiceDate','translateDiagnostic','suggestedTaxReason','intraCommunityReason']);

test('Intra-community tax reason defaults only for the selected case and preserves custom text',()=>{
  const type='Innergemeinschaftliche Lieferung',standard=dateUi.intraCommunityReason;
  assert.match(standard,/§ 4 Nr\. 1 Buchst\. b.*§ 6a UStG/);
  assert.equal(dateUi.suggestedTaxReason(type,''),standard);
  assert.equal(dateUi.suggestedTaxReason(type,'  '),standard);
  assert.equal(dateUi.suggestedTaxReason(type,'Eigener Text'),'Eigener Text');
  assert.equal(dateUi.suggestedTaxReason('19 % Deutschland',standard),'');
  assert.equal(dateUi.suggestedTaxReason('19 % Deutschland','Eigener Text'),'Eigener Text');
  assert.equal(dateUi.suggestedTaxReason('', ''),'');
});
test('Invoice date entry uses dotted dates while preserving ISO and invalid input for validation',()=>{
  assert.equal(dateUi.displayInvoiceDate('2026-12-31'),'31.12.2026');
  assert.equal(dateUi.parseInvoiceDate(' 31.12.2026 '),'2026-12-31');
  assert.equal(dateUi.parseInvoiceDate('2026-12-31'),'2026-12-31');
  assert.equal(dateUi.parseInvoiceDate('31.02.2027'),'2027-02-31');
  assert.equal(dateUi.parseInvoiceDate(''),'');
  assert.match(dateUi.translateDiagnostic('Lieferdatum: bitte YYYY-MM-DD verwenden.'),/DD.MM.RRRR/);
});
function order() {
  return {orderId:'login',orderSerialNumber:55520,
    clientBillingAddress:{clientFirm:'Buyer GmbH',clientStreet:'Buyerstraße 1',clientZipCode:'10115',clientCity:'Berlin',clientCountryName:'Niemcy',clientNip:'DE111111111'},
    clientDeliveryAddress:{clientDeliveryAddressFirm:'Delivery GmbH',clientDeliveryAddressStreet:'Lieferstraße 2',clientDeliveryAddressZipCode:'20095',clientDeliveryAddressCity:'Hamburg',clientDeliveryAddressCountryName:'Niemcy'},
    productsResults:[
      {productName:'RAM',productQuantity:'3',productOrderPriceNet:'3986.90',productOrderPrice:'4744.41',productVat:'19'},
      {productName:'Cable',productQuantity:'7',productOrderPriceNet:'10.00',productOrderPrice:'11.90',productVat:'19'}],
    orderDetails:{orderDispatchDate:'2026-12-30 10:00:00',payments:{orderPaymentDays:0,orderCurrency:{currencyId:'EUR',orderProductsCost:'14316.53',orderDeliveryCost:'14.99',orderPayformCost:0,orderInsuranceCost:0}}}};
}
test('German documents multiply actual unit prices and include shipping exactly once', () => {
  const source = order(), before = JSON.stringify(source);
  for (const type of ['confirmation','invoice']) {
    const data = buildGermanOrderDocument(source,type);
    assert.equal(data.errors.length,0);
    assert.equal(data.rows.length,3);
    assert.equal(data.rows[0].net,11960.70);
    assert.equal(data.rows[0].gross,14233.23);
    assert.equal(data.rows[0].netPrice,'3986.90');
    assert.equal(data.rows[1].net,70);
    assert.equal(data.rows[2].net,12.60);
    assert.equal(data.net,12043.30);
    assert.equal(data.tax,2288.22);
    assert.equal(data.gross,14331.52);
    assert.equal(data.charges.some(([label]) => label === 'Versand'),false);
    const html = layout.buildBusinessDocumentHtml(data);
    assert.match(html,/Versandkosten/);
    assert.match(html,/Deutschland/);
    assert.equal(html.includes('Ihre USt-IdNr.'),type==='invoice');
    if(type==='invoice') assert.ok(html.indexOf('DE111111111') > html.indexOf('<div class="meta">'));
  }
  assert.equal(JSON.stringify(source),before);
});
test('Delivery notes use a different delivery recipient and never expose billing VAT or shipping', () => {
  const data = buildGermanOrderDocument(order(),'wz');
  assert.equal(data.recipient,'Delivery GmbH');
  assert.match(data.address,/Lieferstraße 2\n20095 Hamburg\nDeutschland/);
  assert.equal(data.buyerVatId,'');
  const html = layout.buildBusinessDocumentHtml(data);
  assert.ok(!html.includes('DE111111111') && !html.includes('Versandkosten'));
  const noDelivery=order();delete noDelivery.clientDeliveryAddress;
  const fallback=buildGermanOrderDocument(noDelivery,'wz');
  assert.equal(fallback.recipient,'Buyer GmbH');
  assert.match(fallback.address,/Buyerstraße 1\n10115 Berlin\nDeutschland/);
});
test('Local country translation handles codes and localized names without deleting unknown names', () => {
  for (const name of ['Niemcy','Germany','Deutschland','DE']) assert.equal(layout.germanCountryName(name),'Deutschland');
  assert.equal(layout.germanCountryName('Polska'),'Polen');
  assert.equal(layout.germanCountryName('Węgry'),'Ungarn');
  assert.equal(layout.germanCountryName('ignored','FR'),'Frankreich');
  assert.equal(layout.germanCountryName('Unbekannter Name'),'Unbekannter Name');
});
test('Missing order prices and mismatched totals prevent misleading printed documents', () => {
  for (const change of [s=>delete s.productsResults[0].productOrderPriceNet,s=>s.orderDetails.payments.orderCurrency.orderProductsCost='1']) {
    const source=order();change(source);
    const data=buildGermanOrderDocument(source,'confirmation');
    assert.ok(data.errors.length);
    assert.throws(()=>layout.buildBusinessDocumentHtml(data));
  }
});
test('Mixed VAT shipping requires explicit net/VAT and existing address overrides remain intact', () => {
  const source=order();source.productsResults[1].productVat='7';
  const blocked=buildGermanOrderDocument(source,'confirmation');
  assert.ok(blocked.errors.some(error=>error.includes('Versandkosten')));
  const reviewed=buildGermanOrderDocument(source,'confirmation',null,{shippingNet:'12.60',shippingVat:'19',address:'Manual address'});
  assert.equal(reviewed.errors.length,0);
  assert.equal(reviewed.address,'Manual address');
  assert.equal(reviewed.rows[2].net,12.60);
  const inconsistent=buildGermanOrderDocument(source,'confirmation',null,{shippingNet:'1',shippingVat:'19'});
  assert.ok(inconsistent.errors.length);
  assert.throws(()=>layout.buildBusinessDocumentHtml(inconsistent));
});
test('Decimal money operations preserve half-cent cases and multi-quantity precision', () => {
  assert.equal(layout.lineMoney('1.005'),1.01);
  assert.equal(layout.lineMoney('98.75666667','6'),592.54);
  assert.equal(layout.lineMoney('14.99','100','119'),12.60);
  assert.equal(layout.lineMoney('1','100','119'),0.84);
  assert.equal(layout.lineMoney('30','100','119'),25.21);
  assert.equal(layout.lineMoney(''),null);
});
test('Explicit IdoSell net mode uses position VAT, gross mode preserves gross unit arithmetic', () => {
  const source=order();source.productsResults=[{productName:'RAM',productQuantity:'3',productOrderPriceNet:'140.87',productOrderPrice:'167.64',productVat:'19'}];
  const payment=source.orderDetails.payments;
  payment.orderWorthCalculateType='net';
  payment.orderCurrency.orderProductsCost='502.91';
  payment.orderCurrency.orderDeliveryCost=0;
  let data=buildGermanOrderDocument(source,'confirmation');
  assert.equal(data.errors.length,0);
  assert.equal(data.net,422.61);assert.equal(data.tax,80.30);assert.equal(data.gross,502.91);
  payment.orderWorthCalculateType='gross';payment.orderCurrency.orderProductsCost='502.92';
  data=buildGermanOrderDocument(source,'confirmation');
  assert.equal(data.errors.length,0);assert.equal(data.gross,502.92);assert.equal(data.rows[0].gross,502.92);
});
test('Invoice metadata uses order-based numbering, explicit issue date and actual dispatch', () => {
  const source=order();source.orderDetails.payments.orderPaymentDays=14;
  const data=buildGermanOrderDocument(source,'invoice',null,{date:'2027-01-01'});
  assert.equal(data.number,'RE-DE-55520');
  assert.equal(data.deliveryDate,'2026-12-30');
  assert.equal(data.dueDate,'2027-01-15');
  assert.equal(layout.invoiceDueDate('2026-12-31',0),'2026-12-31');
  assert.equal(layout.invoiceDueDate('2026-12-31',1),'2027-01-01');
  assert.equal(layout.invoiceDueDate('2026-12-31',undefined),'');
  assert.equal(layout.invoiceDate('0000-00-00'),'');
  assert.equal(layout.invoiceDate('2026-02-31'),'');
  const fields=layout.documentFieldsMarkup(data,'invoice');
  assert.ok(!fields.includes('data-document-field="servicePeriod"'));
  assert.match(fields,/Lieferdatum \*/);
  assert.ok(!layout.buildBusinessDocumentHtml(data).includes('Rechnung login'));
  const invoiceHtml=layout.buildBusinessDocumentHtml({...data,contact:'Personal Test'});
  assert.match(invoiceHtml,/Mit freundlichen Grüßen<br>Ihr ESUS IT Team/);
  assert.ok(!invoiceHtml.includes('Personal Test'));
  assert.ok(!invoiceHtml.slice(invoiceHtml.indexOf('<div class="meta">'),invoiceHtml.indexOf('<h1>')).includes('Fällig am:'));
  assert.match(invoiceHtml,/\.seller\{[^}]*color:#000/);
  const confirmation=buildGermanOrderDocument(source,'confirmation',null,{contact:'Personal Test'});
  assert.match(layout.buildBusinessDocumentHtml(confirmation),/Mit freundlichen Grüßen<br>Personal Test/);
  assert.equal(buildGermanOrderDocument(source,'invoice',null,{number:'login'}).number,'RE-DE-55520');
  assert.equal(buildGermanOrderDocument(source,'invoice',null,{number:'FV/7/DE/2610'}).number,'FV/7/DE/2610');
  delete source.orderDetails.orderDispatchDate;
  const missing=buildGermanOrderDocument(source,'invoice');
  assert.equal(missing.deliveryDate,missing.date);
  assert.ok(!missing.errors.some(error=>error.includes('Lieferdatum')));
  const cleared=buildGermanOrderDocument(source,'invoice',null,{deliveryDate:''});
  assert.ok(cleared.errors.some(error=>error.includes('Lieferdatum')));
  assert.throws(()=>layout.buildBusinessDocumentHtml(cleared));
});

test('Invoice due date follows payment text, with no due label for confirmed full payment',()=>{
  const source=order();source.orderDetails.payments.orderPaymentType='tradecredit';
  const unpaid=buildGermanOrderDocument(source,'invoice');
  assert.match(layout.buildBusinessDocumentHtml(unpaid),/Zahlung: Kauf auf Rechnung – fällig am/);
  const payment={prepaidId:1,paymentStatus:'y',paymentType:'payment',paymentValue:unpaid.gross,currencyId:'EUR'};
  source.orderDetails.prepaids=[{...payment,prepaidId:2,paymentStatus:'c'},payment,{...payment}];
  const paid=buildGermanOrderDocument(source,'invoice');
  assert.equal(paid.payable,0);
  assert.ok(!layout.buildBusinessDocumentHtml(paid).includes('fällig am'));
  source.orderDetails.prepaids.push({...payment,prepaidId:3,paymentType:'repayment',paymentValue:'20.00'});
  const partial=buildGermanOrderDocument(source,'invoice');
  assert.equal(partial.payable,20);
  assert.match(layout.buildBusinessDocumentHtml(partial),/Zahlung: Kauf auf Rechnung – fällig am/);
  assert.equal(layout.confirmedOrderPaid([{...payment,paymentStatus:'unknown'}],'EUR'),null);
  assert.equal(layout.confirmedOrderPaid([{...payment,currencyId:'PLN'}],'EUR'),null);
});
