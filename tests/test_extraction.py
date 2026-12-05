import importlib.util
import unittest
from pathlib import Path
spec = importlib.util.spec_from_file_location('extract', Path(__file__).parents[1] / 'scripts/extract.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class ExtractionTests(unittest.TestCase):
    def test_invoice_and_receipt_same_purchase(self):
        invoice = 'Example Vendor\nInvoice number TEST-SYNTHETIC-123\nDate of issue March 14, 2025\nUSD\nSubtotal $40.00\nTotal $41.73\nAmount due $41.73'
        receipt = invoice.replace('Amount due $41.73', 'Amount paid $41.73\nReceipt\nAmount due $0.00')
        a, b = module.parse_text(invoice), module.parse_text(receipt)
        self.assertEqual(a['amount'], '41.73')
        self.assertEqual(a['amount'], b['amount'])
        self.assertEqual(a['invoice_number'], b['invoice_number'])
        self.assertIsNone(a['payment_evidence'])
        self.assertIn('Amount paid', b['payment_evidence'])
        self.assertEqual(a['date'], '2025-03-14')
    def test_ambiguous_currency_or_total_stays_unknown(self):
        a = module.parse_text('Invoice\nTotal $10.00\nAmount paid $5.00')
        self.assertIsNone(a['amount'])
        self.assertIsNone(a['currency'])
    def test_unknown_vendor_not_invented(self):
        self.assertIsNone(module.parse_text('An unusual business\nTotal INR 12.00')['vendor'])

if __name__ == '__main__':
    unittest.main()
