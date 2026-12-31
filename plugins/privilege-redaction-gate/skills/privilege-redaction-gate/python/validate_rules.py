#!/usr/bin/env python3
"""Check a rules file with Pydantic v2, using the same limits as RulesSchema in src/schemas.ts.

Usage: python3 validate_rules.py rules.json      exit 0 = valid, 1 = not valid
Problems are reported by position and kind only, because a rules file holds client names.
"""
import re
import sys
from pathlib import Path
from typing import Annotated, Literal, Union

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, ValidationError


def not_blank(v: str) -> str:
    if not re.search(r"[^\W_]", v):
        raise ValueError("blank")
    return v


def has_digit_mark(v: str) -> str:
    if "#" not in v:
        raise ValueError("needs a # for each digit")
    return v


Words = Annotated[str, Field(max_length=500), AfterValidator(not_blank)]
MatterCode = Annotated[str, Field(max_length=100), AfterValidator(has_digit_mark)]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)


class Name(Strict):
    name: Words
    aliases: list[Words] = []
    kind: Literal["person", "company"] = "person"
    role: Literal["client", "counsel", "party", "other"] = "other"
    # Optional in the JSON, but null is refused, as in the TypeScript schema.
    as_: str = Field(default="", alias="as")
    minor: bool = False


class Extra(Strict):
    text: Words
    type: str = ""


class Rules(Strict):
    mode: Literal["full", "court"] = "full"
    names: list[Union[Words, Name]] = []
    matter_codes: list[MatterCode] = []
    keywords: list[Words] = []
    extra: list[Union[Words, Extra]] = []
    keep: list[Words] = []
    redact_ids: Annotated[list[str], Field(max_length=0)] = []
    keep_ids: Annotated[list[str], Field(max_length=0)] = []


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: validate_rules.py rules.json", file=sys.stderr)
        return 1
    try:
        Rules.model_validate_json(Path(argv[1]).read_bytes())
    except OSError:
        print("cannot read the rules file", file=sys.stderr)
        return 1
    except ValidationError as e:
        known = set(Rules.model_fields) | {"name", "aliases", "kind", "role", "as", "minor", "text", "type"}
        for err in e.errors(include_input=False, include_url=False, include_context=False):
            where = ".".join(str(p) for p in err["loc"] if isinstance(p, int) or p in known) or "top level"
            print(f"{where}: {err['type']}", file=sys.stderr)
        return 1
    print("rules file is valid")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
