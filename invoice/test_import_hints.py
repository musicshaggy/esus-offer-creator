"""Regression checks for conservative offline import suggestions."""
import unittest
import tempfile
from pathlib import Path
from datetime import date
from unittest.mock import MagicMock, Mock, patch

from address_lookup import infer_country
from importer import ImportProblem, amount, barcode_email, import_pdf, party_from_lines
from model import Party


class ImportHintsTest(unittest.TestCase):
    def test_amount_preserves_grouped_digits(self):
        examples = {
            "0,00 €": "0.00", "15,00": "15.00", "11960,70 €": "11960.70",
            "11 960,70 €": "11960.70", "2 272,53 €": "2272.53",
            "14 233,23 €": "14233.23", "4 744,41 €": "4744.41",
            "11\u00a0960,70 €": "11960.70", "11\u202f960,70 €": "11960.70",
            "11\u2009960,70 €": "11960.70", "11\n960,70 €": "11960.70",
            "11.960,70 €": "11960.70", "1 234 567,89 €": "1234567.89",
            "1.234.567,89 €": "1234567.89", "-11 960,70 €": "-11960.70",
        }
        for source, expected in examples.items():
            with self.subTest(source=source):
                self.assertEqual(expected, amount(source))

    def test_amount_rejects_partial_or_ambiguous_values(self):
        for source in (None, "", "11 96,70 €", "11.96,70 €", "1.234 567,89 €",
                       "11 960,700 €", "11 960,70 € 2,00 €", "USD 11 960,70", "abc960,70"):
            with self.subTest(source=source):
                with self.assertRaises(ImportProblem):
                    amount(source)

    def test_complete_import_preserves_large_prices_and_totals(self):
        self.import_grouped_amounts()

    def test_net_price_invoice_with_discount_column_preserves_position_values(self):
        self.import_grouped_amounts(net_based=True)

    def test_proforma_uses_new_invoice_number_and_preserves_source_payment_date(self):
        invoice=self.import_grouped_amounts(net_based=True,proforma=True)
        self.assertEqual("RE-DE-56280",invoice.number)
        self.assertEqual("56280",invoice.source_order)
        self.assertEqual(date.today().isoformat(),invoice.issue_date)
        self.assertEqual(date.today().isoformat(),invoice.delivery_date)
        self.assertTrue(any("Brak daty dostawy" in note for note in invoice.import_notes))
        self.assertEqual("2026-11-12",invoice.due_date)
        self.assertTrue(any("Proforma" in note for note in invoice.import_notes))

    def test_invoice_keeps_its_original_number_and_explicit_issued_date(self):
        invoice=self.import_grouped_amounts(issued="2026-10-30")
        self.assertEqual("FV/1/DE/2610",invoice.number)
        self.assertEqual("2026-10-30",invoice.issue_date)
        self.assertEqual("2026-10-29",invoice.delivery_date)

    def test_ambiguous_proforma_order_number_is_rejected(self):
        with self.assertRaises(ImportProblem):
            self.import_grouped_amounts(proforma=True,ambiguous=True)

    def import_grouped_amounts(self, net_based=False,proforma=False,issued=None,ambiguous=False):
        page = Mock(width=600)
        page.extract_text.return_value = (
            "IdoSell\nRechnungsnummer FV/1/DE/2610\nLieferdatum: 2026-10-29\n"
            "Verkaufsdatum: 2026-10-28\nZahlungsfrist: 2026-11-12\n"
            "Bezahlt: 0,00 €\nRestzahlung: 14\u00a0248,23 €\n"
        )
        page.extract_words.return_value = [
            {"text": "Verkäufer", "bottom": 20}, {"text": "IBAN:", "top": 80}]
        page.crop.side_effect = [
            Mock(extract_text=lambda: "Seller GmbH\nTeststraße 1\n15306 Vierlinden\nDE"),
            Mock(extract_text=lambda: "Buyer GmbH\nTeststraße 2\n52074 Aachen\nDE")]
        page.extract_tables.return_value = [[
            ["", "Beschreibung", "Bruttopreis", "Menge", "Netto", "VAT", "Steuer", "Brutto"],
            ["1", "Testartikel", "4\u202f744,41 €", "3 Stk.", "11\u00a0960,70 €", "19%", "2 272,53 €", "14 233,23 €"],
            ["2", "Versandkosten", "15,00 €", "1 Stk.", "12,61 €", "19%", "2,39 €", "15,00 €"],
            [None, None, None, "Insgesamt:", "11 973,31 €", "- - -", "2 274,92 €", "14 248,23 €"]]]
        if issued:
            page.extract_text.return_value+="\nAusstellungsdatum: "+issued
        pdf = MagicMock()
        if net_based:
            table = page.extract_tables.return_value[0]
            table[0][2] = "Nettopreis"
            table[1][2], table[2][2] = "3 986,90 €", "12,61 €"
            for index, row in enumerate(table):
                row.insert(3, "Preisnachlass" if index == 0 else "0%" if row[0] else None)
        if proforma:
            page.extract_text.return_value=page.extract_text.return_value.replace("Rechnungsnummer FV/1/DE/2610\nLieferdatum: 2026-10-29", "Proforma\nAusstellungsdatum: 2026-10-01")
            page.extract_tables.return_value.insert(0,[["Proforma","Ausstellungsdatum:","2026-10-01","login-1\n56280"],["Bestellungsdokument\n56280","Verkaufsdatum:","2026-10-28",None]])
            if ambiguous:
                page.extract_tables.return_value[0].append(["Bestellungsdokument\n99999",None,None,None])
        pdf.__enter__.return_value.pages = [page]
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "invoice.pdf"
            source.write_bytes(b"Synthetic PDF input; page extraction mocked")
            with patch("importer.pdfplumber.open", return_value=pdf):
                invoice = import_pdf(str(source))
        line = invoice.lines[0]
        self.assertEqual(("3", "3986.90000000", "11960.70", "2272.53", "14233.23", "" if net_based else "4744.41"),
                         (line.quantity, line.net_price, line.net_amount, line.tax_amount, line.gross_amount, line.source_gross_price))
        if net_based:
            self.assertEqual("",line.source_gross_price)
        self.assertEqual(("11973.31", "2274.92", "14248.23", "0.00", "14248.23"),
                         (invoice.net_total, invoice.tax_total, invoice.gross_total, invoice.paid, invoice.payable))
        return invoice

    def test_postcode_and_city_match(self):
        self.assertEqual("DE", infer_country(Party(postcode="55127", city="Mainz"))[0])
        self.assertEqual("DE", infer_country(Party(name="Universität Kassel", postcode="34109", city="Kassel"))[0])

    def test_postcode_alone_is_not_enough(self):
        self.assertEqual("", infer_country(Party(postcode="55127", city="Unbekannter Ort"))[0])

    def test_explicit_foreign_country_takes_priority(self):
        party = party_from_lines(["Client", "Rue Exemple 1", "75001 Paris", "France"])
        self.assertEqual(("FR", "75001", "Paris"), (party.country, party.postcode, party.city))
        self.assertEqual("FR", infer_country(party)[0])

    def test_prefixed_polish_postcode(self):
        party = party_from_lines(["Klient", "Testowa 1", "PL-00-001 Warszawa"])
        self.assertEqual(("PL", "00-001", "Warszawa"), (party.country, party.postcode, party.city))
        with self.assertRaises(ValueError):
            party_from_lines(["Client", "Street 1", "DE-55127 Mainz", "France"])

    def test_wrapped_email_keeps_internal_hyphens(self):
        self.assertEqual("kathrin.borchardt@uni-kassel.de", barcode_email("kathrin.borchardt@uni-\nkassel.de-1\n55276"))
        self.assertEqual("first-last@example-domain.de", barcode_email("first-last@example-domain.de-12"))
        self.assertEqual("first-last@example-domain.de", barcode_email("first-last@example-domain.de"))

    def test_ambiguous_header_is_left_empty(self):
        self.assertEqual("", barcode_email("Kein Kontakt\n55276"))
        self.assertEqual("", barcode_email("a@example.de b@example.de"))
        self.assertEqual("", barcode_email("a@example.de-unknown"))


if __name__ == "__main__":
    unittest.main()
