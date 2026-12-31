import copy
from datetime import date, timedelta
import tempfile
import unittest
from pathlib import Path
from bridge import dispatch
from checks import inspect_invoice
from model import Invoice
from zugferd import build_cii, validate_cii
from importer import import_pdf


def order():
    return {"orderId":"customer_login","orderSerialNumber":54321,
        "clientResult":{"clientBillingAddress":{"clientFirm":"Kunde GmbH","clientStreet":"Teststraße 1","clientZipCode":"10317","clientCity":"Berlin","clientCountryId":"DE","clientEmail":"kunde@example.org"}},
        "productsResults":[{"productId":42,"productName":"Polska nazwa","documentNames":{"de":"Deutscher Name"},"productQuantity":"3","productOrderPriceNet":"100.00","productOrderPrice":"119.00","productVat":"19.00"}],
        "orderDetails":{"prepaids":[],"payments":{"orderPaymentType":"prepaid","orderCurrency":{"currencyId":"EUR","orderProductsCost":"357.00","orderDeliveryCost":0,"orderPayformCost":0,"orderInsuranceCost":0}}}}


class OrderImportTests(unittest.TestCase):
    def test_invoice_metadata_uses_order_serial_today_and_actual_dispatch(self):
        source=order()
        source["orderDetails"].update(orderAddDate="2020-01-01 10:00:00",orderDispatchDate="2026-12-30 11:00:00")
        source["orderDetails"]["payments"]["orderPaymentDays"]=14
        result=self.draft(source)
        self.assertEqual("RE-DE-54321",result["number"])
        self.assertNotIn("customer_login",result["number"])
        self.assertEqual(date.today().isoformat(),result["issue_date"])
        self.assertEqual("2026-12-30",result["delivery_date"])
        self.assertEqual((date.today()+timedelta(days=14)).isoformat(),result["due_date"])
        source["orderDetails"]["payments"]["orderPaymentDays"]=0
        source["orderDetails"]["orderDispatchDate"]="0000-00-00 00:00:00"
        result=self.draft(source)
        self.assertEqual(date.today().isoformat(),result["due_date"])
        self.assertEqual(date.today().isoformat(),result["delivery_date"])
        del source["orderSerialNumber"]
        self.assertEqual("",self.draft(source)["number"])

    def test_paid_balance_requires_confirmed_same_currency_transactions(self):
        source=order()
        self.assertEqual(("0.00","357.00"),(self.draft(source)["paid"],self.draft(source)["payable"]))
        payment=dict(prepaidId=1,paymentStatus="processed",paymentType="payment",paymentValue="100",currencyId="EUR")
        refund=dict(prepaidId=2,paymentStatus="processed",paymentType="repayment",paymentValue="20",currencyId="EUR")
        source["orderDetails"]["prepaids"]=[payment,copy.deepcopy(payment),refund,dict(payment,paymentStatus="pending",paymentValue="500")]
        result=self.draft(source)
        self.assertEqual(("80.00","277.00"),(result["paid"],result["payable"]))
        for change in (dict(currencyId="PLN"),dict(paymentStatus="unknown"),dict(paymentValue="NaN")):
            source["orderDetails"]["prepaids"]=[dict(payment,**change)]
            result=self.draft(source)
            self.assertEqual(("",""),(result["paid"],result["payable"]))
        del source["orderDetails"]["prepaids"]
        self.assertEqual("",self.draft(source)["paid"])

    def test_orders_api_unbooked_payment_is_not_a_receipt(self):
        source=order()
        source["orderDetails"]["prepaids"]=[dict(prepaidId=1,paymentStatus="n",
            paymentType="payment",paymentValue="357.00",currencyId="EUR")]
        result=self.draft(source)
        self.assertEqual(("0.00","357.00"),(result["paid"],result["payable"]))
        self.assertEqual(date.today().isoformat(),result["delivery_date"])

    def test_booked_paypal_receipt_sets_method_paid_and_zero_balance(self):
        source=order()
        payment=dict(prepaidId=1,paymentStatus="y",payformName="PayPal",
            paymentType="payment",paymentValue="357.00",currencyId="EUR")
        source["orderDetails"]["prepaids"]=[payment]
        result=self.draft(source)
        self.assertEqual(("68","PayPal","357.00","0.00"),
            tuple(result[field] for field in ("payment_code","payment_text","paid","payable")))
        payment["paymentStatus"]="n"
        result=self.draft(source)
        self.assertEqual(("68","0.00","357.00"),tuple(result[field] for field in ("payment_code","paid","payable")))
        payment["paymentStatus"]="unknown"
        result=self.draft(source)
        self.assertEqual(("","",""),tuple(result[field] for field in ("payment_code","paid","payable")))

    def test_payment_retries_klarna_bank_partial_and_refunds(self):
        for method,code,label in [("Klarna","68","Klarna"),("PayPal","68","PayPal"),("Przelew","30","Vorkasse (Überweisung)")]:
            with self.subTest(method=method):
                source=order()
                payment=dict(prepaidId=1,paymentStatus="y",payformName=method,
                    paymentType="payment",paymentValue="100",currencyId="EUR")
                source["orderDetails"]["prepaids"]=[dict(payment,prepaidId=2,paymentStatus="c",paymentValue="357"),payment,
                    dict(payment,prepaidId=3,paymentType="repayment",paymentValue="20")]
                result=self.draft(source)
                self.assertEqual((code,label,"80.00","277.00"),
                    tuple(result[key] for key in ("payment_code","payment_text","paid","payable")))
        source=order()
        source["orderDetails"]["payments"]["orderPaymentType"]="tradecredit"
        self.assertEqual("Kauf auf Rechnung",self.draft(source)["payment_text"])

    def test_ambiguous_fee_tax_is_left_for_review(self):
        for vat_exists, explicit in [("p",None),("n",None),("y",0)]:
            source=order()
            payment=source["orderDetails"]["payments"]
            payment["orderVatExists"]=vat_exists
            payment["orderCurrency"]["orderDeliveryCost"]="14.99"
            if explicit is not None:
                payment["orderBaseCurrency"]={"orderDeliveryVat":explicit}
            result=self.draft(source)
            self.assertEqual("",result["lines"][-1]["net_amount"])
            self.assertEqual("",result["net_total"])

    def test_domestic_order_is_reviewable_without_missing_amounts(self):
        source=order()
        source["productsResults"][0].update(productOrderPriceNet="140.87",productOrderPrice="167.64")
        source["orderDetails"]["orderDispatchDate"]="2026-12-30 10:00:00"
        payment=source["orderDetails"]["payments"]
        payment.update(orderWorthCalculateType="net",orderPaymentDays=0)
        payment["orderCurrency"].update(orderProductsCost="502.91",orderDeliveryCost="14.99")
        result=self.draft(source)
        self.assertEqual(("435.21","82.69","517.90","0.00","517.90"),
            tuple(result[field] for field in ("net_total","tax_total","gross_total","paid","payable")))
        result.update(payment_code="58",buyer_reference="TEST")
        self.assertEqual([],inspect_invoice(Invoice.from_dict(result)))
        self.assertFalse(validate_cii(build_cii(Invoice.from_dict(result))).errors)

    def test_explicit_net_calculation_uses_position_vat_not_rounded_gross_unit(self):
        source=order()
        source["productsResults"][0].update(productOrderPriceNet="140.87",productOrderPrice="167.64")
        payment=source["orderDetails"]["payments"]
        payment["orderWorthCalculateType"]="net"
        payment["orderCurrency"]["orderProductsCost"]="502.91"
        result=self.draft(source)
        line=result["lines"][0]
        self.assertEqual(("140.87","422.61","80.30","502.91","167.64"),
            (line["net_price"],line["net_amount"],line["tax_amount"],line["gross_amount"],line["source_gross_price"]))
        self.assertEqual(("422.61","80.30","502.91"),(result["net_total"],result["tax_total"],result["gross_total"]))
        payment["orderWorthCalculateType"]="gross"
        payment["orderCurrency"]["orderProductsCost"]="502.92"
        self.assertEqual("502.92",self.draft(source)["lines"][0]["gross_amount"])

    def test_real_pdf_and_order_agree_on_multiple_lines_and_quantities(self):
        from reportlab.pdfgen import canvas
        from reportlab.platypus import Table, TableStyle
        from reportlab.lib import colors
        source = order()
        source["productsResults"] = [
            dict(productName="RAM", productQuantity="3", productOrderPriceNet="3986.90", productOrderPrice="4744.41", productVat="19"),
            dict(productName="Cable", productQuantity="7", productOrderPriceNet="10.00", productOrderPrice="11.90", productVat="19")]
        source["orderDetails"]["payments"]["orderCurrency"].update(orderProductsCost="14316.53", orderDeliveryCost="30.00")
        draft = Invoice.from_dict(self.draft(source))
        # Gross-only order fees still require explicit review, not guessed VAT.
        fee = draft.lines[-1]
        self.assertEqual("25.21", fee.net_amount)
        fee.net_price = fee.net_amount = "25.21"
        fee.tax_rate, fee.tax_amount = "19", "4.79"
        draft.net_total, draft.tax_total = "12055.91", "2290.62"
        with tempfile.TemporaryDirectory() as directory:
            filename = Path(directory)/"source.pdf"
            pdf = canvas.Canvas(str(filename), pagesize=(680,842))
            for x,y,value in [(20,815,"IdoSell"),(20,795,"Rechnungsnummer FV/99/DE/2610"),
                (20,775,"Lieferdatum: 2026-10-29"),(20,755,"Verkaufsdatum: 2026-10-28"),
                (20,725,"Verkäufer"),(360,725,"Käufer"),
                (20,705,"Seller GmbH"),(20,685,"Teststrasse 1"),(20,665,"15306 Vierlinden"),
                (360,705,"Buyer GmbH"),(360,685,"Teststrasse 2"),(360,665,"52074 Aachen"),
                (20,625,"IBAN: DE89370400440532013000"),
                (20,605,"Zahlungsfrist: 2026-11-12"),
                (20,345,"Bezahlt: 0,00 €"),(20,325,"Restzahlung: 14 346,53 €")]:
                pdf.drawString(x,y,value)
            rows = [["Pos", "Beschreibung", "Bruttopreis", "Menge", "Netto", "VAT", "Steuer", "Brutto"],
                ["1","RAM","4 744,41 €","3 Stk.","11 960,70 €","19%","2 272,53 €","14 233,23 €"],
                ["2","Cable","11,90 €","7 Stk.","70,00 €","19%","13,30 €","83,30 €"],
                ["3","Versandkosten","30,00 €","1 Stk.","25,21 €","19%","4,79 €","30,00 €"],
                ["","","","Summe","12 055,91 €","- - -","2 290,62 €","14 346,53 €"]]
            table = Table(rows,colWidths=[20,140,80,45,80,40,80,85],rowHeights=22)
            table.setStyle(TableStyle([("GRID",(0,0),(-1,-1),0.5,colors.black),("FONTSIZE",(0,0),(-1,-1),9)]))
            table.wrapOn(pdf,670,200);table.drawOn(pdf,5,400);pdf.save()
            imported = import_pdf(str(filename))
            for field in ("net_total","tax_total","gross_total"):
                self.assertEqual(getattr(imported,field),getattr(draft,field),field)
            self.assertEqual(3,len(imported.lines))
            for left,right in zip(imported.lines,draft.lines):
                for field in ("quantity","net_price","net_amount","tax_rate","tax_amount","gross_amount","source_gross_price"):
                    from decimal import Decimal
                    self.assertEqual(Decimal(getattr(left,field)),Decimal(getattr(right,field)),field)
            draft.number,draft.issue_date,draft.delivery_date,draft.due_date = "TEST-99","2026-10-29","2026-10-29","2026-11-12"
            draft.payment_code,draft.paid,draft.payable,draft.buyer_reference = "58","0.00",draft.gross_total,"TEST"
            self.assertEqual([],inspect_invoice(draft))
            self.assertFalse(validate_cii(build_cii(draft)).errors)
            # Validate both full export formats from the reconciled order draft.
            for target,extension in [("XRechnung","xml"),("ZUGFeRD EN16931","pdf")]:
                result = dispatch(dict(action="export",dataDir=directory,invoice=draft.to_dict(),
                    path=str(Path(directory)/("reviewed."+extension)),target=target,language="de"))
                self.assertTrue(result["valid"],result)

    def draft(self, source=None):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as directory:
            return dispatch({"action":"importOrder","dataDir":directory,"order":source or order(),"language":"de","purchaseOrder":"PO-42"})

    def test_order_is_only_a_draft_and_source_is_unchanged(self):
        original=order(); before=copy.deepcopy(original)
        result=self.draft(original)
        self.assertEqual(before,original)
        self.assertEqual("RE-DE-54321",result["number"])
        self.assertEqual(date.today().isoformat(),result["issue_date"])
        self.assertEqual(date.today().isoformat(),result["delivery_date"])
        self.assertEqual("",result["payment_code"])
        self.assertEqual("0.00",result["paid"])
        self.assertEqual("",result["source_file"])
        self.assertEqual("54321",result["source_order"])
        self.assertEqual("PO-42",result["purchase_order"])
        self.assertEqual("verkauf@esus-it.de",result["seller"]["endpoint"])
        self.assertEqual("Deutscher Name",result["lines"][0]["description"])
        self.assertEqual(("300.00","57.00","357.00"),(result["net_total"],result["tax_total"],result["gross_total"]))
        self.assertTrue(inspect_invoice(Invoice.from_dict(result)))

    def test_domestic_shipping_completes_net_vat_and_totals(self):
        source=order();source["orderDetails"]["payments"]["orderCurrency"]["orderDeliveryCost"]="5.95"
        result=self.draft(source)
        fee=result["lines"][-1]
        self.assertEqual("5.95",fee["gross_amount"])
        self.assertEqual("5.00",fee["net_amount"])
        self.assertEqual("19",fee["tax_rate"])
        self.assertEqual("362.95",result["gross_total"])
        self.assertEqual("305.00",result["net_total"])
        self.assertEqual("57.95",result["tax_total"])
        self.assertEqual("362.95",result["payable"])

    def test_rounding_and_discount_mismatch_are_visible(self):
        source=order();source["productsResults"][0].update(productOrderPriceNet="98.75666667",productOrderPrice="117.52")
        source["orderDetails"]["payments"]["orderCurrency"]["orderProductsCost"]="340.00"
        result=self.draft(source)
        self.assertEqual("98.75666667",result["lines"][0]["net_price"])
        self.assertEqual("296.27",result["lines"][0]["net_amount"])
        self.assertEqual("340.00",result["gross_total"])
        self.assertTrue(any("rabaty" in note for note in result["import_notes"]))

    def test_missing_order_price_does_not_use_catalog_price(self):
        source=order();del source["productsResults"][0]["productOrderPriceNet"]
        source["productsResults"][0]["productPanelPriceNet"]="999"
        result=self.draft(source)
        self.assertEqual("",result["lines"][0]["net_price"])
        self.assertEqual("",result["net_total"])

    def test_zero_tax_does_not_automatically_mean_intra_community(self):
        source=order();source["productsResults"][0]["productVat"]="0"
        source["clientResult"]["clientBillingAddress"]["clientCountryId"]="PL"
        self.assertEqual("",self.draft(source)["tax_case"])

    def test_reviewed_draft_uses_existing_official_validation(self):
        result=self.draft()
        result.update(number="TEST-IAI-1",issue_date="2026-10-28",delivery_date="2026-10-27",due_date="2026-11-11",payment_code="58",paid="0.00",payable="357.00",buyer_reference="TEST")
        invoice=Invoice.from_dict(result)
        self.assertEqual([],inspect_invoice(invoice))
        self.assertFalse(validate_cii(build_cii(invoice)).errors)
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as directory:
            checked=dispatch({"action":"check","dataDir":directory,"invoice":result,"target":"XRechnung"})
            self.assertTrue(checked["valid"],checked)

if __name__=="__main__": unittest.main()
