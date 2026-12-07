# SPDX-License-Identifier: Apache-2.0
"""A small validator for bench/docs/verdict-schema.json.

It reads only the keywords that schema uses: type, enum, required, properties, additionalProperties (as a
schema), items, $ref and oneOf. It is the same check as bench/runner/test/schema-validate.js.
"""
import json
import re


def load_schema(path):
    """Reads the schema file at `path` and returns it as a dict."""
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _type_of(value):
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int):
        return "integer"
    if isinstance(value, float):
        return "number"
    if isinstance(value, list):
        return "array"
    if isinstance(value, dict):
        return "object"
    return "string"


def _is_type(value, name):
    actual = _type_of(value)
    return actual == name or (name == "number" and actual == "integer")


def _deref(ref, root):
    m = re.fullmatch(r"#/\$defs/(\w+)", ref)
    if not m or m.group(1) not in root.get("$defs", {}):
        raise ValueError(f"unresolved $ref {ref}")
    return root["$defs"][m.group(1)]


def _check_object(schema, value, at, root):
    errs = [f"{at}.{k}: required" for k in schema.get("required", []) if k not in value]
    extra = schema.get("additionalProperties")
    for key, item in value.items():
        if key in schema.get("properties", {}):
            errs += validate(schema["properties"][key], item, f"{at}.{key}", root)
        elif isinstance(extra, dict):
            errs += validate(extra, item, f"{at}.{key}", root)
    return errs


def validate(schema, value, at="$", root=None):
    """Returns the error paths of `value` against `schema`; an empty list means valid.

    `root` is the whole schema that `$ref` points into; it defaults to `schema`.
    """
    root = root or schema
    if "$ref" in schema:
        return validate(_deref(schema["$ref"], root), value, at, root)
    if "type" in schema:
        names = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
        if not any(_is_type(value, n) for n in names):
            return [f"{at}: {_type_of(value)} is not {'|'.join(names)}"]
    errs = []
    if "enum" in schema and value not in schema["enum"]:
        errs.append(f"{at}: {value!r} not in enum")
    if "oneOf" in schema:
        hits = sum(1 for s in schema["oneOf"] if not validate(s, value, at, root))
        if hits != 1:
            errs.append(f"{at}: matches {hits} of oneOf, needs exactly 1")
    if isinstance(value, dict):
        errs += _check_object(schema, value, at, root)
    if isinstance(value, list) and "items" in schema:
        for i, item in enumerate(value):
            errs += validate(schema["items"], item, f"{at}[{i}]", root)
    return errs
