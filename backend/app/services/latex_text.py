"""Make LaTeX source safe for pdflatex.

AI models (and text pasted from the web) slip in typographic Unicode such as U+202F narrow
no-break spaces or U+2011 non-breaking hyphens. pdflatex aborts on any character it has no
definition for, so one invisible space loses the whole resume.
"""

import re
import unicodedata

_REPLACEMENTS = {
    # hyphens / minus
    "\u2010": "-", "\u2011": "-", "\u2012": "--", "\u2015": "---", "\u2212": "-", "\ufe63": "-", "\uff0d": "-",
    # line / paragraph separators
    "\u2028": "\n", "\u2029": "\n\n",
    # primes and slashes
    "\u2032": "'", "\u2033": "''", "\u2044": "/", "\u2215": "/",
    # bullets and check marks
    "\u25cf": r"\textbullet{}", "\u25aa": r"\textbullet{}", "\u25e6": r"\textbullet{}", "\u2023": r"\textbullet{}",
    "\u2043": "-", "\u2713": "", "\u2714": "",
    # maths and arrows
    "\u2248": r"\ensuremath{\approx}", "\u2260": r"\ensuremath{\neq}", "\u2261": r"\ensuremath{\equiv}",
    "\u2264": r"\ensuremath{\leq}", "\u2265": r"\ensuremath{\geq}", "\u221e": r"\ensuremath{\infty}",
    "\u223c": r"\ensuremath{\sim}", "\u2190": r"\ensuremath{\leftarrow}", "\u2192": r"\ensuremath{\rightarrow}",
    "\u2191": r"\ensuremath{\uparrow}", "\u2193": r"\ensuremath{\downarrow}", "\u2194": r"\ensuremath{\leftrightarrow}",
    "\u21d2": r"\ensuremath{\Rightarrow}",
    "\u03b1": r"\ensuremath{\alpha}", "\u03b2": r"\ensuremath{\beta}", "\u03bb": r"\ensuremath{\lambda}",
    "\u03bc": r"\ensuremath{\mu}", "\u03c3": r"\ensuremath{\sigma}", "\u0394": r"\ensuremath{\Delta}",
    # currency
    "\u20b9": "Rs. ",
}


def pdflatex_safe(source: str) -> str:
    """Swap characters pdflatex cannot typeset for equivalents it can; everything else, accented
    letters included, is left alone."""
    if source.isascii():
        return source
    out: list[str] = []
    for ch in unicodedata.normalize("NFC", source):
        if ch in _REPLACEMENTS:
            out.append(_REPLACEMENTS[ch])
        elif ord(ch) <= 0xFF:
            out.append("" if ch == "\u00ad" else ch)  # Latin-1 works, minus the soft hyphen
        else:
            category = unicodedata.category(ch)
            if category == "Zs":  # every exotic space, e.g. U+202F
                out.append(" ")
            elif category == "Cf" or 0xFE00 <= ord(ch) <= 0xFE0F:  # zero-width marks, emoji selectors
                continue
            elif ord(ch) >= 0x1F000 or 0x2600 <= ord(ch) <= 0x27BF:  # emoji and dingbats
                continue
            elif 0xFB00 <= ord(ch) <= 0xFB06 or 0xFF01 <= ord(ch) <= 0xFF5E:  # ligatures, full-width forms
                plain = unicodedata.normalize("NFKC", ch)
                # A full-width % or & is text; its ASCII twin would be LaTeX syntax.
                out.append("\\" + plain if plain in "%&#$_{}" else "" if plain in "\\^~" else plain)
            else:
                out.append(ch)
    return "".join(out)


# --------------------------------------------------------------------------- escaping repair
_BEGIN_DOC = r"\begin{document}"
_ALIGN_ENV = r"(?:tabular[*xy]?|array|align\*?|matrix|longtable)"
_ESCAPED_OR_BRACE = re.compile(r"\\.|[{}]")


def _brace_balance(text: str) -> int:
    return sum({"{": 1, "}": -1}.get(t, 0) for t in _ESCAPED_OR_BRACE.findall(text))


def _escape_percent(line: str) -> str:
    """Escape a % that is text, not a comment: "40%", or one that hides a brace its line needs."""
    line = re.sub(r"(?<=\d)%", r"\\%", line)
    out, rest = "", line
    while m := re.search(r"(?<!\\)%", rest):
        before, after = out + rest[: m.start()], rest[m.end():]
        if not (_brace_balance(before) > 0 and _brace_balance(after) < 0):
            break
        out, rest = before + r"\%", after
    return out + rest


def _escape_dollar(line: str) -> str:
    """Escape a $ that is money. A real $...$ pair hugs its content; "$2M to $5M" does not."""
    if "$$" in line:
        return line
    out, i = [], 0
    while i < len(line):
        ch = line[i]
        if ch == "\\":
            out.append(line[i:i + 2])
            i += 2
        elif ch != "$":
            out.append(ch)
            i += 1
        else:
            money = line[i + 1:i + 2].isdigit()
            m = re.compile(r"\$(?=\S)(?:\\.|[^$\\])*?(?<=\S)\$" + (r"(?!\d)" if money else "")).match(line, i)
            if m and _brace_balance(m.group()) == 0:
                out.append(m.group())
                i = m.end()
            else:
                out.append(r"\$")
                i += 1
    return "".join(out)


def escape_stray_specials(source: str) -> str:
    """Repair the usual slips in AI-written LaTeX: %, $, & and # left unescaped in body text.

    "cut costs by 40%}" is the nasty one: the % comments out the closing brace, so brace counts look
    fine while pdflatex runs off the end of the file. The preamble is never touched."""
    start = source.find(_BEGIN_DOC)
    if start < 0:
        return source
    start += len(_BEGIN_DOC)
    lines, depth = [], 0
    for line in source[start:].split("\n"):
        if not line.lstrip().startswith("%"):
            line = _escape_dollar(_escape_percent(line))
            opened = len(re.findall(r"\\begin\{" + _ALIGN_ENV + r"\}", line))
            if depth == 0 and not opened:
                line = re.sub(r"(?<!\\)&", r"\\&", line)
            depth = max(0, depth + opened - len(re.findall(r"\\end\{" + _ALIGN_ENV + r"\}", line)))
            if not re.search(r"\\(?:re)?newcommand|\\def\b|\\href|\\url", line):
                line = re.sub(r"(?<!\\)#", r"\\#", line)
        lines.append(line)
    return source[:start] + "\n".join(lines)
