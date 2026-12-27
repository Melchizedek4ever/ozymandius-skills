# Word and PowerPoint Accessibility Check

Find out what stops people with disabilities from using your documents and slides, then fix a copy.

- **Checks one file or a whole folder** and puts everything in one report
- **Finds the big barriers:** pictures with no description, tables with no header row, slides with no title, text too pale to read
- **Catches what is easy to miss:** bold text posing as headings, "click here" links, descriptions that are only a file name
- **Drafts picture descriptions** for you to correct
- **Fixes a copy** with the changes you approve, and leaves your original alone

**Try:** "Check my syllabus and lecture slides for accessibility problems." Then share the files or the folder.

Needs Python 3.9+. Made for teachers and staff at US public schools and colleges, where course files must meet WCAG 2.1 AA from April 2027 or April 2028.

![Report for made-up class files](screenshots/1-report.png)

![Results for a slide deck](screenshots/2-slides.png)

## Limits

- It finds common barriers. It cannot show that a file meets the law, and it is not legal advice.
- Word and PowerPoint have a free checker too (Review > Check Accessibility). Use both.
- It does not check PDFs, spreadsheets, or old `.doc` and `.ppt` files.
- It skips colours when it cannot be sure of the background, such as text over a picture.
- Lists, reading order, merged cells and captions have to be fixed by hand. The report gives the steps.
- The scan stays on your computer. Files, pictures and text you share in chat go to your AI provider, so leave out student records.

Not made or endorsed by Microsoft or the US Department of Justice.

## Install in Claude Code

```
/plugin install office-accessibility-check --marketplace Melchizedek4ever/ozymandius-skills
```

## Licence

Copyright (C) 2026 Ezra Kewa. Licensed under the [GNU AGPL v3.0 only](LICENSE). If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence.

The Ozymandius name and logo are not licensed for use on other products.
