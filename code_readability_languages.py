"""Detect text source files and provide language-specific lexical rules."""

import ast
from collections import defaultdict
from dataclasses import dataclass
import json
from pathlib import Path
import re


EXTENSIONS = {
    "GDScript": ".gd",
    "着色器": ".gdshader .gdshaderinc .glsl .vert .frag .geom .comp .hlsl .hlsli .cginc .shader .wgsl .metal",
    "Python": ".py .pyw .pyi",
    "JavaScript / TypeScript": ".js .jsx .mjs .cjs .ts .tsx .mts .cts .vue .svelte",
    "C 系语言": ".c .h .cc .cpp .cxx .hpp .hh .cs .java .kt .kts .scala .swift .dart .go .rs .m .mm",
    "Lua": ".lua .luau",
    "Shell": ".sh .bash .zsh .ksh .fish",
    "PowerShell": ".ps1 .psm1 .psd1",
    "Batch": ".bat .cmd",
    "Ruby": ".rb .rake .gemspec",
    "PHP": ".php .phtml",
    "SQL": ".sql",
    "Web 样式": ".css .scss .sass .less",
    "标记语言": ".html .htm .xml .svg .plist .xaml .csproj .props .targets .xsd",
    "JSON": ".json .jsonc .json5",
    "键值配置": ".ini .cfg .conf .toml .properties .env .editorconfig .gdextension",
    "YAML": ".yml .yaml",
    "Godot 资源": ".godot .tscn .tres .scn .res",
    "Godot 导入配置": ".import",
    "构建脚本": ".ninja .cmake .mk .gradle .tf .hcl .bzl",
    "资源配置": ".atlas .spatlas",
    "其他源码": ".r .jl .pl .pm .ex .exs .erl .hrl .zig .v .sv .vhd .fs .fsx .hs .ml .mli .asm .s",
}
SUFFIX_LANGUAGE = {suffix: language for language, suffixes in EXTENSIONS.items() for suffix in suffixes.split()}
CONFIG_LANGUAGES = {"标记语言", "JSON", "键值配置", "YAML", "Godot 资源", "Godot 导入配置", "资源配置"}
SPECIAL_NAMES = {
    "makefile": "构建脚本", "gnumakefile": "构建脚本", "dockerfile": "构建脚本",
    "containerfile": "构建脚本", "cmakelists.txt": "构建脚本", "jenkinsfile": "构建脚本",
    "gemfile": "Ruby", "rakefile": "Ruby", ".bashrc": "Shell", ".zshrc": "Shell",
    ".env": "键值配置", ".editorconfig": "键值配置", ".gitignore": "键值配置",
    ".gitattributes": "键值配置", ".gitmodules": "键值配置",
}
SAMPLE_BYTES = 16_384
# Magic signatures avoid trying to decode media and compiled assets as legacy text.
BINARY_MAGIC = (
    b"\x89PNG", b"\xff\xd8\xff", b"GIF8", b"RIFF", b"\x7fELF", b"MZ",
    b"PK\x03\x04", b"%PDF-", b"8BPS", b"RSRC", b"RSCC", b"\x00asm", b"wOF",
    b"\x1f\x8b", b"fLaC", b"OggS", b"SQLite format 3",
)
SHEBANGS = {"python": "Python", "node": "JavaScript / TypeScript", "deno": "JavaScript / TypeScript",
            "bun": "JavaScript / TypeScript", "ruby": "Ruby", "lua": "Lua", "php": "PHP",
            "bash": "Shell", "sh": "Shell", "zsh": "Shell", "ksh": "Shell", "fish": "Shell",
            "pwsh": "PowerShell", "powershell": "PowerShell", "perl": "其他源码"}
IDENT = re.compile(r"\b[A-Za-z_]\w*\b")
STRINGS = r'''(?P<quote>"""[\s\S]*?"""|''' + "'''[\\s\\S]*?'''|" + r'''"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|''' + r"\x60(?:\\.|[^\x60\\])*\x60)"
COMMENT_PATTERNS = {
    "GDScript": r"\#[^\n]*",
    "Python": r"\#[^\n]*",
    "JavaScript / TypeScript": r"/\*[\s\S]*?\*/|//[^\n]*|<!--[\s\S]*?-->",
    "C 系语言": r"/\*[\s\S]*?\*/|//[^\n]*",
    "着色器": r"/\*[\s\S]*?\*/|//[^\n]*",
    "Lua": r"--\[(?P<level>=*)\[[\s\S]*?\](?P=level)\]|--[^\n]*",
    "Shell": r"(?<![^\s;|&])\#[^\n]*",
    "PowerShell": r"<\#[\s\S]*?\#>|\#[^\n]*",
    "Batch": r"^[ \t]*(?:@?rem(?:[ \t][^\n]*)?|::[^\n]*)$",
    "Ruby": r"^=begin\b[\s\S]*?^=end\b[^\n]*|\#[^\n]*",
    "PHP": r"/\*[\s\S]*?\*/|//[^\n]*|\#[^\n]*",
    "SQL": r"/\*[\s\S]*?\*/|--[^\n]*",
    "Web 样式": r"/\*[\s\S]*?\*/",
    "标记语言": r"<!--[\s\S]*?-->",
    "JSON": r"/\*[\s\S]*?\*/|//[^\n]*",
    "键值配置": r"^[ \t]*[;#][^\n]*",
    "YAML": r"(?<!\S)\#[^\n]*",
    "Godot 资源": r"^[ \t]*[;#][^\n]*",
    "Godot 导入配置": r"^[ \t]*[;#][^\n]*",
    "资源配置": r"^[ \t]*[;#][^\n]*",
    "构建脚本": r"/\*[\s\S]*?\*/|\#[^\n]*",
    "其他源码": r"/\*[\s\S]*?\*/|//[^\n]*|^[ \t]*[;#][^\n]*",
}
LEXERS = {name: re.compile(f"(?P<comment>{pattern})|{STRINGS}", re.M | (re.I if name == "Batch" else 0))
          for name, pattern in COMMENT_PATTERNS.items()}

# Only match declarations that look like local implementation details.
METHOD_PATTERN = {
    "JavaScript / TypeScript": r"^[ \t]*(?:(?:async[ \t]+)?function[ \t]+(?P<name>_[A-Za-z]\w*)[ \t]*\([^;{}]*\)[ \t]*\{|(?:const|let)[ \t]+(?P<arrow>_[A-Za-z]\w*)[ \t]*=[ \t]*(?:\([^;{}]*\)|[A-Za-z_]\w*)[ \t]*=>[ \t]*\{)",
    "C 系语言": r"^[ \t]*static[ \t]+[\w:<>,*& \t]+?[ \t]+(?P<name>[A-Za-z_]\w*)[ \t]*\([^;{}]*\)[ \t]*(?:\n[ \t]*)?\{",
    "着色器": r"^[ \t]*(?:void|float|int|uint|bool|[biu]?vec[234]|mat[234])[ \t]+(?P<name>[A-Za-z_]\w*)[ \t]*\([^;{}]*\)[ \t]*(?:\n[ \t]*)?\{",
    "Lua": r"^[ \t]*local[ \t]+function[ \t]+(?P<name>[A-Za-z_]\w*)[ \t]*\(",
    "Shell": r"^[ \t]*(?:function[ \t]+)?(?P<name>_[A-Za-z]\w*)[ \t]*\(\)[ \t]*(?:\n[ \t]*)?\{",
    "PowerShell": r"^[ \t]*(?:function|filter)[ \t]+(?P<name>_[A-Za-z]\w*)[ \t]*(?:\n[ \t]*)?\{",
}
BINDINGS = {
    "Python": r"^[ \t]*(?P<name>[A-Za-z_]\w*)\s*(?::[ \t]*[\w.\[\], |]+)?[ \t]*=[^=]",
    "JavaScript / TypeScript": r"\b(?:var|let|const)[ \t]+(?P<name>[A-Za-z_]\w*)",
    "C 系语言": r"\b(?:int|bool|double|float|char|string|auto|var|let|const|long|short)[ \t]+(?P<name>[A-Za-z_]\w*)(?=[ \t]*(?:[:=;,)\n]|$))",
    "着色器": r"\b(?:float|int|uint|bool|[biu]?vec[234]|mat[234]|sampler2D)[ \t]+(?P<name>[A-Za-z_]\w*)(?=[ \t]*(?:[:=;,)]|$))",
    "Lua": r"\blocal[ \t]+(?P<name>[A-Za-z_]\w*)[ \t]*(?:=|,|$)",
    "Shell": r"^[ \t]*(?:local[ \t]+)?(?P<name>[A-Za-z_]\w*)=",
    "PowerShell": r"\$(?P<name>[A-Za-z_]\w*)[ \t]*=[^=]",
    "Batch": r"^[ \t]*@?set(?:[ \t]+/[ap])?[ \t]+\"?(?P<name>[A-Za-z_]\w*)=",
    "Ruby": r"^[ \t]*(?P<name>[A-Za-z_]\w*)[ \t]*=[^=]",
    "PHP": r"\$(?P<name>[A-Za-z_]\w*)[ \t]*=[^=]",
}


@dataclass
class Document:
    path: str
    language: str
    source: str
    code: str
    lines: list[str]
    comments: dict[int, str]
    string_names: set[str]

    @property
    def code_lines(self):
        return sum(bool(line.strip()) for line in self.lines)


def decode_sample(data):
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16", errors="ignore"), "utf-16"
    if data.startswith(BINARY_MAGIC) or b"\0" in data:
        return None, None
    controls = sum(byte < 32 and byte not in (9, 10, 12, 13) for byte in data)
    if controls > max(1, len(data) // 100):
        return None, None
    for encoding in ("utf-8-sig", "gb18030", "cp1252"):
        try:
            return data.decode(encoding), encoding
        except UnicodeError:
            for trim in (1, 2, 3):
                if len(data) != SAMPLE_BYTES:
                    break
                try:
                    return data[:-trim].decode(encoding), encoding
                except UnicodeError:
                    continue
    return None, None


def identify(path: Path, sample: str):
    name = path.name.lower()
    suffix = path.suffix.lower()
    hint = SPECIAL_NAMES.get(name) or SUFFIX_LANGUAGE.get(suffix)
    first = sample.lstrip()
    if re.match(r'\{\s*"model"\s*:\s*"(?:gdscript|code)-readability-', first):
        return None
    if first.startswith("#!"):
        command = first.splitlines()[0].lower()
        for pattern, language in SHEBANGS.items():
            if re.search(rf"(?:[ /\t]){pattern}(?:[\d.]+)?(?:[ \t]|$)", command):
                return language
    if re.match(r"\[(?:gd_scene|gd_resource)(?:\s|\])", first):
        return "Godot 资源"
    if re.match(r"(?:\s|//[^\n]*\n|/\*[\s\S]*?\*/)*shader_type\s+\w+\s*;", first):
        return "着色器"
    if re.match(r"(?i)<(?:\?xml|!doctype\s+html|html[\s>]|svg[\s>])", first):
        return "标记语言"
    if hint:
        return hint
    if re.search(r"(?m)^(?:extends\s+(?:[A-Z]\w*|[\"'])|class_name\s+\w+)", first) and re.search(r"(?m)^[ \t]*(?:static\s+)?func\s+\w+\s*\(", first):
        return "GDScript"
    if re.search(r"(?m)^[ \t]*(?:async[ \t]+)?def[ \t]+\w+\s*\([^;\n]*\)(?:[ \t]*->[^:\n]+)?:", first):
        return "Python"
    if re.search(r"(?m)^[ \t]*(?:(?:local[ \t]+)?function)[ \t]+\w+[ \t]*\([^;\n]*\)[ \t]*(?:\{|$)", first):
        return "Lua" if re.search(r"(?m)^\s*(?:local\s+\w+|end\b)", first) else "JavaScript / TypeScript"
    if re.search(r"(?m)^\s*(?:import|export)\s.+(?:from\s+[\"']|const\s+|function\s+)", first):
        return "JavaScript / TypeScript"
    if re.search(r"(?m)^\s*#include\s*[<\"]", first) or re.search(r"(?m)^\s*(?:int|float|void|bool)\s+\w+\s*\([^;\n]*\)\s*\{", first):
        return "C 系语言"
    if re.search(r"(?im)^[ \t]*@echo\s+off\s*$", first):
        return "Batch"
    if re.search(r"(?im)^[ \t]*(?:select[ \t]+\S.+[ \t]+from|create[ \t]+(?:table|view)|insert[ \t]+into)\b", first):
        return "SQL"
    if re.match(r'\{\s*"(?:[^"\\]|\\.)+"\s*:', first) or re.match(r'\[\s*\{\s*"', first):
        return "JSON"
    if re.search(r"(?m)^\s*\[[\w./ -]+\]", first) and re.search(r"(?m)^\s*[\w.-]+\s*=", first):
        return "键值配置"
    if re.search(r"(?m)^\s*(?:function\s+\w+[^\n]*\{|\$[A-Za-z_]\w+\s*=)", first) and re.search(
            r"(?m)(?:^\s*\$[A-Za-z_]\w+\s*=|\b(?:Write-Host|Get-ChildItem|Set-StrictMode)\b)", first):
        return "PowerShell"
    if re.search(r"(?m)^[ \t]*package\s+\w+\s*$", first) and re.search(r"(?m)^func\s+\w+\s*\(", first):
        return "C 系语言"
    if re.search(r"(?m)^(?:pub[ \t]+)?(?:async[ \t]+)?fn\s+\w+\s*\(", first):
        return "C 系语言"
    if re.search(r"(?m)^set[ \t]+-[A-Za-z]+\b", first) and re.search(r"(?m)^[ \t]*[A-Za-z_]\w*=(?!=)", first):
        return "Shell"
    # Indeterminate suffixes need several independent code-like lines.
    signals = re.findall(r"(?m)^[ \t]*(?:\w+\s*=(?!=)|(?:return|import|class|export|const|let|var)\s+\S|[{};][ \t]*$)", first)
    if len(signals) >= 3:
        return "其他源码"
    return None


def read_document(path, relative):
    with path.open("rb") as source_file:
        data = source_file.read(SAMPLE_BYTES)
        sample, encoding = decode_sample(data)
        if sample is None:
            return None
        language = identify(path, sample)
        if language is None:
            return None
        source = (data + source_file.read()).decode(encoding).replace("\r\n", "\n").replace("\r", "\n")
    parts = []
    comments = {}
    string_names = set()
    cursor = 0
    line = 1
    for match in LEXERS[language].finditer(source):
        preceding = source[cursor:match.start()]
        parts.append(preceding)
        line += preceding.count("\n")
        raw = match[0]
        if match.group("comment") is not None:
            start = source.rfind("\n", 0, match.start()) + 1
            if not source[start:match.start()].strip():
                for index, raw_line in enumerate(raw.splitlines()):
                    content = re.sub(r"^\s*(?:<!--|/\*+|//|--\[=*\[|--|<#|#|;|@?rem\b|::|\*)\s*",
                                     "", raw_line, flags=re.I)
                    content = re.sub(r"(?:-->|\*/|#>|\]=*\])\s*$", "", content)
                    comments[line + index] = "# " + content
            parts.append("".join("\n" if char == "\n" else " " for char in raw))
        else:
            string_names.update(IDENT.findall(raw))
            parts.append("S" + "".join("\n" if char == "\n" else " " for char in raw[1:]))
        line += raw.count("\n")
        cursor = match.end()
    parts.append(source[cursor:])
    code = "".join(parts)
    return Document(relative, language, source, code, code.splitlines(), comments, string_names)


def json_duplicate_keys(document):
    tokens = re.compile(r'"(?:\\.|[^"\\])*"|//[^\n]*|/\*[\s\S]*?\*/|[{}:\[\],]')
    objects = []
    key_match = None
    for match in tokens.finditer(document.source):
        token = match[0]
        if token.startswith(("//", "/*")):
            continue
        if token == ":" and key_match is not None and objects and objects[-1] is not None:
            try:
                key = json.loads(key_match[0])
            except ValueError:
                key = key_match[0][1:-1]
            if key in objects[-1]:
                yield document.source.count("\n", 0, key_match.start()) + 1, "CHECK_REDUNDANT", f"同一对象重复配置键 {key}"
            objects[-1].add(key)
        key_match = match if token.startswith('"') else None
        if token == "{":
            objects.append(set())
        elif token == "[":
            objects.append(None)
        elif token in ("}", "]") and objects:
            objects.pop()


BRACE_LANGUAGES = {"JavaScript / TypeScript", "C 系语言", "着色器", "PHP"}
CONTROL_HEADER = re.compile(r"\b(?:if|else|for|while|switch|try|catch|do)\b")
PY_CONTROL_NODES = tuple(
    node for node in (
        ast.If, ast.For, ast.AsyncFor, ast.While, ast.With, ast.AsyncWith, ast.Try,
        getattr(ast, "Match", None),
    )
    if node is not None
)


def walk_python_nesting(node, depth=0, is_elif=False):
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        for child in ast.iter_child_nodes(node):
            yield from walk_python_nesting(child, 0)
        return
    if isinstance(node, PY_CONTROL_NODES):
        cur_depth = depth if is_elif else depth + 1
        if not is_elif and cur_depth == 4:
            yield node.lineno, "NESTING_DEEP", f"控制流嵌套达 {cur_depth} 层（建议 ≤ 3 层，可用早退守卫拍平）"
        for field, value in ast.iter_fields(node):
            if isinstance(value, list):
                elif_branch = (
                    isinstance(node, ast.If) and field == "orelse"
                    and len(value) == 1 and isinstance(value[0], ast.If)
                )
                for item in value:
                    if isinstance(item, ast.AST):
                        yield from walk_python_nesting(item, cur_depth, is_elif=elif_branch)
            elif isinstance(value, ast.AST):
                yield from walk_python_nesting(value, cur_depth)
        return
    for child in ast.iter_child_nodes(node):
        yield from walk_python_nesting(child, depth)


def brace_nesting_findings(lines):
    stack = []
    ctrl_depth = 0
    prev_non_empty = ""
    for number, line in enumerate(lines, 1):
        for brace in re.finditer(r"[{}]", line):
            if brace[0] == "{":
                before = line[:brace.start()].strip()
                header = before if before else prev_non_empty
                is_ctrl = bool(CONTROL_HEADER.search(header))
                stack.append(is_ctrl)
                if is_ctrl:
                    ctrl_depth += 1
                    if ctrl_depth == 4:
                        yield number, "NESTING_DEEP", f"控制流嵌套达 {ctrl_depth} 层（建议 ≤ 3 层，可用早退守卫拍平）"
            elif stack and stack.pop():
                ctrl_depth -= 1
        if line.strip():
            prev_non_empty = line.strip()


def extra_findings(document, opaque_name, leading_underscore_name=None, all_caps_name=None):
    if document.language == "JSON":
        yield from json_duplicate_keys(document)
        return
    binding = BINDINGS.get(document.language)
    if document.language in {"其他源码", "构建脚本"}:
        binding = BINDINGS["JavaScript / TypeScript"]
    if document.language in CONFIG_LANGUAGES:
        if document.language in {"键值配置", "Godot 资源", "Godot 导入配置"}:
            keys = set()
            for number, (line, raw_line) in enumerate(zip(document.lines, document.source.splitlines()), 1):
                if re.match(r"^\[[^\]]+\]\s*$", line):
                    keys.clear()
                match = re.match(r"^(?P<key>[\w./:-]+)[ \t]*=(?!=)", line)
                if match:
                    key = raw_line[match.start("key"):match.end("key")]
                    if key in keys:
                        yield number, "CHECK_REDUNDANT", f"同一配置段重复写入 {key}"
                    keys.add(key)
        elif document.language == "YAML":
            keys_at_indent = defaultdict(set)
            scalar_indent = None
            for number, raw_line in enumerate(document.source.splitlines(), 1):
                if not raw_line.strip() or raw_line.lstrip().startswith("#"):
                    continue
                indent = len(raw_line) - len(raw_line.lstrip())
                if scalar_indent is not None and indent > scalar_indent:
                    continue
                scalar_indent = None
                if re.search(r":\s*[|>][-+]?\s*(?:#.*)?$", raw_line):
                    scalar_indent = indent
                for depth in list(keys_at_indent):
                    if depth > indent or (depth == indent and raw_line.lstrip().startswith(("-", "---"))):
                        keys_at_indent.pop(depth)
                key_match = re.match(r"^ *([A-Za-z_][\w.-]*):(?:[ \t]|$)", raw_line)
                if key_match:
                    key = key_match[1]
                    if key in keys_at_indent[indent]:
                        yield number, "CHECK_REDUNDANT", f"同一 YAML 映射重复配置键 {key}"
                    keys_at_indent[indent].add(key)
        return

    seen_leading = set()
    seen_caps = set()
    skip_style_names = document.language in {"Batch", "Shell"}
    for number, line in enumerate(document.lines, 1):
        if binding:
            for match in re.finditer(binding, line, re.I if document.language == "Batch" else 0):
                name = match["name"]
                if opaque_name(name, line):
                    yield number, "NAME_OPAQUE", f"变量 {name}"
                if not skip_style_names and leading_underscore_name and leading_underscore_name(name) and name not in seen_leading:
                    seen_leading.add(name)
                    yield number, "NAME_LEADING_UNDERSCORE", f"变量 {name}（建议去掉前导下划线）"
                if not skip_style_names and all_caps_name and all_caps_name(name) and name not in seen_caps:
                    seen_caps.add(name)
                    yield number, "NAME_ALL_CAPS", f"变量或常量 {name}（建议改用小写或驼峰命名）"
        if document.language == "Python" and leading_underscore_name:
            for match in re.finditer(r"^[ \t]*self\.(?P<name>_[A-Za-z]\w*)[ \t]*=[^=]", line):
                name = match["name"]
                if leading_underscore_name(name) and name not in seen_leading:
                    seen_leading.add(name)
                    yield number, "NAME_LEADING_UNDERSCORE", f"属性 {name}（建议去掉前导下划线）"
        if re.search(r"[ \t]*;[ \t]*[^;\s})]", re.sub(r"\([^()]*\)", "", line)):
            yield number, "LINE_DENSE", "同一行包含多条语句"
        if document.language == "Python" and re.search(r"\bif\b[^\n]+\belse\b[^\n]+\bif\b[^\n]+\belse\b", line):
            yield number, "LINE_DENSE", "单行多层条件表达式，建议拆为清晰分支"
        if document.language in BRACE_LANGUAGES and re.search(
                r"(?<!\?)\?(?![.?:])[^:\n]+:(?!:)[^\n]*(?<!\?)\?(?![.?:])[^:\n]+:(?!:)", line):
            yield number, "LINE_DENSE", "单行多层三元表达式，建议拆为清晰分支"
        condition = re.search(r"^\s*(?:if|elif|elseif|while)\s*\(?\s*(?:true|false|True|False)\s*(?:\)|:|\bthen\b)", line)
        repeated = re.search(r"(?<!not )(?<![.\w!])\b(?P<var>[A-Za-z_]\w*)[ \t]*(?:&&|\|\||\band\b|\bor\b)[ \t]*(?P=var)(?=\s*[:){]?[ \t]*$)", line)
        bool_cmp = re.search(r"(?<![=!<>])(?:===|!==|==|!=)[ \t]*(?:true|false|True|False)\b", line)
        if condition:
            yield number, "CHECK_REDUNDANT", "条件为布尔常量"
        elif repeated:
            yield number, "CHECK_REDUNDANT", "重复检查同一个变量"
        elif bool_cmp:
            yield number, "CHECK_REDUNDANT", "无需与布尔常量比较，可直接写条件表达式"
        if document.language == "Python" and re.search(
                r"(?<![.\w])(?P<n>[A-Za-z_]\w*)[ \t]+is[ \t]+not[ \t]+None[ \t]+and[ \t]+isinstance\([ \t]*(?P=n)[ \t]*,", line):
            yield number, "CHECK_REDUNDANT", "isinstance 已排除 None"
        if document.language == "JavaScript / TypeScript" and re.search(
                r"(?<![.\w])(?P<n>[A-Za-z_]\w*)[ \t]*!==?[ \t]*null[ \t]*&&[ \t]*(?P=n)[ \t]+instanceof\b", line):
            yield number, "CHECK_REDUNDANT", "instanceof 已排除 null"

    if document.language == "Python":
        try:
            tree = ast.parse(document.source)
        except (SyntaxError, ValueError, RecursionError):
            return
        yield from walk_python_nesting(tree)
    elif document.language in BRACE_LANGUAGES:
        yield from brace_nesting_findings(document.lines)


def small_method_candidates(document):
    if document.language == "Python":
        try:
            tree = ast.parse(document.source)
        except (SyntaxError, ValueError, RecursionError):
            return
        for node in ast.walk(tree):
            if (isinstance(node, ast.FunctionDef) and node.name.startswith("_")
                    and not node.name.startswith("__") and not node.decorator_list
                    and 1 <= len(node.body) <= 8):
                if any(isinstance(part, (ast.Yield, ast.YieldFrom, ast.Await, ast.Lambda))
                       for part in ast.walk(node)):
                    continue
                yield node.name, node.lineno, node.end_lineno, len(node.body)
        return

    pattern = METHOD_PATTERN.get(document.language)
    if not pattern:
        return
    for match in re.finditer(pattern, document.code, re.M):
        group = "name" if match["name"] is not None else "arrow"
        name = match[group]
        if name in {"vertex", "fragment", "light", "compute", "main", "start", "setup", "loop"}:
            continue
        start_line = document.code.count("\n", 0, match.start(group)) + 1
        if "{" in match[0]:
            level = 1
            stop = match.end()
            while stop < len(document.code) and level:
                char = document.code[stop]
                level += (char == "{") - (char == "}")
                stop += 1
            if level:
                continue
            body = document.code[match.end():stop - 1].splitlines()
        elif document.language == "Lua":
            tail = re.match(r"[^\n]*\)\s*\n((?:[ \t]+[^\n]*\n)+)[ \t]*end\b", document.code[match.end():])
            if not tail or re.search(r"\b(?:if|for|while|repeat|function|do|end)\b", tail[1]):
                continue
            stop = match.end() + tail.end()
            body = tail[1].splitlines()
        else:
            continue
        statements = [line for line in body if line.strip()]
        if 1 <= len(statements) <= 8 and not any(
                re.search(r"\b(?:await|yield|super|async|function)\b", line) for line in statements):
            end_line = document.code.count("\n", 0, stop) + 1
            yield name, start_line, end_line, len(statements)
