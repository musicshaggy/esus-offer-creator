"""Read-only IdoSell order to reviewable invoice draft. Never issue an invoice here."""
from decimal import Decimal, InvalidOperation
from datetime import date, timedelta
import json
import re
from model import Invoice, Party, Line, money, number
from address_lookup import country_name, infer_country


def decimal(value):
    if value is None or value == "":
        return None
    try:
        result = Decimal(str(value))
        return result if result.is_finite() else None
    except InvalidOperation:
        return None


def text(value):
    return "" if value is None else format(value,"f") if isinstance(value,Decimal) else str(value).strip()


def suggested_invoice_number(serial):
    """One final invoice per globally unique shop order; no workstation counter."""
    from pdf_layout import assets
    serial=text(serial)
    if not re.fullmatch(r"[1-9]\d*",serial):
        return ""
    config=json.loads((assets()/"document-design.json").read_text(encoding="utf-8"))
    return config["invoiceNumberPrefix"]+"-"+serial


def api_date(value):
    value=text(value)[:10]
    try:
        return date.fromisoformat(value).isoformat()
    except ValueError:
        return ""


def confirmed_paid(prepaids, currency):
    """Only explicitly processed payments in the invoice currency are receipts."""
    if not isinstance(prepaids,list):
        return None
    total=Decimal(0)
    seen={}
    for payment in prepaids:
        if not isinstance(payment,dict):
            return None
        status=text(payment.get("paymentStatus")).lower()
        # Orders API uses `n` for an unbooked payment (verified against its
        # payment_new event). It is not a receipt, even if a separate payment
        # endpoint labels the transaction itself "processed".
        if status in ("pending","cancelled","n","c"):
            continue
        # The Orders endpoint marks booked receipts with `y`; the separate
        # Payments endpoint's status uses a different lifecycle.
        if status not in ("processed","y"):
            return None
        kind=payment.get("paymentType")
        if kind=="fee":
            continue
        value=decimal(payment.get("paymentValue"))
        if kind not in ("payment","advance","repayment") or value is None or value<0 or text(payment.get("currencyId"))!=currency:
            return None
        identifier=text(payment.get("prepaidId") or payment.get("paymentNumber"))
        if not identifier:
            return None
        record=(kind,value,currency)
        if identifier in seen:
            if seen[identifier]!=record:
                return None
            continue
        seen[identifier]=record
        total+=(-value if kind=="repayment" else value)
    return total if total>=0 else None


def order_invoice(order, language, seller_profile):
    if not isinstance(order, dict):
        raise ValueError("Nieprawidłowe dane zamówienia IdoSell.")
    inv = Invoice(tax_case="")
    inv.seller = Party(**seller_profile["seller"])
    for key in ("iban", "contact_name", "contact_phone", "contact_email"):
        setattr(inv, key, seller_profile[key])
    inv.import_notes = [
        "Import z zamówienia IdoSell: to wersja robocza, a nie wystawiona faktura.",
        "Numer RE-DE to propozycja dla jednej faktury końcowej na zamówienie. Jeżeli faktura już istnieje, użyj jej numeru; nie wystawiaj drugiej.",
        "Data wystawienia to dzisiejsza data tworzenia nowej faktury; potwierdź ją przed wystawieniem.",
        "Potwierdź metodę płatności, kwotę zapłaconą i pozostałą do zapłaty; typ przedpłaty nie potwierdza wpłaty.",
        "Uzupełnij termin płatności i referencję nabywcy / Leitweg-ID, jeśli są wymagane.",
    ]
    details = order.get("orderDetails") or {}
    inv.source_order=text(order.get("orderSerialNumber"))
    inv.number=suggested_invoice_number(inv.source_order)
    inv.issue_date=date.today().isoformat()
    dispatch_date=api_date(details.get("orderDispatchDate"))
    inv.delivery_date=dispatch_date or date.today().isoformat()
    inv.sales_date=api_date(details.get("purchaseDate"))
    inv.import_notes.append("Data dostawy pochodzi z daty wysyłki IdoSell; sprawdź." if dispatch_date else
        "Brak daty wysyłki w IdoSell. Data dostawy: dzisiejsza data zgodnie z wystawianiem faktury w dniu wysyłki; potwierdź lub zmień.")
    client = order.get("clientResult") or details.get("clientResult") or {}
    billing = client.get("clientBillingAddress") or order.get("clientBillingAddress") or {}
    inv.buyer = Party(
        name=text(billing.get("clientFirm")) or " ".join(filter(None, [text(billing.get("clientFirstName")), text(billing.get("clientLastName"))])),
        street=text(billing.get("clientStreet")), postcode=text(billing.get("clientZipCode")),
        city=text(billing.get("clientCity")), vat_id=text(billing.get("clientNip") or billing.get("clientVatId")),
        endpoint=text(billing.get("clientEmail") or (client.get("clientAccount") or {}).get("clientEmail")),
    )
    code=text(billing.get("clientCountryId")).upper()
    inv.buyer.country = code if len(code)==2 and code.isalpha() else country_name(text(billing.get("clientCountryName")))
    if not inv.buyer.country:
        inv.buyer.country, note = infer_country(inv.buyer)
        inv.import_notes.append(note)
    delivery = client.get("clientDeliveryAddress") or order.get("clientDeliveryAddress") or {}
    inv.delivery_country=text(delivery.get("clientDeliveryAddressCountryId")).upper()
    if len(inv.delivery_country)!=2:
        inv.delivery_country=country_name(text(delivery.get("clientDeliveryAddressCountryName")))
    inv.delivery_street=text(delivery.get("clientDeliveryAddressStreet"))
    inv.delivery_postcode=text(delivery.get("clientDeliveryAddressZipCode"))
    inv.delivery_city=text(delivery.get("clientDeliveryAddressCity"))
    inv.remarks=text(details.get("clientNoteToOrder"))
    payment=details.get("payments") or {}
    days=payment.get("orderPaymentDays")
    if isinstance(days,int) and not isinstance(days,bool) and days>=0:
        try:
            inv.due_date=(date.fromisoformat(inv.issue_date)+timedelta(days=days)).isoformat()
            inv.import_notes.append("Termin płatności: data wystawienia + liczba dni z IdoSell; sprawdź warunki umowy.")
        except OverflowError:
            pass
    calculation_type=payment.get("orderWorthCalculateType")
    currency=payment.get("orderCurrency") or {}
    inv.currency=text(currency.get("currencyId"))
    inv.payment_text={"tradecredit":"Kauf auf Rechnung","prepaid":"Vorkasse","cash_on_delivery":"Nachnahme"}.get(payment.get("orderPaymentType"),text(payment.get("orderPaymentType")))
    products=order.get("productsResults") or details.get("productsResults") or []
    if not isinstance(products,list) or not products:
        raise ValueError("Zamówienie nie zawiera pozycji do importu.")
    for index, product in enumerate(products,1):
        qty=decimal(product.get("productQuantity"))
        net_price=decimal(product.get("productOrderPriceNet"))
        gross_price=decimal(product.get("productOrderPrice"))
        net=qty*net_price if qty is not None and net_price is not None else None
        gross=qty*gross_price if qty is not None and gross_price is not None else None
        net=Decimal(money(net)) if net is not None else None
        gross=Decimal(money(gross)) if gross is not None else None
        rate=decimal(product.get("productVat"))
        # Net-based orders round VAT on the position, not on each gross unit.
        # The API's displayed gross unit price may already be rounded to cents.
        if calculation_type == "net" and net is not None and rate is not None:
            gross=net+Decimal(money(net*rate/100))
        name=(product.get("documentNames") or {}).get(language) or product.get("productName") or ""
        inv.lines.append(Line(identifier=str(index), description=text(name), quantity=text(qty),
            net_price=text(net_price), net_amount=money(net) if net is not None else "",
            gross_amount=money(gross) if gross is not None else "", source_gross_price=text(gross_price),
            tax_rate=text(rate), tax_amount=money(gross-net) if net is not None and gross is not None else ""))
        if None in (qty,net_price,gross_price,rate):
            inv.import_notes.append(f"Pozycja {index}: brak danych ceny zamówienia / VAT. Uzupełnij, nie zastosowano ceny katalogowej.")
    rates={decimal(line.tax_rate) for line in inv.lines}
    domestic= rates=={Decimal("19")} and inv.buyer.country=="DE" and payment.get("orderVatExists") not in ("n","p")
    if domestic:
        inv.tax_case="19 % Deutschland"
    else:
        inv.import_notes.append("Potwierdź sposób opodatkowania. Stawka 0% nie oznacza automatycznie dostawy wewnątrzwspólnotowej.")
    # Domestic ancillary charges follow the single goods VAT rate; mixed/unknown
    # taxation remains incomplete for review rather than silently assumed.
    charges=[]
    fees_complete=True
    base=payment.get("orderBaseCurrency") or {}
    for key,label,vat_key in [("orderDeliveryCost","Versandkosten","orderDeliveryVat"),("orderPayformCost","Zahlungsgebühr","orderPayformVat"),("orderInsuranceCost","Versicherung","orderInsuranceVat")]:
        value=decimal(currency.get(key))
        if value is None:
            fees_complete=False
            inv.import_notes.append(f"Brak kwoty {label} w danych zamówienia; sprawdź dopłaty.")
        elif value != 0:
            charges.append(value)
            carrier=text((details.get("dispatch") or {}).get("courierName")) if key=="orderDeliveryCost" else ""
            line=Line(identifier=str(len(inv.lines)+1),description=" ".join(filter(None,[label,carrier])),quantity="1",gross_amount=money(value),source_gross_price=money(value))
            explicit_rate=decimal(base.get(vat_key))
            if domestic and value>=0 and (explicit_rate is None or explicit_rate==Decimal("19")):
                line.net_price=line.net_amount=money(value/Decimal("1.19"))
                line.tax_rate="19"
                line.tax_amount=money(value-number(line.net_amount))
                inv.import_notes.append(f"{label}: netto i VAT wyliczono z brutto dla krajowej sprzedaży 19%; sprawdź.")
            else:
                inv.import_notes.append(f"{label}: przejęto brutto; uzupełnij netto i VAT, opodatkowanie nie jest jednoznaczne.")
            inv.lines.append(line)
    def total(field):
        values=[decimal(getattr(line,field)) for line in inv.lines]
        return money(sum(values,Decimal(0))) if all(value is not None for value in values) else ""
    inv.net_total=total("net_amount") if fees_complete else ""
    inv.tax_total=total("tax_amount") if fees_complete else ""
    product_total=decimal(currency.get("orderProductsCost"))
    inv.gross_total=money(product_total+sum(charges,Decimal(0))) if product_total is not None and fees_complete else ""
    if inv.gross_total and total("gross_amount") != inv.gross_total:
        inv.import_notes.append("Suma pozycji nie odpowiada sumie IdoSell. Sprawdź rabaty, dopłaty i zaokrąglenia; niczego nie skorygowano automatycznie.")
    prepaids=details.get("prepaids")
    if isinstance(prepaids,list):
        methods={text(entry.get("payformName")).casefold() for entry in prepaids
                 if isinstance(entry,dict) and entry.get("paymentType") in ("payment","advance")
                 and text(entry.get("paymentStatus")).lower() in ("n","y","pending","processed")
                 and decimal(entry.get("paymentValue")) is not None and decimal(entry.get("paymentValue"))>0
                 and text(entry.get("currencyId"))==inv.currency}
        if len(methods)==1 and methods <= {"paypal","klarna"}:
            inv.payment_code,inv.payment_text="68",{"paypal":"PayPal","klarna":"Klarna"}[methods.pop()]
        elif methods=={"przelew"}:
            inv.payment_code="30"
            inv.payment_text="Vorkasse (Überweisung)" if payment.get("orderPaymentType")=="prepaid" else "Überweisung"
    paid=confirmed_paid(prepaids,inv.currency)
    if paid is not None:
        inv.paid=money(paid)
        if inv.gross_total and paid<=number(inv.gross_total):
            inv.payable=money(number(inv.gross_total)-paid)
    if not inv.paid or not inv.payable:
        inv.import_notes.append("Brak jednoznacznego rozliczenia wpłat lub nadpłata: potwierdź kwotę zapłaconą i pozostałą. Vorkasse nie potwierdza wpłaty.")
    return inv
