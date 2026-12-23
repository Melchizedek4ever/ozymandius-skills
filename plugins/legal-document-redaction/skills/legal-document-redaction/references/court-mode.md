# Court mode

Follows the list in Federal Rule of Civil Procedure 5.2(a): https://www.law.cornell.edu/rules/frcp/rule_5.2

| Detail | What stays |
|---|---|
| Social Security or taxpayer number | last four digits |
| Birth date | year |
| Name of a child | initials (list the child in the rules file with `"minor": true`) |
| Financial account or card number | last four digits. Account numbers under 8 digits are removed in full. |

Names, keywords and matter codes the user lists are also replaced. Emails, phone numbers, routing and ID numbers are left in and reported, because the rule does not list them.

Tell the user:

- The filer is responsible for redaction. The court clerk does not check it.
- Rule 5.2 has exemptions, and a court can order more redaction.
- Criminal filings follow Criminal Rule 49.1, which also limits a home address to city and state. Addresses are reported for a decision.
- State courts have their own rules, which this mode does not cover.
