# Copyright (C) 2026 Ezra Kewa
# SPDX-License-Identifier: AGPL-3.0-only
"""Shared pieces: text blocks, refusal, and plain text files."""
from dataclasses import dataclass
from typing import Callable


class Refused(Exception):
    """The file cannot be fully checked, so it is not processed."""


@dataclass
class Block:
    text: str
    where: str
    write: Callable        # write(spans) replaces those spans in the document


class TextFile:
    kind = "text"

    def __init__(self, data):
        for encoding in (["utf-16"] if data[:2] in (b"\xff\xfe", b"\xfe\xff") else ["utf-8-sig", "cp1252"]):
            try:
                self.text = data.decode(encoding)
                break
            except UnicodeDecodeError:
                continue
        else:
            raise Refused("the text encoding could not be read")
        if "\x00" in self.text:
            raise Refused("this is not a plain text file")

    def blocks(self):
        def write(spans):
            for s in sorted(spans, key=lambda x: -x.start):
                self.text = self.text[:s.start] + s.replacement + self.text[s.end:]
        yield Block(self.text, "line", write)

    def hidden(self):
        return {}

    def failed(self):
        return []

    def notes(self):
        return []

    def blocker(self):
        return None

    def clean(self, accept_changes):
        return []

    def save(self):
        return self.text.encode("utf-8")

    def everything(self):
        yield self.text
