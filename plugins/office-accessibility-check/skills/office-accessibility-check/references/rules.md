# Rules and dates

Read on 27 December 2026. Check the linked pages before relying on a date.

## US public schools, colleges and local government (ADA Title II)

From the Justice Department's [fact sheet](https://www.ada.gov/resources/2024-03-08-web-rule/) and [first steps guide](https://www.ada.gov/resources/web-rule-first-steps/):

| Who | Must comply by |
|---|---|
| State or local government serving 50,000 or more people | April 26, 2027 |
| Fewer than 50,000 people, or a special district | April 26, 2028 |

- These dates were extended by a year in April 2026. Older guides give 2026 and 2027.
- The standard is WCAG 2.1 Level AA.
- "There is no exception for educational course content." A class site behind a password is covered.
- Word, PowerPoint, PDF and spreadsheet files put online before the deadline are often excepted, but not if people still use them to apply for or take part in something, such as a current class.
- Private schools are not covered by this rule. Other laws may apply to them.

## What each check rests on

| Check | WCAG 2.1 | In Microsoft's checker |
|---|---|---|
| Picture descriptions | 1.1.1 | Yes |
| Table header rows, merged cells | 1.3.1 | Yes |
| Slide titles | 2.4.2, as guidance | Yes |
| Real headings and lists | 1.3.1 | Headings only |
| Reading order | 1.3.2 | Yes |
| Colour contrast, 4.5 to 1, or 3 to 1 for large text | 1.4.3 | Yes |
| Captions | 1.2.2 | Yes |
| Slides that move on by themselves | 2.2.1, 2.2.2 | Not listed |
| Title in the file's properties | 2.4.2 | Not listed |
| Link text | 2.4.4. It can pass if the sentence around it makes it clear. | Not listed |
| Language | 3.1.1 | Not listed |
| Form field names | 4.1.2 | Word |

Large text is 18 point, or 14 point bold. The Microsoft column comes from its [list of checker rules](https://support.microsoft.com/en-us/office/rules-for-the-accessibility-checker-651e08f2-0fc3-4e10-aaca-74b4a67101c1).

WCAG was written for web pages. W3C explains how it applies to documents in [WCAG2ICT](https://www.w3.org/TR/wcag2ict-22/).

## Not checked here

- Whether a description is right, or the writing is clear
- Text inside pictures, and maths typed as pictures
- Meaning shown only by colour, such as "items in red are due"
- Colours that come from table designs or slide themes, or sit over pictures
- Speaker notes, comments and embedded files
- Passages in a second language
- PDFs. Exporting an accessible Word file to PDF keeps much of this only if "Document structure tags for accessibility" is ticked.
