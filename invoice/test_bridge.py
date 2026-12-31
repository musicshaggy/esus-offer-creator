import json
import copy
import subprocess
import tempfile
import unittest
from pathlib import Path
from test_checks import valid_invoice, position_rounded_invoice
from bridge import dispatch
from zugferd import build_cii, export_zugferd
from pypdf import PdfReader
from checks import inspect_invoice
from model import Invoice

ROOT = Path(__file__).resolve().parent


class BridgeTests(unittest.TestCase):
    def test_position_rounding_passes_both_official_exports_with_original_values(self):
        for shipping in ("5.88","12.60"):
            inv=position_rounded_invoice(shipping)
            before=copy.deepcopy(inv.to_dict())
            with tempfile.TemporaryDirectory() as directory:
                for target,extension in [("XRechnung","xml"),("ZUGFeRD EN16931","pdf")]:
                    with self.subTest(shipping=shipping,target=target):
                        request=dict(invoice=inv.to_dict(),dataDir=directory,target=target)
                        result=dispatch(dict(request,action="check"))
                        self.assertTrue(result["valid"],result)
                        path=Path(directory)/("test-only."+extension)
                        result=dispatch(dict(request,action="export",path=str(path)))
                        self.assertTrue(result["valid"],result)
                        self.assertEqual([],result["errors"])
                        self.assertEqual(before,inv.to_dict())
                        self.assertNotIn("rounding_confirmation",result)
                        if extension=="pdf":
                            reader=PdfReader(path)
                            self.assertEqual(build_cii(inv),list(reader.attachments["factur-x.xml"])[0])
                            self.assertTrue(result["pdfa_report"])
                        else:
                            from lxml import etree
                            from xrechnung import NS
                            root=etree.fromstring(path.read_bytes())
                            ns={key:value for key,value in NS.items() if key}
                            self.assertEqual(inv.tax_total,root.findtext("cac:TaxTotal/cbc:TaxAmount",namespaces=ns))
                            self.assertEqual(inv.gross_total,root.findtext("cac:LegalMonetaryTotal/cbc:TaxInclusiveAmount",namespaces=ns))

    def test_official_tax_rules_still_block_invalid_amounts_and_obsolete_flags(self):
        inv = valid_invoice().to_dict()
        inv.update(tax_total="117.58",gross_total="710.12",payable="710.12")
        inv["lines"][0].update(tax_amount="117.58",gross_amount="710.12")
        self.assertEqual([],inspect_invoice(Invoice.from_dict(inv)))
        with tempfile.TemporaryDirectory() as directory:
            for target,extension in [("XRechnung","xml"),("ZUGFeRD EN16931","pdf")]:
                path = Path(directory)/("blocked."+extension)
                result = dispatch(dict(action="export",invoice=inv,dataDir=directory,
                    path=str(path),target=target,allow_rounding=True))
                self.assertFalse(result["valid"])
                self.assertTrue(result["errors"])
                self.assertNotIn("rounding_confirmation",result)
                self.assertFalse(path.exists())

    def test_portable_process_defaults_and_preview_missing_file(self):
        request = {"action": "defaults", "dataDir": str(ROOT / "test-data")}
        process = subprocess.run([str(ROOT.parent / "runtime/python/python.exe"), "-I", str(ROOT / "bridge.py")], input=json.dumps(request).encode(), capture_output=True, check=True)
        result = json.loads(process.stdout)
        self.assertTrue(result["ok"], result)
        self.assertEqual("verkauf@esus-it.de", result["result"]["seller"]["endpoint"])

    def test_saved_seller_profile_is_local_and_reloaded(self):
        with tempfile.TemporaryDirectory(dir=ROOT) as directory:
            inv = valid_invoice().to_dict()
            inv["contact_name"] = "Test Contact"
            dispatch({"action": "saveSeller", "dataDir": directory, "invoice": inv})
            result = dispatch({"action": "defaults", "dataDir": directory})
            self.assertEqual("Test Contact", result["contact_name"])

    def test_languages_keep_same_embedded_xml_and_pass_pdfa(self):
        inv = valid_invoice()
        inv.lines[0].description = "Originaltext bleibt unverändert: Arbeitsspeicher"
        expected = build_cii(inv)
        samples = ROOT.parent / "tests/pdf-samples"
        samples.mkdir(exist_ok=True)
        for language, title in [("de", "RECHNUNG"), ("en", "INVOICE"), ("pl", "FAKTURA"), ("hu", "SZÁMLA")]:
            with self.subTest(language=language):
                target = samples / (language + ".pdf")
                result = export_zugferd(inv, target, language=language)
                self.assertTrue(result.valid, result.summary())
                reader = PdfReader(target)
                self.assertEqual(expected, list(reader.attachments["factur-x.xml"])[0])
                text = "\n".join(page.extract_text() for page in reader.pages)
                self.assertIn(title, text.upper())
                self.assertIn(inv.lines[0].description, " ".join(text.split()))
                self.assertNotIn("\x00", text)

    def test_invalid_export_does_not_write_file(self):
        with tempfile.TemporaryDirectory(dir=ROOT) as directory:
            inv = valid_invoice().to_dict(); inv["net_total"] = "1.00"
            target = Path(directory)/"blocked.xml"
            result = dispatch({"action": "export", "dataDir": directory, "invoice": inv, "path": str(target)})
            self.assertFalse(result["valid"])
            self.assertFalse(target.exists())
