"""Find code and configuration files and score their readability."""

import argparse
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass
import json
import os
from pathlib import Path
import re
import sys
import unicodedata

from code_readability_languages import CONFIG_LANGUAGES, extra_findings, read_document, small_method_candidates

RULES = {
    "COMMENT_LONG": ("冗长注释", 2),
    "COMMENT_HISTORY": ("修改记录式注释", 1),
    "COMMENT_BANNER": ("装饰性分隔横幅", 1),
    "COMMENT_CODE": ("被注释掉的代码", 1),
    "NAME_OPAQUE": ("含义不清的名称", 2),
    "NAME_LEADING_UNDERSCORE": ("前导下划线变量名", 1),
    "NAME_ALL_CAPS": ("全大写变量或常量", 1),
    "CHECK_REDUNDANT": ("明显冗余的判断", 3),
    "NESTING_DEEP": ("嵌套层级过深", 2),
    "LINE_DENSE": ("晦涩单行或多语句", 1),
    "FUNC_UNUSED": ("未见引用的小函数", 2),
    "FUNC_LOW_USE": ("调用一到两次的小函数", 1),
}

SKIP_DIRS = {".git", ".godot", ".hg", ".svn", "__pycache__", ".venv", "node_modules", ".cache"}
CALLBACKS = set("""
_init _static_init _ready _enter_tree _exit_tree _process _physics_process _draw _input
_unhandled_input _unhandled_key_input _shortcut_input _notification _gui_input
_get _set _to_string _integrate_forces _has_point _can_drop_data _drop_data _clips_input
_make_custom_tooltip _process_custom_fx _apply _save _load _build _run _handles _edit
_make_visible _enable_plugin _disable_plugin _recognize _recognize_path _script_changed
""".split())
CALLBACK_PREFIXES = ("_on_", "_get_", "_set_", "_forward_", "_export_", "_import_",
                     "_validate_", "_parse_", "_property_", "_rpc_")
OPAQUE_NAMES = set("""
aa aaa bb cc dd tt tmp tmp1 tmp2 temp temp1 temp2 flag flag1 flag2 val1 val2
data data1 data2 item2 obj1 obj2 xxx zzz foo bar baz tugg sha sg ww bbb
""".split())
NUMBERED_PLACEHOLDER = re.compile(
    r"^(?:tmp|temp|val|var|item|flag|data|obj|res|ret|num|str|arr|list|dict)\d+$",
    re.I,
)
SHORT_MATH_NAMES = set("x y z w u v i j k n r t a b d g p".split())
LEXICAL = re.compile(
    r"(?P<string>\"\"\"[\s\S]*?\"\"\"|'''[\s\S]*?'''|"
    r"\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*')|(?P<comment>#[^\n]*)"
)
NODE_PATH = re.compile(r"[$%][A-Za-z_]\w*(?:[ \t]*/[ \t]*[A-Za-z_]\w*)*")
IDENTIFIER = re.compile(r"\b[A-Za-z_]\w*\b")
FUNCTION = re.compile(
    r"(?m)^(?P<indent>[ \t]*)(?:static[ \t]+)?func[ \t]+(?P<name>[A-Za-z_]\w*)[ \t]*\("
)
DECL_VARIABLE = re.compile(r"\b(?P<kind>var|const)[ \t]+(?P<name>[A-Za-z_]\w*)")
CODE_COMMENT = re.compile(
    r"^(?:(?:@onready\s+|static\s+)?(?:var|const|let|func|function)\s+\w+|"
    r"(?:if|elif|for|while)\s+.+[:{]|return\s+\S|"
    r"(?:[\w.$%/]+)\s*(?:\+=|-=|:=|=(?!=))\s*\S|"
    r"\$[\w/]+(?:\.\w+)+\(.+\))"
)
BANNER_COMMENT = re.compile(
    r"^[=\-*~#─━═_+·•]{5,}(?:[ \t]+.{1,40}[ \t]+[=\-*~#─━═_+·•]{5,})?$"
)
HISTORY_COMMENT = re.compile(
    r"^(?:[★◆✅ ]*(?:(?:关键|核心|本次)?(?:修改|改动|新增|优化|修复)[：:]|"
    r"【新增】|(?:这里|现在|原来).{0,12}(?:改成|改为|替换)|"
    r"(?:删掉|删除了|已删除|新增变量|替换原有))|"
    r"\(?\d{4}[-/.]\d{1,2}(?:[-/.]\d{1,2})?\)?[ \t]*(?:修复|修改|新增|改动|优化|调整|重构|fix|fixed|update|updated|change|changed|refactor))",
    re.I,
)
REDUNDANT_TESTS = (
    (re.compile(r"(?<![.\w])(?P<n>[A-Za-z_]\w*)[ \t]*!=[ \t]*null[ \t]+and[ \t]+is_instance_valid\([ \t]*(?P=n)[ \t]*\)"),
     "is_instance_valid 已覆盖判空"),
    (re.compile(r"(?<![.\w])(?P<n>[A-Za-z_]\w*)[ \t]*==[ \t]*null[ \t]+or[ \t]+not[ \t]+is_instance_valid\([ \t]*(?P=n)[ \t]*\)"),
     "is_instance_valid 已覆盖判空"),
    (re.compile(r"\bis_instance_valid\([ \t]*(?P<n>[A-Za-z_]\w*)[ \t]*\)[ \t]+and[ \t]+(?P=n)[ \t]*!=[ \t]*null\b"),
     "is_instance_valid 后再次判空"),
    (re.compile(r"\bnot[ \t]+is_instance_valid\([ \t]*(?P<n>[A-Za-z_]\w*)[ \t]*\)[ \t]+or[ \t]+(?P=n)[ \t]*==[ \t]*null\b"),
     "is_instance_valid 后再次判空"),
    (re.compile(r"(?<![.\w])(?P<n>[A-Za-z_]\w*)[ \t]*!=[ \t]*null[ \t]+and[ \t]+(?P=n)[ \t]+is[ \t]+[A-Za-z_]\w*"),
     "is 类型判断已排除 null"),
    (re.compile(r"(?<!not )(?<![.\w])(?P<n>[A-Za-z_]\w*)[ \t]+(?:and|or)[ \t]+(?P=n)(?=[ \t]*[:)]?[ \t]*$)"),
     "重复检查同一个变量"),
    (re.compile(r"(?<![=!<>])(?:==|!=)[ \t]*(?:true|false)\b"),
     "无需与布尔常量比较，可直接写条件表达式"),
    (re.compile(r"^[ \t]*(?:if|elif)[ \t]+(?:true|false)[ \t]*:"),
     "条件为布尔常量"),
)
MODEL = "code-readability-v3"


@dataclass(frozen=True)
class Finding:
    path: str
    line: int
    rule: str
    points: int
    detail: str


@dataclass
class Script:
    path: str
    code: str
    lines: list[str]
    comments: dict[int, str]
    protected_names: set[str]

    @property
    def code_lines(self):
        return sum(bool(line.strip()) for line in self.lines)


@dataclass(frozen=True)
class Method:
    name: str
    line: int
    offset: int
    end_line: int
    parameters: tuple[tuple[int, str], ...]
    body: tuple[str, ...]


def walk_files(root):
    for folder, directories, filenames in os.walk(root):
        directories[:] = sorted(name for name in directories if name not in SKIP_DIRS)
        for name in sorted(filenames):
            path = Path(folder) / name
            yield path


def read_script(source, relative_path):
    comments = {}
    protected_names = set()
    parts = []
    cursor = 0
    line = 1
    for match in LEXICAL.finditer(source):
        preceding = source[cursor:match.start()]
        parts.append(preceding)
        line += preceding.count("\n")
        text = match[0]
        if match.lastgroup == "comment":
            start_of_line = source.rfind("\n", 0, match.start()) + 1
            if not source[start_of_line:match.start()].strip():
                comments[line] = text
            parts.append(" " * len(text))
        else:
            protected_names.update(IDENTIFIER.findall(text))
            # Keep a placeholder for string-only statements and argument defaults.
            parts.append("S" + "".join("\n" if char == "\n" else " " for char in text[1:]))
            line += text.count("\n")
        cursor = match.end()
    parts.append(source[cursor:])
    code = "".join(parts)
    code = NODE_PATH.sub(lambda match: "N".ljust(len(match[0])), code)
    return Script(relative_path, code, code.splitlines(), comments, protected_names)


def display_width(text):
    return sum(2 if unicodedata.east_asian_width(char) in "FW" else 1 for char in text)


def comment_findings(script):
    block = []

    def finish_block():
        if len(block) < 4:
            return
        width = sum(length for _, length in block)
        if width > 280:
            line, _ = block[0]
            yield line, "COMMENT_LONG", f"连续 {len(block)} 行注释，共约 {width} 列"

    for line, comment in script.comments.items():
        if block and line != block[-1][0] + 1:
            yield from finish_block()
            block.clear()
        body = comment.lstrip("#").strip()
        if not body or re.search(r"SPDX-License-Identifier|copyright|许可证", body, re.I):
            yield from finish_block()
            block.clear()
            continue
        if not comment.startswith("##") and BANNER_COMMENT.match(body):
            yield line, "COMMENT_BANNER", body[:70]
            yield from finish_block()
            block.clear()
            continue
        if not comment.startswith("##") and CODE_COMMENT.match(body):
            yield line, "COMMENT_CODE", body[:70]
            yield from finish_block()
            block.clear()
            continue
        if HISTORY_COMMENT.match(body):
            yield line, "COMMENT_HISTORY", body[:70]
        width = display_width(body)
        if width > 110:
            yield line, "COMMENT_LONG", f"单行 {width} 列（阈值 110）"
        if width > 0:
            block.append((line, width))
    yield from finish_block()


def matching_parenthesis(code, start):
    level = 0
    for index in range(start, len(code)):
        if code[index] == "(":
            level += 1
        elif code[index] == ")":
            level -= 1
            if level == 0:
                return index
    return None


def parameter_names(code, start, end, first_line):
    level = 0
    expecting_name = True
    for token in re.finditer(r"[A-Za-z_]\w*|[()[\]{},]", code[start:end]):
        word = token[0]
        if word in ("[", "(", "{"):
            level += 1
        elif word in ("]", ")", "}"):
            level -= 1
        elif level == 0 and word == ",":
            expecting_name = True
        elif level == 0 and expecting_name and IDENTIFIER.fullmatch(word):
            line = first_line + code.count("\n", start, start + token.start())
            yield line, word
            expecting_name = False


def read_methods(script):
    code = script.code
    for match in FUNCTION.finditer(code):
        end = matching_parenthesis(code, match.end() - 1)
        if end is None:
            continue
        line = code.count("\n", 0, match.start()) + 1
        header_last_line = code.count("\n", 0, end) + 1
        parameters = tuple(parameter_names(code, match.end(), end, line))
        newline = code.find("\n", end)
        tail = code[end + 1:len(code) if newline < 0 else newline]
        _, separator, inline_body = tail.partition(":")
        if not separator:
            continue
        body = []
        end_line = header_last_line
        if inline_body.strip():
            body.append(inline_body.strip())
        else:
            indent = len(match["indent"].expandtabs(4))
            for body_index, body_line in enumerate(script.lines[header_last_line:], header_last_line + 1):
                stripped = body_line.lstrip()
                if not stripped:
                    continue
                if len(body_line.expandtabs(4)) - len(stripped.expandtabs(4)) <= indent:
                    break
                body.append(stripped)
                end_line = body_index
        yield Method(match["name"], line, match.start("name"), end_line, parameters, tuple(body))


def callback(name):
    return name in CALLBACKS or name.startswith(CALLBACK_PREFIXES)


def opaque_name(name, context):
    bare = name.strip("_")
    if bare == "bar" and re.search(r"\b(?:Texture)?ProgressBar\b", context):
        return False
    if bare.lower() in OPAQUE_NAMES or NUMBERED_PLACEHOLDER.match(bare):
        return True
    if len(bare) >= 36 or len([part for part in bare.split("_") if part]) >= 6:
        return True
    if len(bare) == 1 and bare.isalpha():
        if bare in SHORT_MATH_NAMES and (
            re.search(r"\b(?:sin|cos|lerp[fia]?|clamp[fia]?|Vector[234]|range|floori|ceili)\s*\(", context)
            or re.search(r"[+\-*/%]", context)
            or bare in {"x", "y", "z"}
        ):
            return False
        return True
    return bool(re.fullmatch(r"([a-z])\1{2,}", bare))


def leading_underscore_name(name):
    return name.startswith("_") and name != "_" and not (name.startswith("__") and name.endswith("__"))


def all_caps_name(name):
    return bool(re.fullmatch(r"[A-Z][A-Z0-9_]+", name)) and sum(ch.isupper() for ch in name) >= 2


def code_findings(script, methods):
    seen_leading = set()
    seen_caps = set()
    prev_non_empty = ""
    for line_number, line in enumerate(script.lines, 1):
        exported = "@export" in line or ("@export" in prev_non_empty and not DECL_VARIABLE.search(prev_non_empty))
        for variable in DECL_VARIABLE.finditer(line):
            kind = variable["kind"]
            name = variable["name"]
            if not exported and leading_underscore_name(name) and name not in seen_leading:
                seen_leading.add(name)
                yield line_number, "NAME_LEADING_UNDERSCORE", f"变量 {name}（建议去掉前导下划线）"
            if not exported and all_caps_name(name) and name not in seen_caps:
                seen_caps.add(name)
                label = "常量" if kind == "const" else "变量"
                yield line_number, "NAME_ALL_CAPS", f"{label} {name}（建议改用小写蛇形命名）"
            if opaque_name(name, line.strip()):
                yield line_number, "NAME_OPAQUE", f"变量 {name}"
        for rule, detail in REDUNDANT_TESTS:
            if rule.search(line):
                yield line_number, "CHECK_REDUNDANT", detail
        if re.search(r";[ \t]*\S", line):
            yield line_number, "LINE_DENSE", "请用独立行展示每条语句"
        if re.search(r"\bif\b[^\n]+\belse\b[^\n]+\bif\b[^\n]+\belse\b", line):
            yield line_number, "LINE_DENSE", "单行多层条件表达式，建议拆为清晰分支"
        if line.strip():
            prev_non_empty = line
    for method in methods:
        for line_number, name in method.parameters:
            if not callback(method.name) and opaque_name(name, " ".join(method.body[:2])):
                yield line_number, "NAME_OPAQUE", f"{method.name} 的参数 {name}"
        if not callback(method.name) and opaque_name(method.name, ""):
            yield method.line, "NAME_OPAQUE", f"函数 {method.name}"

        header_line = script.lines[method.line - 1]
        func_indent = len(header_line.expandtabs(4)) - len(header_line.lstrip().expandtabs(4))
        diffs = []
        for body_line in script.lines[method.line : method.end_line]:
            stripped = body_line.lstrip()
            if not stripped:
                continue
            indent = len(body_line.expandtabs(4)) - len(stripped.expandtabs(4))
            if indent > func_indent:
                diffs.append(indent - func_indent)
        step = max(2, min(diffs)) if diffs else 4
        in_deep = False
        for offset, body_line in enumerate(script.lines[method.line : method.end_line], method.line + 1):
            stripped = body_line.lstrip()
            if not stripped:
                continue
            indent = len(body_line.expandtabs(4)) - len(stripped.expandtabs(4))
            depth = max(0, (indent - func_indent) // step)
            if depth <= 3:
                in_deep = False
            elif depth >= 4 and not in_deep and re.match(r"^(?:if|elif|for|while|match)\b", stripped):
                in_deep = True
                yield offset, "NESTING_DEEP", f"控制流嵌套达 {depth} 层（建议 ≤ 3 层，可用早退守卫拍平）"


def low_usage_findings(scripts, methods_by_path, protected_names):
    candidates = {}
    rpc_annotations = re.compile(r"(?m)^[ \t]*@rpc\b[^\n]*(?:\n[ \t]*@[^\n]+)*\n[ \t]*(?:static[ \t]+)?func[ \t]+(\w+)")
    definitions = Counter(method.name for methods in methods_by_path.values() for method in methods)
    rpc_names = {name for script in scripts for name in rpc_annotations.findall(script.code)}
    for path, methods in methods_by_path.items():
        for method in methods:
            if not method.name.startswith("_") or callback(method.name):
                continue
            if definitions[method.name] != 1 or method.name in protected_names or method.name in rpc_names:
                continue
            if not 1 <= len(method.body) <= 8:
                continue
            if any(re.search(r"\b(?:await|super|func|assert|breakpoint)\b", line) for line in method.body):
                continue
            candidates[method.name] = (path, method)

    occurrences = defaultdict(list)
    for script in scripts:
        for match in IDENTIFIER.finditer(script.code):
            if match[0] in candidates:
                occurrences[match[0]].append((script, match))
    for name, (path, method) in candidates.items():
        refs = [(script, match) for script, match in occurrences[name]
                if script.path != path or match.start() != method.offset]
        if any(script.path != path or script.code[match.start()-1:match.start()] == "."
               or method.line <= script.code.count("\n", 0, match.start()) + 1 <= method.end_line
               or not re.match(r"[ \t]*\(", script.code[match.end():match.end() + 32])
               for script, match in refs):
            continue
        if not refs:
            yield path, method.line, "FUNC_UNUSED", f"{name}，全工程未发现静态引用"
        elif len(refs) == 1 or (len(refs) == 2 and len(method.body) <= 2):
            yield path, method.line, "FUNC_LOW_USE", f"{name}，{len(refs)} 次直接调用，函数体 {len(method.body)} 行"


def score(points, code_lines):
    return round(1000 * points / max(code_lines, 1), 2)


def direct_call(document, match):
    if document.language in {"Shell", "PowerShell"}:
        # A command at the start of a line can be called without parentheses.
        start = document.code.rfind("\n", 0, match.start()) + 1
        return not document.code[start:match.start()].strip()
    return document.code[match.end():match.end() + 32].lstrip(" \t").startswith("(")


def foreign_usage_findings(documents, protected_names):
    declarations = defaultdict(list)
    for document in documents:
        for name, line, end, size in small_method_candidates(document):
            declarations[name].append((document.path, line, end, size))
    eligible = {name: sites[0] for name, sites in declarations.items()
                if len(sites) == 1 and name not in protected_names}
    refs = defaultdict(list)
    for document in documents:
        for match in IDENTIFIER.finditer(document.code):
            if match[0] in eligible:
                refs[match[0]].append((document, match))
    for name, (path, line, end, size) in eligible.items():
        occurrences = refs[name]
        body_mentions = [(doc, match) for doc, match in occurrences if doc.path == path
                         and line <= doc.code.count("\n", 0, match.start()) + 1 <= end]
        if len(body_mentions) != 1:
            continue
        calls = [(doc, match) for doc, match in occurrences if (doc, match) != body_mentions[0]]
        if any(doc.path != path or not direct_call(doc, match) for doc, match in calls):
            continue
        if not calls:
            yield path, line, "FUNC_UNUSED", f"{name}，全工程未发现静态引用"
        elif len(calls) == 1 or (len(calls) == 2 and size <= 2):
            yield path, line, "FUNC_LOW_USE", f"{name}，{len(calls)} 次直接调用，函数体 {size} 行"


def report_project(root, scopes):
    documents = []
    gd_scripts = []
    errors = []
    protected_names = set()
    walked = 0
    for path in walk_files(root):
        relative = path.relative_to(root).as_posix()
        walked += 1
        try:
            document = read_document(path, relative)
        except (OSError, UnicodeError) as error:
            errors.append({"path": relative, "error": str(error)})
            continue
        if document is None:
            continue
        documents.append(document)
        if document.language == "GDScript":
            gd_scripts.append(read_script(document.source, relative))
        else:
            protected_names.update(document.string_names)
    protected_names.update(name for script in gd_scripts for name in script.protected_names)
    scoped = [doc for doc in documents
              if not scopes or any(doc.path == scope or doc.path.startswith(scope.rstrip("/") + "/")
                                   for scope in scopes)]
    if not scoped:
        raise ValueError("指定范围没有可识别的文本代码或配置文件。")

    methods_by_path = {script.path: tuple(read_methods(script)) for script in gd_scripts}
    gd_method_names = {method.name for methods in methods_by_path.values() for method in methods
                       if method.name.startswith("_") and not callback(method.name)}
    gd_protected_names = protected_names.copy()
    for doc in documents:
        if doc.language != "GDScript":
            # Resource formats also use bare method names for connections or bridge code.
            gd_protected_names.update(name for name in IDENTIFIER.findall(doc.code) if name in gd_method_names)
    gd_by_path = {script.path: script for script in gd_scripts}
    selected_paths = {doc.path for doc in scoped}
    findings = []
    for doc in scoped:
        if script := gd_by_path.get(doc.path):
            located = (*comment_findings(script), *code_findings(script, methods_by_path[doc.path]))
        else:
            located = (*comment_findings(doc), *extra_findings(doc, opaque_name, leading_underscore_name, all_caps_name))
        for line, rule, detail in located:
            findings.append(Finding(doc.path, line, rule, RULES[rule][1], detail))
    usage = [*low_usage_findings(gd_scripts, methods_by_path, gd_protected_names),
             *foreign_usage_findings(documents, protected_names)]
    for path, line, rule, detail in usage:
        if path in selected_paths:
            findings.append(Finding(path, line, rule, RULES[rule][1], detail))
    findings.sort(key=lambda item: (item.path, item.line, item.rule))
    counts = Counter(item.rule for item in findings)
    points_by_file = Counter()
    for finding in findings:
        points_by_file[finding.path] += finding.points

    files = []
    language_totals = defaultdict(Counter)
    for doc in scoped:
        length = gd_by_path[doc.path].code_lines if doc.path in gd_by_path else doc.code_lines
        points = points_by_file[doc.path]
        files.append({"path": doc.path, "language": doc.language, "code_lines": length,
                      "points": points, "score": score(points, length)})
        language_totals[doc.language].update(files=1, code_lines=length, points=points)
    files.sort(key=lambda item: (-item["points"], -item["score"], item["path"]))
    code_lines = sum(item["code_lines"] for item in files)
    points = sum(points_by_file.values())
    languages = [{"language": language, "kind": "配置与资源" if language in CONFIG_LANGUAGES else "源码",
                  **counts, "score": score(counts["points"], counts["code_lines"])}
                 for language, counts in sorted(language_totals.items(), key=lambda item: (-item[1]["files"], item[0]))]
    return {
        "model": MODEL, "root": str(root), "scope": scopes, "discovered_files": walked, "recognized_files": len(documents),
        "file_count": len(scoped), "code_lines": code_lines, "points": points,
        "score": score(points, code_lines), "languages": languages,
        "rules": [{"id": rule, "name": name, "count": counts[rule], "weight": weight,
                   "points": counts[rule] * weight} for rule, (name, weight) in RULES.items()],
        "files": files, "findings": [asdict(item) for item in findings], "read_errors": errors,
    }


def print_report(report, top, details, previous):
    print(f"全范围可读性负担分 {report['score']:.2f}（每千行，越低越好）")
    print(f"巡检 {report['discovered_files']:,} 个文件；计分范围内有 {report['file_count']:,} 个代码或配置文件，"
          f"{report['code_lines']:,} 行，{report['points']:,} 个问题点")
    for kind in ("源码", "配置与资源"):
        group = [item for item in report["languages"] if item["kind"] == kind]
        group_score = score(sum(item["points"] for item in group), sum(item["code_lines"] for item in group))
        if group:
            print(f"  {kind}  {group_score:.2f} 分")
    print("\n识别到的文件类型")
    for item in report["languages"]:
        print(f"  {item['language']}  {item['files']:,} 个  {item['points']:,} 点  {item['score']:.2f}/千行")
    print()
    if previous:
        change = report["score"] - previous["score"]
        points_change = report["points"] - previous["points"]
        print(f"对比上次  {previous['score']:.2f} → {report['score']:.2f}（{change:+.2f}）"
              f"  问题点 {points_change:+,}\n")
    for rule in report["rules"]:
        print(f"  {rule['name']}  {rule['count']} 处 × {rule['weight']} = {rule['points']} 点")
    ranked = [item for item in report["files"] if item["points"]][:top]
    if ranked:
        print("\n优先查看（按问题点排序）")
        for item in ranked:
            print(f"  {item['points']:>4} 点  {item['score']:>7.2f}/千行  {item['path']}")
    if details and ranked:
        print("\n问题位置")
        index = {item["path"]: position for position, item in enumerate(ranked)}
        selected = sorted((item for item in report["findings"] if item["path"] in index),
                          key=lambda item: (index[item["path"]], -item["points"], item["line"]))
        for item in selected[:details]:
            print(f"  {item['path']}:{item['line']}  {RULES[item['rule']][0]} +{item['points']}  {item['detail']}")
    if report["read_errors"]:
        print(f"\n有 {len(report['read_errors'])} 个文件读取失败，报告未覆盖这些文件。", file=sys.stderr)
    print("\n规则分是复查线索。请结合场景绑定、动态调用和代码上下文判断。")


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="replace")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent,
                        help="要检查的目录，默认检查所在工程")
    parser.add_argument("--scope", action="append", default=[], help="扫描根目录内的文件或目录，可重复")
    parser.add_argument("--json", type=Path, metavar="PATH", help="写出包含全部问题位置的 JSON")
    parser.add_argument("--compare", type=Path, metavar="PATH", help="与同一规则版本和范围的旧 JSON 比较")
    parser.add_argument("--top", type=int, default=12, help="显示多少个高分文件")
    parser.add_argument("--details", type=int, default=15, help="显示多少条问题位置")
    options = parser.parse_args()
    root = options.root.resolve()
    if not root.is_dir():
        parser.error(f"目录不存在：{root}")
    scopes = []
    for scope in options.scope:
        path = (root / scope).resolve()
        if not path.is_relative_to(root) or not path.exists():
            parser.error(f"检查范围不存在或位于工程之外：{scope}")
        if path != root:
            scopes.append(path.relative_to(root).as_posix())
    scopes = sorted(set(scopes))
    previous = None
    try:
        if options.compare:
            previous = json.loads(options.compare.read_text(encoding="utf-8-sig"))
            if previous["model"] != MODEL or previous["scope"] != scopes:
                raise ValueError("旧报告的规则版本或检查范围不同，无法直接比较。")
        report = report_project(root, scopes)
        print_report(report, max(options.top, 0), max(options.details, 0), previous)
        if options.json:
            options.json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            print(f"完整报告已保存到 {options.json.resolve()}")
    except (OSError, ValueError, KeyError, TypeError) as error:
        parser.error(str(error))
    return 1 if report["read_errors"] else 0


if __name__ == "__main__":
    raise SystemExit(main())


