#!/usr/bin/env python3
# Copyright (C) 2026 Ezra Kewa
# SPDX-License-Identifier: AGPL-3.0-only
"""Check extracted invoices and keep a CSV ledger. Standard library only, no network."""
import argparse
import csv
import hashlib
import json
import os
import re
import sys
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation

COLUMNS = ["row_id", "logged_at", "source", "invoice_number", "vendor_name", "vendor_email",
           "issue_date", "due_date", "currency", "subtotal", "tax_amount", "other_charges",
           "total_amount", "line_items", "payment_terms", "po_number", "account_last4",
           "status", "reasons", "decided_at", "decided_by"]
CENTS = Decimal("0.02")


def number(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        result = Decimal(str(value).strip())
    except InvalidOperation:
        return None
    return result if result.is_finite() else None


def iso_date(value):
    try:
        return datetime.strptime(str(value), "%Y-%m-%d").date()
    except ValueError:
        return None


def norm(value):
    return re.sub(r"[\W_]+", "", str(value or "").casefold())


def safe(value):
    """Stop spreadsheet apps running invoice text as a formula."""
    text = "" if value is None else str(value)
    if text[:1] in ("=", "+", "-", "@", "\t", "\r") and number(text) is None:
        return "'" + text
    return text


def row_id(record):
    key = "|".join([str(record["source"]), norm(record.get("vendor_name")),
                    norm(record.get("invoice_number"))])
    return hashlib.sha256(key.encode()).hexdigest()[:10]


def check(rec, ledger, limit, home, today):
    reasons = []
    vendor, inv_no = norm(rec.get("vendor_name")), norm(rec.get("invoice_number"))
    currency = str(rec.get("currency") or "").upper()
    issue, due = iso_date(rec.get("issue_date")), iso_date(rec.get("due_date"))
    total, subtotal = number(rec.get("total_amount")), number(rec.get("subtotal"))

    if not inv_no:
        reasons.append("missing invoice number")
    if not vendor:
        reasons.append("missing vendor")
    if issue is None:
        reasons.append("missing or invalid issue date")
    if rec.get("due_date") and due is None:
        reasons.append("invalid due date")
    if not re.fullmatch(r"[A-Z]{3}", currency):
        reasons.append("missing or invalid currency")
    if total is None:
        reasons.append("missing or invalid total")
    for field in ("subtotal", "tax_amount", "other_charges"):
        if rec.get(field) is not None and number(rec[field]) is None:
            reasons.append(f"invalid {field}")
    if rec.get("uncertain_fields"):
        reasons.append("uncertain: " + ", ".join(map(str, rec["uncertain_fields"])))

    items = rec.get("line_items") or []
    line_totals = [number(item.get("total")) for item in items]
    for i, (item, line_total) in enumerate(zip(items, line_totals), 1):
        qty, price = number(item.get("quantity")), number(item.get("unit_price"))
        if None not in (qty, price, line_total) and abs(qty * price - line_total) > CENTS:
            reasons.append(f"extraction mismatch: line {i} is {qty} x {price}, not {line_total}")
    if items and subtotal is not None and None not in line_totals:
        if abs(sum(line_totals) - subtotal) > CENTS * len(items):
            reasons.append(f"extraction mismatch: lines add to {sum(line_totals)}, subtotal is {subtotal}")
    if subtotal is not None and total is not None:
        expected = subtotal + sum(number(rec.get(f)) or Decimal(0)
                                  for f in ("tax_amount", "other_charges"))
        if abs(expected - total) > CENTS:
            reasons.append(f"extraction mismatch: parts add to {expected}, total is {total}")

    if total is not None:
        if total <= 0:
            reasons.append("total is zero or negative, possibly a credit note")
        if currency == home and total > limit:
            reasons.append(f"above review limit of {limit} {home}")
    if re.fullmatch(r"[A-Z]{3}", currency) and currency != home:
        reasons.append(f"currency is {currency}, so the {home} limit was not applied")
    if issue and due and due < issue:
        reasons.append("due date is before issue date")
    if due and due < today:
        reasons.append(f"overdue since {due}")

    same_vendor = [r for r in ledger if vendor and norm(r["vendor_name"]) == vendor]
    for old in same_vendor:
        if inv_no and norm(old["invoice_number"]) == inv_no:
            reasons.append(f"possible duplicate of {old['row_id']} ({old['source']})")
        elif total is not None and issue and number(old["total_amount"]) == total \
                and old["currency"] == currency and old["issue_date"] == str(issue):
            reasons.append(f"same vendor, date and total as {old['row_id']} ({old['source']})")
    account = norm(rec.get("account_last4"))[-4:]
    known = [norm(r["account_last4"]) for r in same_vendor if r["account_last4"]]
    if account and known and known[-1] != account:
        reasons.append("payee account differs from the last one logged for this vendor")
    return reasons


def load(path):
    if not os.path.exists(path):
        return []
    with open(path, newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        if reader.fieldnames != COLUMNS:
            sys.exit(f"{path} is not a ledger made by this script; choose another file name")
        return list(reader)


def save(path, rows):
    temp = path + ".tmp"
    with open(temp, "w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, COLUMNS)
        writer.writeheader()
        writer.writerows(rows)
    os.replace(temp, path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ledger", required=True)
    parser.add_argument("--limit", type=Decimal, default=Decimal(500))
    parser.add_argument("--currency", default="USD")
    parser.add_argument("--today", type=date.fromisoformat, default=date.today())
    parser.add_argument("--replace", action="store_true", help="correct undecided rows already logged")
    parser.add_argument("--decide", nargs=2, metavar=("ROW_ID", "DECISION"))
    parser.add_argument("--by")
    args = parser.parse_args()
    ledger = load(args.ledger)
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")

    if args.decide:
        target, decision = args.decide
        if decision not in ("approved", "rejected") or not args.by:
            parser.error("--decide needs approved or rejected, and --by")
        row = next((r for r in ledger if r["row_id"] == target), None)
        if row is None:
            sys.exit(f"no row {target} in {args.ledger}")
        row.update(status=decision, decided_at=now, decided_by=safe(args.by))
        save(args.ledger, ledger)
        print(json.dumps({"row_id": target, "status": decision}))
        return

    records = json.load(sys.stdin)
    if not isinstance(records, list) or not all(isinstance(r, dict) and r.get("source") for r in records):
        sys.exit("input must be a JSON array of records, each with a source")
    results = []
    for rec in records:
        rid = row_id(rec)
        old = next((r for r in ledger if r["row_id"] == rid), None)
        if old and (not args.replace or old["status"] in ("approved", "rejected")):
            results.append({"row_id": rid, "source": rec["source"], "status": old["status"],
                            "reasons": old["reasons"], "already_logged": True})
            continue
        others = [r for r in ledger if r is not old]
        reasons = check(rec, others, args.limit, args.currency.upper(), args.today)
        row = {c: safe(rec.get(c)) for c in COLUMNS}
        row.update(row_id=rid, logged_at=now, currency=safe(str(rec.get("currency") or "").upper()),
                   account_last4=safe(norm(rec.get("account_last4"))[-4:]),
                   line_items=json.dumps(rec.get("line_items") or [], ensure_ascii=False),
                   status="needs_review" if reasons else "ready", reasons="; ".join(reasons),
                   decided_at="", decided_by="")
        if old:
            ledger[ledger.index(old)] = row
        else:
            ledger.append(row)
        results.append({"row_id": rid, "source": rec["source"], "status": row["status"],
                        "reasons": row["reasons"], "already_logged": False})
    save(args.ledger, ledger)
    print(json.dumps(results, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
