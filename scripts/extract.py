"""Local document extraction. No network calls and no LLM dependencies.

PDF text: pypdf, then pdftotext, then macOS PDFKit. Scans/images: macOS
Vision, or Tesseract when installed. Ambiguous fields remain for review.
"""
import argparse
import datetime
import json
import re
import shutil
import subprocess
import sys
from decimal import Decimal, InvalidOperation
from pathlib import Path


def parse_date(value):
    value = re.sub(r'(\d)(st|nd|rd|th)', r'\1', value.strip(), flags=re.I)
    value = re.sub(r'\s+', ' ', value).replace(',', ', ')
    value = re.sub(r',\s+', ', ', value)
    for fmt in ('%Y-%m-%d', '%B %d, %Y', '%b %d, %Y', '%d %B %Y', '%d %b %Y',
                '%m/%d/%Y', '%d/%m/%Y', '%m-%d-%Y', '%d-%m-%Y'):
        try:
            return datetime.datetime.strptime(value, fmt).date().isoformat()
        except ValueError:
            pass
    return None


def _money_values(line):
    values = re.findall(r'(?<![\w/])(?:₹|INR|Rs\.?|USD|US\$|\$)\s*(\d[\d,]*(?:\.\d{1,2})?)'
                        r'|(?<![\w%/])(\d[\d,]*\.\d{1,2})(?![\w%/])', line, re.I)
    out = []
    for value in (next(v for v in pair if v) for pair in values):
        try:
            out.append(Decimal(value.replace(',', '')))
        except InvalidOperation:
            pass
    return out


def _decimal_string(value):
    return format(value.quantize(Decimal('0.01')), 'f') if value is not None else None


def _labeled_value(lines, pattern, date_pattern, start=0):
    for i in range(start, len(lines)):
        if re.search(pattern, lines[i], re.I):
            match = re.search(date_pattern, lines[i], re.I)
            if not match and i + 1 < len(lines):
                match = re.search(date_pattern, lines[i + 1], re.I)
            if match:
                parsed = parse_date(match.group(1))
                if parsed:
                    return parsed
    return None


def parse_text(source):
    # Normalize common PDF/OCR whitespace while retaining line boundaries for table labels.
    source = source.replace('\u00a0', ' ').replace('\u2009', ' ').replace('\ufb01', 'fi').replace('\ufb02', 'fl')
    lines = [re.sub(r'[ \t]+', ' ', x).strip() for x in source.splitlines() if x.strip()]
    lower = source.lower()
    result = dict(vendor=None, customer_name=None, date=None, due_date=None, payment_date=None,
                  description=None, service_period=None, line_items=[], category='Other', currency=None,
                  amount=None, subtotal=None, tax_amount=None, amount_due=None, amount_paid=None,
                  invoice_number=None, receipt_number=None, document_type=None,
                  tax_rate=None, tax_type=None, supplier_tax_id=None, payment_method=None,
                  payment_reference=None, payment_evidence=None, method='local-text-rules', uncertainties=[])

    # Prefer a stable merchant alias or an explicitly labelled supplier.
    vendor_rules = [
        (r'\bopenai\b|\bchatgpt\b', 'OpenAI', 'AI tools'),
        (r'\banthropic\b|\bclaude\b', 'Anthropic', 'AI tools'),
        (r'\bsupabase\b', 'Supabase', 'Hosting'), (r'\bvercel\b', 'Vercel', 'Hosting'),
        (r'\bgroq\b', 'Groq', 'AI tools'), (r'\bgoogle cloud\b|\bgoogle one\b', 'Google', 'AI tools'),
        (r'\baws\b|amazon web services', 'Amazon Web Services', 'Hosting'),
        (r'\bgithub\b', 'GitHub', 'Software'), (r'\bnotion\b', 'Notion', 'Software'),
        (r'\blinear\b', 'Linear', 'Software'), (r'\bzoom\b', 'Zoom', 'Software'),
        (r'\bslack\b', 'Slack', 'Software'), (r'\bfigma\b', 'Figma', 'Software'),
        (r'\bquickbooks\b', 'QuickBooks', 'Software'), (r'\bzoho\b', 'Zoho', 'Software')]
    for pattern, vendor, category in vendor_rules:
        if re.search(pattern, lower):
            result.update(vendor=vendor, category=category)
            break

    # Capture the billed-to name separately from the supplier; never treat it as a ledger client match.
    for i, line in enumerate(lines):
        m = re.match(r'^bill\s+to\s*:?\s*(.*)$', line, re.I)
        if m:
            candidate = m.group(1).strip()
            if not candidate and i + 1 < len(lines):
                candidate = lines[i + 1].strip()
            if candidate and not re.search(r'^(address|email|phone)\b', candidate, re.I):
                result['customer_name'] = candidate[:160]
            break

    if not result['vendor']:
        for line in lines[:18]:
            if re.match(r'^bill(?:ed)?\s+to\b', line, re.I):
                break
            supplier = re.match(r'^(?:supplier|vendor|seller|issued by|billed from|from)\s*:\s*(.+)$', line, re.I)
            if supplier:
                result['vendor'] = supplier.group(1)[:160]
                break

    # Currency is based on explicit symbols/codes, not inferred from a US vendor or dollar sign alone.
    if '₹' in source or re.search(r'\bINR\b|\bRs\.?\s*\d', source, re.I):
        result['currency'] = 'INR'
    elif re.search(r'\bUSD\b|US\$|\$\s*\d', source, re.I):
        result['currency'] = 'USD' if re.search(r'\bUSD\b|US\$', source, re.I) else None
        if result['currency'] is None:
            result['uncertainties'].append('Dollar symbol found without currency code; confirm USD versus another dollar currency.')

    date_pattern = r'(\d{4}-\d{1,2}-\d{1,2}|[A-Za-z]{3,9}\s+\d{1,2}(?:,?\s+\d{4})?|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}|\d{1,2}[/-]\d{1,2}[/-]\d{4})'
    result['date'] = _labeled_value(lines, r'\b(date of issue|invoice date|issued on|billing date)\b', date_pattern)
    result['due_date'] = _labeled_value(lines, r'\b(due date|date due|payment due)\b', date_pattern)
    result['payment_date'] = _labeled_value(lines, r'\b(date paid|payment date|paid on|transaction date)\b', date_pattern)
    result['date'] = result['date'] or result['payment_date'] or _labeled_value(lines, r'\b(receipt date|date)\b', date_pattern)
    if not result['date']:
        result['uncertainties'].append('Document date was not identified confidently.')

    for line in lines:
        for label, key in ((r'invoice\s*(?:number|no\.?|#)', 'invoice_number'),
                           (r'receipt\s*(?:number|no\.?|#)', 'receipt_number')):
            m = re.search(label + r'\s*[:#]?\s*([A-Z0-9][A-Z0-9/-]+)', line, re.I)
            if m and not result[key]:
                result[key] = m.group(1).rstrip('.,;')

    # Use complete invoice totals first. Explicitly exclude subtotal/taxable and "excluding tax" rows.
    total_values, subtotal_values, due_values, paid_values, tax_values = [], [], [], [], []
    for line in lines:
        vals = _money_values(line)
        if not vals:
            continue
        if re.match(r'^(?:sub\s*total|subtotal|total\s+excluding\s+tax|total\s+before\s+tax|taxable\s+total)\b', line, re.I):
            if re.match(r'^(?:sub\s*total|subtotal)\b', line, re.I):
                subtotal_values.extend(vals[-1:])
            continue
        if re.match(r'^tax\s+total\b', line, re.I):
            tax_values.extend(vals[-1:]); continue
        if re.match(r'^(?:amount\s+due|balance\s+due|due\s+amount)\b', line, re.I):
            due_values.extend(vals[-1:]); continue
        if re.match(r'^(?:amount\s+paid|paid\s+amount)\b', line, re.I):
            paid_values.extend(vals[-1:]); continue
        # Do not match "Total due ..." footers, percentages, or tax rows as document totals.
        if (re.match(r'^(?:grand\s+total|invoice\s+total|total)\b', line, re.I)
                and not re.search(r'\b(excluding|before|without|taxable|tax|due|paid|discount)\b', line, re.I)):
            total_values.extend(vals[-1:])

    def unique_last(values):
        cleaned = [x for x in values if x >= 0]
        return cleaned[0] if cleaned and len(set(cleaned)) == 1 else None

    total = unique_last(total_values)
    result['subtotal'] = _decimal_string(unique_last(subtotal_values))
    result['amount_due'] = _decimal_string(unique_last(due_values))
    result['amount_paid'] = _decimal_string(unique_last(paid_values))
    result['tax_amount'] = _decimal_string(unique_last(tax_values))
    result['amount'] = _decimal_string(total) if result['currency'] else None
    if not result['amount']:
        result['uncertainties'].append('Document total not found; verify the total shown on the source.')
    if total and result['subtotal'] and not result['tax_amount']:
        tax = total - Decimal(result['subtotal'])
        if tax >= 0:
            result['tax_amount'] = _decimal_string(tax)

    for line in lines:
        m = re.match(r'^description\s*:?\s*(.+)$', line, re.I)
        if m and not re.match(r'^(?:qty|quantity|description\s*$)', m.group(1), re.I):
            result['description'] = m.group(1).strip()[:300]
            break
    if not result['description']:
        for line in lines:
            if re.search(r'\b(subscription|consulting|services?|hosting|travel|accommodation|software|license|licence)\b', line, re.I) and not re.search(r'\b(total|subtotal|tax|amount due|amount paid)\b', line, re.I):
                result['description'] = line[:300]
                break

    for line in lines:
        m = re.search(r'\b(\d{1,2}(?:\.\d{1,2})?)\s*%', line)
        if m and re.search(r'\b(tax|vat|gst|igst|cgst|sgst)\b', line, re.I):
            result['tax_rate'] = m.group(1) + '%'
            break
        if m and re.search(r'\bqty\b|\bquantity\b|\bunit price\b', line, re.I):
            result['tax_rate'] = m.group(1) + '%'
            break
    result['tax_type'] = next((re.search(r'\b(IGST|CGST|SGST|VAT|sales tax)\b', l, re.I).group(1).upper()
                               for l in lines if re.search(r'\b(IGST|CGST|SGST|VAT|sales tax)\b', l, re.I)), None)
    gst = re.search(r'\b(?:GSTIN|GST\s*(?:NO\.?|NUMBER)?|TAX\s*ID)\s*[:#-]?\s*([A-Z0-9]{8,20})\b', source, re.I)
    if gst:
        result['supplier_tax_id'] = gst.group(1)

    header_index = next((i for i, l in enumerate(lines) if re.search(r'\b(?:qty|quantity)\b', l, re.I)
                         and re.search(r'unit\s+price', l, re.I) and re.search(r'amount|total', l, re.I)), None)
    if header_index is not None:
        for line in lines[header_index + 1:header_index + 10]:
            qty = re.match(r'^\s*(\d+(?:\.\d+)?)\s+', line)
            values = _money_values(line)
            if not qty or not values:
                continue
            rate = re.search(r'(\d{1,2}(?:\.\d{1,2})?)\s*%', line)
            if rate and not result['tax_rate']:
                result['tax_rate'] = rate.group(1) + '%'
            result['line_items'].append({
                'description': result['description'],
                'quantity': qty.group(1),
                'unit_price': _decimal_string(values[0]),
                'tax_rate': (rate.group(1) + '%') if rate else result['tax_rate'],
                'line_total': _decimal_string(values[-1])
            })

    for line in lines:
        if re.search(r'\b(?:service|billing)\s+period\b', line, re.I) or re.search(r'\b[A-Za-z]{3,9}\s+\d{1,2}\s*[–—-]\s*[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}\b', line):
            result['service_period'] = re.sub(r'^(?:service|billing)\s+period\s*:?\s*', '', line, flags=re.I)[:160]
            break
    if not result['service_period']:
        result['service_period'] = next((l for l in lines if re.search(r'\b\d{1,2}\s*[–—-]\s*\d{1,2},?\s+\d{4}\b', l)), None)

    result['payment_method'] = next((re.search(r'\b(?:UPI|Visa|Mastercard|PayPal|bank transfer|card|wire transfer)\b', l, re.I).group(0)
                                     for l in lines if re.search(r'\b(?:UPI|Visa|Mastercard|PayPal|bank transfer|card|wire transfer)\b', l, re.I)), None)
    result['payment_reference'] = next((re.search(r'\b(?:transaction|payment|reference|authorization)\s*(?:id|number|no\.?|#)\s*[:#-]?\s*([A-Z0-9-]+)', l, re.I).group(1)
                                        for l in lines if re.search(r'\b(?:transaction|payment|reference|authorization)\s*(?:id|number|no\.?|#)\s*[:#-]?\s*([A-Z0-9-]+)', l, re.I)), None)
    result['payment_evidence'] = next((l for l in lines if re.search(r'amount paid|paid on|date paid|payment successful|payment history', l, re.I)), None)
    if re.search(r'^\s*receipt\b', source, re.I):
        result['document_type'] = 'receipt'
    elif re.search(r'\binvoice\b', lower):
        result['document_type'] = 'invoice'

    if result['category'] == 'Other' and result['description']:
        desc = result['description'].lower()
        if re.search(r'\b(ai|artificial intelligence|llm|chatgpt|claude|model tokens?)\b', desc): result['category'] = 'AI tools'
        elif re.search(r'\b(hosting|server|cloud compute|vps|database)\b', desc): result['category'] = 'Hosting'
        elif re.search(r'\b(software|subscription|license|licence|saas)\b', desc): result['category'] = 'Software'
        elif re.search(r'\b(restaurant|cafe|coffee|meal|dining)\b', desc): result['category'] = 'Meals'
        elif re.search(r'\b(airfare|airline|flight|hotel|lodging|accommodation)\b', desc): result['category'] = 'Travel'
        elif re.search(r'\b(uber|ola|taxi|cab|rideshare|fuel|parking)\b', desc): result['category'] = 'Transportation'
        elif re.search(r'\b(laptop|computer|monitor|keyboard|hardware|device)\b', desc): result['category'] = 'Equipment'

    if not result['currency']:
        result['uncertainties'].append('Currency needs confirmation.')
    result['uncertainties'].append('Check supplier, billed-to name, service, tax and payment evidence. Client allocation and tax treatment are not inferred.')
    result['source_text'] = source[:60000]
    return result


def extract(path, mime):
    if mime == 'application/pdf':
        try:
            from pypdf import PdfReader
            source = '\n'.join(p.extract_text() or '' for p in PdfReader(path).pages)
            if len(source.strip()) > 30:
                return source, 'local-pypdf'
        except ImportError:
            pass
        if shutil.which('pdftotext'):
            p = subprocess.run(['pdftotext', '-layout', str(path), '-'], capture_output=True, text=True, check=True)
            if len(p.stdout.strip()) > 30:
                return p.stdout, 'local-pdftotext'
    if sys.platform == 'darwin' and shutil.which('swift'):
        helper = Path(__file__).with_name('mac_extract.swift')
        p = subprocess.run(['swift', str(helper), str(path), mime], capture_output=True, text=True, timeout=110)
        if p.returncode == 0:
            data = json.loads(p.stdout)
            if data.get('text', '').strip():
                return data['text'], data['method']
            detail = 'PDF or image returned no readable text.'
        else:
            detail = (p.stderr or 'macOS PDF/OCR helper failed.').strip()[-700:]
        raise RuntimeError(f'Local macOS extraction failed: {detail} No data was sent to AI.')
    if mime != 'application/pdf' and shutil.which('tesseract'):
        p = subprocess.run(['tesseract', str(path), 'stdout'], capture_output=True, text=True, check=True, timeout=90)
        return p.stdout, 'local-tesseract'
    raise RuntimeError('Local extraction needs pypdf for text PDFs, or Tesseract/macOS Vision for scans. Manual entry remains available. No AI call was made.')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('path', type=Path)
    parser.add_argument('--mime', required=True)
    args = parser.parse_args()
    try:
        source, method = extract(args.path, args.mime)
        result = parse_text(source)
        result['method'] = method
        print(json.dumps(result))
    except Exception as e:
        print(json.dumps({'error': str(e)}))


if __name__ == '__main__':
    main()
